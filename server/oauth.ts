// Signing in to MCP servers. The service's own page in the user's browser asks for the password, never this app.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import {
  InvalidClientError,
  InvalidGrantError,
  ServerError,
  UnauthorizedClientError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { DATA, writePrivate } from './config.ts'
import { hide, isHere, readUpTo, serviceAddress, tooLarge, unreachable } from './net.ts'

/**
 * The https address of a public file that describes this app, for services that read such a file instead of registering
 * apps. Empty until one is published. Its redirect_uris must list http://127.0.0.1:7345/oauth/callback.
 */
export const CLIENT_METADATA_URL = ''
const TIME_LIMIT = 10 * 60_000
const LARGEST = 200_000_000

export type Service = {
  id: string
  url: string
  secrets: Record<string, string>
  /** For services that only accept apps they know: what the user got from the service. */
  clientId?: string
  clientSecret?: string
}
/** What a refused request said about signing in. */
export type Wants = { resourceMetadataUrl?: URL; scope?: string }
type Kept = {
  discovery?: OAuthDiscoveryState
  scope?: string
  client?: OAuthClientInformationMixed
  /** The address the app was registered with. It differs when the app runs on another port. */
  redirect?: string
  verifier?: string
  tokens?: OAuthTokens
}

let callback = ''
export const signInAddress = () => callback
export const setSignInAddress = (url: string) => {
  callback = url
}
const file = (id: string) => path.join(DATA, 'connections', id, 'signin.json')
function read(id: string): Kept {
  try {
    return JSON.parse(fs.readFileSync(file(id), 'utf8'))
  } catch {
    return {}
  }
}
const change = (id: string, now: Kept) => writePrivate(file(id), JSON.stringify({ ...read(id), ...now }))
const forgotten = new Map<string, number>()
/**
 * Writes for one sign-in, which may take a while. When the address changed or the connection was removed in the
 * meantime, nothing of it may be kept: its tokens and the user's client secret would go to the wrong service.
 */
function writerFor(id: string) {
  const since = forgotten.get(id)
  return (now: Kept) => {
    if (forgotten.get(id) !== since) throw new Error('This connection was changed in the meantime.')
    change(id, now)
  }
}
export const signedIn = (id: string) => !!read(id).tokens
/** For taking them out of text that a service sends back. */
export const tokensOf = (id: string) => {
  const { tokens } = read(id)
  return [tokens?.access_token ?? '', tokens?.refresh_token ?? '']
}
/** Forgets everything about a sign-in, also one that is still open in the browser. */
export function forgetSignIn(id: string) {
  dropWaiting(id)
  forgotten.set(id, (forgotten.get(id) ?? 0) + 1)
  fs.rmSync(file(id), { force: true })
}

const why = (e: unknown, c: Service) => {
  const { message, name } = e as Error
  const status = e instanceof ServerError && /^HTTP (\d+)/.exec(message)?.[1]
  return hide(status ? `it answered ${status}` : message || name, [c.clientSecret ?? '', ...tokensOf(c.id)]).slice(
    0,
    300,
  )
}
/** The other addresses of a sign-in are named by the service, so they must be as safe as the one the user entered. */
function checked(c: Service, raw: string | URL): URL {
  const url = serviceAddress(String(raw))
  if (isHere(url) && !isHere(new URL(c.url)))
    throw new Error('The service names a sign-in address on this computer, which can not be right.')
  return url
}
/** For everything around the sign-in itself. It never carries the user's own headers. */
const plainFetch =
  (c: Service): FetchLike =>
  async (raw, init) => {
    const url = checked(c, raw)
    const signal = AbortSignal.timeout(30_000)
    const r = await fetch(url, { ...init, redirect: 'manual', signal }).catch(e => {
      throw unreachable(e, url)
    })
    const body = await readUpTo(r, 1_000_000)
    return new Response(body.length ? new Uint8Array(body) : null, { status: r.status, headers: r.headers })
  }

const bare = (issuer: string) => issuer.replace(/\/$/, '')
async function discover(c: Service, wants: Wants): Promise<OAuthDiscoveryState> {
  const { resourceMetadataUrl } = wants
  const found = await discoverOAuthServerInfo(c.url, { resourceMetadataUrl, fetchFn: plainFetch(c) })
  const meta = found.authorizationServerMetadata
  if (!meta)
    throw new Error(
      Object.keys(c.secrets).length
        ? 'The service did not accept the key. Check it with Edit.'
        : 'The service wants a key. Press Edit and paste it under Your key.',
    )
  // A sign-in server speaks for itself only. It can still send the browser to another one's page and collect what
  // comes back, which is why howToSignIn names both places.
  if (bare(meta.issuer) !== bare(found.authorizationServerUrl))
    throw new Error(
      `The service names ${found.authorizationServerUrl} for signing in, but that says it is ${meta.issuer}.`,
    )
  return { ...found, resourceMetadataUrl: resourceMetadataUrl?.href }
}
const accepts = (c: Service, d: OAuthDiscoveryState) =>
  !!c.clientId ||
  !!d.authorizationServerMetadata?.registration_endpoint ||
  (!!CLIENT_METADATA_URL && d.authorizationServerMetadata?.client_id_metadata_document_supported === true)

/** `receiver` gets the access after the user signed in at `at`. It is only named when it is another site. */
export type SignIn = { at: string; receiver?: string; accepts: boolean }
/** Finds out how a service wants the user to sign in: at which site, and whether it lets this app in at all. */
export async function howToSignIn(c: Service, wants: Wants): Promise<SignIn> {
  const write = writerFor(c.id)
  const discovery = await discover(c, wants)
  // When more is asked for later, what the user allowed before is asked for again, or it would be lost.
  const k = read(c.id)
  const before = (k.tokens && (k.tokens.scope ?? k.scope))?.split(' ') ?? []
  const meta = discovery.authorizationServerMetadata!
  const asked = wants.scope?.split(' ') ?? discovery.resourceMetadata?.scopes_supported ?? []
  // Without this one, some services end the sign-in after an hour.
  const lasting = asked.length && meta.scopes_supported?.includes('offline_access') ? ['offline_access'] : []
  const scope = [...new Set([...before, ...asked, ...lasting])].join(' ') || undefined
  write({ discovery, scope })
  const at = checked(c, meta.authorization_endpoint).host,
    receiver = checked(c, meta.token_endpoint).host
  return { at, ...(receiver !== at && { receiver }), accepts: accepts(c, discovery) }
}

const clientOf = (c: Service, k: Kept): OAuthClientInformationMixed | undefined =>
  c.clientId
    ? { client_id: c.clientId, client_secret: c.clientSecret || undefined, issuer: k.client?.issuer }
    : k.client
function provider(c: Service, state = '', open: (page: URL) => void = () => {}): OAuthClientProvider {
  const write = writerFor(c.id)
  const methods = read(c.id).discovery?.authorizationServerMetadata?.token_endpoint_auth_methods_supported
  return {
    redirectUrl: callback,
    clientMetadataUrl: CLIENT_METADATA_URL || undefined,
    clientMetadata: {
      client_name: 'Alcove',
      redirect_uris: [callback],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method:
        !methods || methods.includes('none') ? 'none' : (methods.find(m => m.startsWith('client_secret_')) ?? 'none'),
      ...{ application_type: 'native' },
    },
    state: () => state,
    clientInformation: () => clientOf(c, read(c.id)),
    // Left out for a client the user entered, so its secret is refused to any other sign-in server than the first.
    saveClientInformation: c.clientId ? undefined : client => write({ client, redirect: callback }),
    tokens: () => undefined, // the user pressed Sign in, so the service asks again
    saveTokens: tokens =>
      write({
        tokens,
        verifier: undefined,
        ...(c.clientId ? { client: { client_id: c.clientId, issuer: tokens.issuer } } : {}),
      }),
    redirectToAuthorization: open,
    saveCodeVerifier: verifier => write({ verifier }),
    codeVerifier: () => read(c.id).verifier ?? '',
    discoveryState: () => read(c.id).discovery,
  }
}

const waiting = new Map<string, { service: Service; until: number }>()
const dropWaiting = (id: string) => {
  for (const [state, w] of waiting) if (w.service.id === id) waiting.delete(state)
}
/** Prepares a sign-in and returns the page to open in the user's browser. */
export async function beginSignIn(c: Service): Promise<string> {
  const k = read(c.id)
  if (!k.discovery) throw new Error('This service has not asked for a sign-in.')
  if (!accepts(c, k.discovery))
    throw new Error('This service only accepts apps it has approved. Enter a client ID from the service with Edit.')
  // Another port means another address to come back to. And when the last try never came back, the service may have
  // forgotten this app, so it registers again.
  if (!c.clientId && (k.redirect !== callback || k.verifier)) change(c.id, { client: undefined })
  const state = randomBytes(32).toString('base64url')
  let page = ''
  try {
    await auth(
      provider(c, state, url => {
        page = checked(c, url).href
      }),
      { serverUrl: c.url, scope: k.scope, fetchFn: plainFetch(c) },
    )
  } catch (e) {
    throw new Error(`The sign-in could not start: ${why(e, c)}`)
  }
  dropWaiting(c.id)
  waiting.set(state, { service: c, until: Date.now() + TIME_LIMIT })
  return page
}
/** Takes the browser's way back from the service. Anyone can call this, so only a state from beginSignIn counts, and only once. */
export async function finishSignIn(q: URLSearchParams): Promise<string> {
  const w = waiting.get(q.get('state') ?? '')
  waiting.delete(q.get('state') ?? '')
  if (!w || Date.now() > w.until) throw new Error('This sign-in was already used or took too long.')
  const c = w.service,
    k = read(c.id),
    meta = k.discovery?.authorizationServerMetadata as
      { issuer: string; authorization_response_iss_parameter_supported?: boolean } | undefined
  // Checked before anything else in the answer is used or shown (RFC 9207).
  const iss = q.get('iss')
  if (!meta || (iss === null ? meta.authorization_response_iss_parameter_supported : iss !== meta.issuer))
    throw new Error('The answer came from another sign-in server than expected, so it was not used.')
  if (q.has('error'))
    throw new Error(`The service answered: ${(q.get('error_description') || q.get('error'))!.slice(0, 300)}`)
  const authorizationCode = q.get('code')
  if (!authorizationCode) throw new Error('The service sent no sign-in code.')
  try {
    await auth(provider(c), { serverUrl: c.url, authorizationCode, scope: k.scope, fetchFn: plainFetch(c) })
  } catch (e) {
    throw new Error(`The service did not finish the sign-in: ${why(e, c)}`)
  }
  return c.id
}

const renewing = new Map<string, Promise<string | undefined>>()
/** A fresh token after `used` was refused. Requests at the same time share one renewal, because many services accept each only once. */
function renewed(c: Service, used: string): Promise<string | undefined> | string | undefined {
  const now = read(c.id).tokens?.access_token
  if (now !== used) return now
  const running = renewing.get(c.id) ?? renew(c).finally(() => renewing.delete(c.id))
  renewing.set(c.id, running)
  return running
}
async function renew(c: Service): Promise<string | undefined> {
  const { discovery, tokens: old, ...k } = read(c.id)
  const client = clientOf(c, k)
  const signedOut = () => read(c.id).tokens?.access_token !== old?.access_token
  try {
    if (!discovery || !client || !old?.refresh_token) throw new InvalidGrantError('')
    const issuer = discovery.authorizationServerUrl
    // The service may name another sign-in server by now. That one gets nothing the first one gave.
    if ([old.issuer, client.issuer].some(i => i && bare(i) !== bare(issuer))) throw new InvalidGrantError('')
    const fresh = await refreshAuthorization(issuer, {
      metadata: discovery.authorizationServerMetadata,
      clientInformation: client,
      refreshToken: old.refresh_token,
      resource: discovery.resourceMetadata?.resource,
      fetchFn: plainFetch(c),
    })
    if (signedOut()) return undefined
    change(c.id, { tokens: { scope: old.scope, ...fresh, issuer } })
    return fresh.access_token
  } catch (e) {
    const over = [InvalidGrantError, InvalidClientError, UnauthorizedClientError].some(x => e instanceof x)
    if (!over) throw new Error(`The sign-in could not be renewed: ${why(e, c)}`)
    if (!signedOut())
      change(c.id, { tokens: undefined, ...(e instanceof InvalidGrantError ? {} : { client: undefined }) })
    return undefined
  }
}

export class SignInNeeded extends Error {
  wants: Wants
  constructor(wants: Wants) {
    super('The service asks you to sign in.')
    this.wants = wants
  }
}
/**
 * `wants` is set when the service turned a request away, and `away` when it could not be reached, because some ways of
 * connecting swallow the error itself.
 */
export type Door = { fetch: FetchLike; wants?: Wants; away?: boolean }
/** An answer that is never read past the size of the largest file. A small one can unpack to more than the memory holds. */
async function limited(r: Response, most: number): Promise<Response> {
  const { status, headers } = r
  if (!r.body) return r
  if (!/^text\/event-stream/i.test(headers.get('content-type') ?? ''))
    return new Response(new Uint8Array(await readUpTo(r, most)), { status, headers })
  // A stream may go on for days, so only each event in it is limited. An empty line ends one.
  let size = 0
  const events = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, out) {
      if ((size += chunk.length) > most) throw tooLarge(most)
      const text = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length)
      if (text.includes('\n\n') || text.includes('\n\r\n')) size = 0
      out.enqueue(chunk)
    },
  })
  return new Response(r.body.pipeThrough(events), { status, headers })
}
/**
 * The only way requests reach a connected service. It adds the user's headers and the sign-in, and sends them to the
 * entered address alone: fetch would also hand such headers to any address the service redirects to.
 */
export function doorTo(c: Service): Door {
  const home = new URL(c.url).origin,
    since = forgotten.get(c.id)
  const door: Door = {
    fetch: async (raw, init) => {
      const url = new URL(raw)
      if (url.origin !== home) throw new Error(`The service named another address, ${url.origin}, which was not used.`)
      const send = async (token?: string) => {
        // The tokens are kept by connection, so a door to an address that was replaced would get those of the new one.
        if (forgotten.get(c.id) !== since) throw new Error('This connection was changed in the meantime.')
        const headers = new Headers(init?.headers)
        if (token) headers.set('authorization', `Bearer ${token}`)
        for (const [k, v] of Object.entries(c.secrets)) headers.set(k, v)
        return fetch(url, { ...init, headers, redirect: 'manual' }).catch(e => {
          door.away = (e as Error).message === 'fetch failed'
          throw unreachable(e, url)
        })
      }
      let token = read(c.id).tokens?.access_token
      let r = await send(token)
      if (r.status === 401 && token && (token = await renewed(c, token))) {
        await r.body?.cancel()
        r = await send(token)
      }
      const said = r.status === 401 || r.status === 403 ? extractWWWAuthenticateParams(r) : {}
      if (r.status === 401 || said.error === 'insufficient_scope') {
        await r.body?.cancel()
        door.wants = said
        throw new SignInNeeded(said)
      }
      const next = r.status > 300 && r.status < 400 && URL.parse(r.headers.get('location') ?? '', url)
      if (next && next.origin !== home)
        throw new Error(
          `The service sends requests on to ${next.origin}${next.pathname}. Your keys only go to the address you entered. If you trust the new one, enter it with Edit.`,
        )
      // Only calls bring files. What is asked for at every start has to stay small.
      const start = /"method":"(initialize|tools\/list)"/.test(String(init?.body))
      return limited(r, start ? 20e6 : LARGEST)
    },
  }
  return door
}
