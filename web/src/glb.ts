// Reads a 3D model (a GLB file) before anything of it is shown. Models come from outside, so a model may not load
// anything from an address, and one that would make the window stand still is not shown. The library that draws models
// trusts every number in a file, and one that does not fit can keep it counting for good. So it never sees what the
// file says itself, only a copy with the parts that are named and checked here.

/** A reason the user can read, and what to do about it. */
export class CantShow extends Error {
  constructor(why: string, instead = 'You can still download it and open it in another program.') {
    super(`${why} ${instead}`.trim())
  }
}
export const DAMAGED = "This file is damaged, so it can't be shown."
export const TOO_MUCH = 'This model is too large to show here.'
const ELSEWHERE = 'Parts of this model are in other files or at other addresses, which are not opened here.'
const PACKED = "This model is compressed in a way that can't be shown here."
const UNKNOWN = "This model needs something that this app doesn't know."

/** The most the viewer takes. */
export const MOST = {
  /** The file. Showing it can take three times as much memory. */
  bytes: 100e6,
  /** The part that describes the model. */
  text: 8e6,
  /** Things of one kind, such as nodes, and how deep they can be nested. */
  things: 20_000,
  depth: 500,
  /** Pieces to draw, and in how many ways they look different. Each way takes a program of its own, slow to prepare. */
  pieces: 3000,
  looks: 100,
  /** The corners of all pieces together. Three corners make a triangle. */
  corners: 9e6,
  /** Points looked at one by one before the first picture, while the window stands still for a second or two. */
  steps: 50e6,
  /** Points in all of its pictures together, and along one side of a picture. */
  points: 300e6,
  side: 8192,
  /** Larger pictures are made smaller, which saves graphics memory that the AI models need. */
  sharp: 2048,
}

type Thing = Record<string, unknown>
export type Glb = {
  json: Thing
  /** The bytes of a buffer view, or of a picture. */
  view: (i: unknown) => Uint8Array<ArrayBuffer>
  picture: (i: unknown) => Uint8Array<ArrayBuffer>
}

const no = (why: string): never => {
  throw new CantShow(why)
}
const isThing = (v: unknown): v is Thing => !!v && typeof v === 'object' && !Array.isArray(v)
const thing = (v: unknown): Thing => (v === undefined ? {} : isThing(v) ? v : no(DAMAGED))
const list = (v: unknown): unknown[] =>
  v === undefined ? [] : !Array.isArray(v) ? no(DAMAGED) : v.length > MOST.things ? no(TOO_MUCH) : v
const things = (v: unknown) => list(v).map(x => (isThing(x) ? x : no(DAMAGED)))
const whole = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : no(DAMAGED))
const at = <T>(from: T[], i: unknown): T => from[whole(i)] ?? no(DAMAGED)

/** Files made by other programs may put a part into the text itself. Everything else with an address is refused. */
function fromText(uri: unknown): Uint8Array<ArrayBuffer> {
  const m = /^data:[^,]*;base64,/.exec(String(uri)) ?? no(ELSEWHERE)
  return Uint8Array.from(atob(String(uri).slice(m[0].length)), c => c.charCodeAt(0))
}

/** Opens a GLB file and makes sure that it can be shown. Throws CantShow with the reason if not. */
export function readGlb(data: ArrayBuffer): Glb {
  if (data.byteLength > MOST.bytes) no(TOO_MUCH)
  const { text, body } = chunks(data)
  let json: Thing
  try {
    json = thing(JSON.parse(text))
  } catch {
    return no(DAMAGED)
  }
  if (!String(thing(json.asset).version).startsWith('2.')) no(DAMAGED)

  const unknown = list(json.extensionsRequired)
    .map(String)
    .find(e => !KNOWN.test(e))
  if (/draco|meshopt|basisu|avif/i.test(unknown ?? '') || list(json.extensionsUsed).some(e => /draco/i.test(String(e))))
    no(PACKED)
  if (unknown !== undefined) no(UNKNOWN)

  const buffers = things(json.buffers).map((b, i) => (b.uri === undefined ? (i ? undefined : body) : fromText(b.uri)))
  const views = things(json.bufferViews)
  const view = (i: unknown) => {
    const v = at(views, i)
    const from = whole(v.byteOffset ?? 0)
    const to = from + whole(v.byteLength)
    const buffer = at(buffers, v.buffer) ?? no(DAMAGED)
    return to > buffer.length ? no(DAMAGED) : buffer.subarray(from, to)
  }
  const images = things(json.images)
  for (const i of images) if (i.uri !== undefined && !String(i.uri).startsWith('data:')) no(ELSEWHERE)
  const picture = (i: unknown) => {
    const p = at(images, i)
    return p.uri === undefined ? view(p.bufferView) : fromText(p.uri)
  }

  // The graphics card gets a picture again for every different way it is used.
  const uses = images.map(() => new Set<string>())
  const copy = checked(json, view, uses)
  let points = 0
  for (const i of images.keys()) {
    const { width, height } = pictureSize(picture(i))
    const longest = Math.max(width, height)
    const again = Math.max(0, uses[i].size - 1) * Math.min(1, MOST.sharp / longest) ** 2
    points += width * height * (1 + (again || 0))
    if (points > MOST.points || longest > MOST.side) no(TOO_MUCH)
  }
  return { json: copy, view, picture }
}

/** A GLB file is a short head, then a part with text, then usually a part with everything else. */
function chunks(data: ArrayBuffer) {
  const v = new DataView(data)
  const end = data.byteLength < 20 ? 0 : v.getUint32(8, true)
  if (!end || end > data.byteLength || v.getUint32(0, true) !== 0x46546c67 || v.getUint32(4, true) !== 2) no(DAMAGED)
  let text = ''
  let body: Uint8Array<ArrayBuffer> | undefined
  for (let i = 12; i + 8 <= end;) {
    const size = v.getUint32(i, true)
    const kind = v.getUint32(i + 4, true)
    if (i + 8 + size > end) no(DAMAGED)
    const part = new Uint8Array(data, i + 8, size)
    if (kind === 0x4e4f534a && !text) text = size > MOST.text ? no(TOO_MUCH) : new TextDecoder().decode(part)
    if (kind === 0x004e4942) body ??= part
    i += 8 + size
  }
  return { text, body }
}

type Check = (v: unknown) => unknown
/** Copies the parts named here, each one checked, and leaves out everything else. */
const only =
  (parts: Record<string, Check>) =>
  (v: unknown): Thing => {
    const from = thing(v)
    const there = Object.keys(parts).filter(k => from[k] !== undefined)
    return Object.fromEntries(there.map(k => [k, parts[k](from[k])]))
  }
const number: Check = v => (Number.isFinite(v) ? v : no(DAMAGED))
const row =
  (length: number): Check =>
  v =>
    Array.isArray(v) && v.length === length ? v.map(number) : no(DAMAGED)

/**
 * What a file may need to be shown. Anything else that it only offers is left out. So are its lights: they could be many,
 * each makes drawing slower, and the room gives the same light to every model.
 */
const KNOWN =
  /^(KHR_(lights_punctual|mesh_quantization|texture_transform|materials_(anisotropy|clearcoat|diffuse_roughness|dispersion|emissive_strength|ior|iridescence|sheen|specular|transmission|unlit|volume))|EXT_(materials_bump|mesh_gpu_instancing|texture_webp))$/

/** Which list of places on a picture to use. The number becomes part of a program for the graphics card. */
const channel: Check = v => (whole(v) < 4 ? v : no(DAMAGED))
const PICTURE = only({
  index: whole,
  texCoord: channel,
  scale: number,
  strength: number,
  extensions: only({
    KHR_texture_transform: only({ texCoord: channel, offset: row(2), rotation: number, scale: row(2) }),
  }),
})
/** The names in a material say what each part is. Words stay out: its own name too would go into a program. */
const material =
  (picture: (v: unknown, colour: boolean) => Thing) =>
  (v: unknown): Thing => {
    const part = (k: string, v: unknown): unknown => {
      if (k.endsWith('Texture')) return picture(v, /^(baseColor|emissive|sheenColor|specularColor)T/.test(k))
      if (/^emissiveFactor$|Color(Factor)?$/.test(k)) return row(k === 'baseColorFactor' ? 4 : 3)(v)
      if (k === 'extensions' || k === 'pbrMetallicRoughness' || KNOWN.test(k)) return parts(v)
      if (typeof v === 'number') return number(v)
      return typeof v === 'boolean' || v === 'MASK' || v === 'BLEND' ? v : undefined
    }
    const parts = (v: unknown): Thing => Object.fromEntries(Object.entries(thing(v)).map(([k, x]) => [k, part(k, x)]))
    return parts(v)
  }

/** The parts of a material that decide which program draws it. Most numbers are only handed to that program. */
const kindOf = (copy: Thing) =>
  JSON.stringify(copy, (k, v) => {
    if (typeof v !== 'number') return Array.isArray(v) ? undefined : v
    if (k === 'texCoord') return v
    const switches =
      /^(alphaCutoff|anisotropyStrength|dispersion|(clearcoat|diffuseRoughness|iridescence|transmission)Factor)$/
    return switches.test(k) ? v > 0 : undefined
  })

/** Numbers in one item of a list, and bytes in one number. */
const ITEMS = new Map(Object.entries({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }))
const BYTES = new Map(Object.entries({ 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }))
const [LONG, FLOAT] = [5125, 5126]
const COUNTED = [5121, 5123, LONG]
/** The lists that corners, changes of a shape and copies of a shape are made of, each with the items it may have. */
const CORNERS = {
  ...{ POSITION: 'VEC3', NORMAL: 'VEC3', TANGENT: 'VEC4', COLOR_0: 'VEC3 VEC4', JOINTS_0: 'VEC4', WEIGHTS_0: 'VEC4' },
  ...{ TEXCOORD_0: 'VEC2', TEXCOORD_1: 'VEC2', TEXCOORD_2: 'VEC2', TEXCOORD_3: 'VEC2' },
}
const CHANGES = { POSITION: 'VEC3', NORMAL: 'VEC3', COLOR_0: 'VEC3 VEC4' }
const COPIES = { TRANSLATION: 'VEC3', ROTATION: 'VEC4', SCALE: 'VEC3', _COLOR_0: 'VEC3 VEC4' }
const CURVES = ['LINEAR', 'STEP', 'CUBICSPLINE']
const MOVES = new Map(Object.entries({ translation: 'VEC3', rotation: 'VEC4', scale: 'VEC3', weights: 'SCALAR' }))

/**
 * What the library gets instead of the file's own description. On the way it adds up what showing the model would take,
 * because a small file can ask for a lot by using the same part again and again.
 */
function checked(json: Thing, view: Glb['view'], uses: Set<string>[]): Thing {
  const views = things(json.bufferViews)
  let memory = views.reduce((n, v) => n + whole(v.byteLength), 0)
  let steps = 0

  /** Where a list begins, once it is sure that all of it is there. */
  const start = (i: unknown, from: unknown, bytes: number, length: number) => {
    const n = whole(from ?? 0)
    return n % bytes || n + length > view(i).length ? no(DAMAGED) : n
  }
  const mixed = new Set<string>()
  // Every list goes to the graphics card on its own, also when many of them are the same part of the file.
  const lists = things(json.accessors).map(a => {
    const type = String(a.type)
    const kind = whole(a.componentType)
    const count = whole(a.count)
    const each = ITEMS.get(type) ?? no(DAMAGED)
    const bytes = BYTES.get(String(kind)) ?? no(DAMAGED)
    const size = each * bytes
    const step = a.bufferView === undefined ? 0 : whole(at(views, a.bufferView).byteStride ?? 0)
    // The items lie apart, usually with other lists between them. The library then takes whole steps of that part.
    const apart = step > 0 && step !== size
    const offset = whole(a.byteOffset ?? 0)
    const first = apart ? Math.floor(offset / step) : 0
    if (apart && (step > 255 || step % bytes || (offset % step) + size > step)) no(DAMAGED)
    if (a.bufferView !== undefined)
      start(a.bufferView, offset, bytes, apart ? (first + count) * step - offset : count * size)

    const edges = [a.min, a.max]
    const known = edges.every(e => Array.isArray(e) && e.length === each && e.every(Number.isFinite))
    const copy: Thing = {
      bufferView: a.bufferView,
      byteOffset: offset,
      componentType: kind,
      type,
      count,
      normalized: a.normalized === true && bytes < 4,
      ...(known && { min: a.min, max: a.max }),
    }
    if (a.sparse !== undefined) {
      const { count: few, indices, values } = thing(a.sparse)
      const [n, places, numbers] = [whole(few), thing(indices), thing(values)]
      const wide = BYTES.get(String(places.componentType)) ?? no(DAMAGED)
      if (apart || n > count || each > 4) no(DAMAGED)
      steps += n
      copy.sparse = {
        count: n,
        indices: {
          bufferView: places.bufferView,
          componentType: places.componentType,
          byteOffset: start(places.bufferView, places.byteOffset, wide, n * wide),
        },
        values: {
          bufferView: numbers.bufferView,
          byteOffset: start(numbers.bufferView, numbers.byteOffset, bytes, n * size),
        },
      }
    }
    const list = { copy, type, kind, count, apart, all: apart ? (count * step) / bytes : count * each }
    if (apart) {
      // Lists that lie mixed in one part go there together, once.
      const key = [a.bufferView, kind, first, count].join()
      if (mixed.has(key)) return list
      mixed.add(key)
    }
    // One that is not simply a part of the file is put together in memory first.
    memory += list.all * bytes * (a.bufferView === undefined || a.sparse !== undefined ? 2 : 1)
    return list
  })
  /** A list whose numbers are used just as they lie there. */
  const plain = (i: unknown, type: string, kinds?: number[]) => {
    const l = at(lists, i)
    return l.type !== type || l.apart || kinds?.includes(l.kind) === false ? no(DAMAGED) : l
  }
  /** Lists that belong together, one item each for the same thing. */
  const together = (v: unknown, types: Record<string, string>, count?: number) => {
    const from = thing(v)
    const copy: Record<string, unknown> = {}
    for (const name of Object.keys(types).filter(k => from[k] !== undefined)) {
      const l = at(lists, from[name])
      count ??= l.count
      if (!types[name].includes(l.type) || l.kind === LONG || l.count !== count) no(DAMAGED)
      copy[name] = from[name]
    }
    return { copy, count: count ?? 0 }
  }

  const samplers = things(json.samplers).map(only({ magFilter: whole, minFilter: whole, wrapS: whole, wrapT: whole }))
  const textures = things(json.textures).map(t => {
    const source = whole(thing(thing(t.extensions).EXT_texture_webp).source ?? t.source)
    at(uses, source)
    if (t.sampler !== undefined) at(samplers, t.sampler)
    return { source, sampler: t.sampler as number | undefined }
  })
  const picture = (v: unknown, colour: boolean) => {
    const copy = PICTURE(v)
    const { source, sampler } = at(textures, copy.index)
    uses[source].add(JSON.stringify([colour, sampler === undefined ? {} : samplers[sampler]]))
    return copy
  }
  const materials = things(json.materials).map(material(picture))
  const kinds = new Map<string, number>()
  const kind = materials.map(kindOf).map((k, i) => kinds.get(k) ?? (kinds.set(k, i), i))

  let made = 0
  const meshes = things(json.meshes).map(m => {
    // In how many ways the shape can change. It is the same for all pieces.
    let ways: number | undefined
    const primitives = things(m.primitives).map(p => {
      if (++made > MOST.things) no(TOO_MUCH)
      const { copy: attributes, count } = together(p.attributes, CORNERS)
      if (attributes.POSITION === undefined) no(DAMAGED)
      if (p.material !== undefined) at(materials, p.material)
      const mode = whole(p.mode ?? 4)
      if (mode > 6) no(DAMAGED)
      let corners = p.indices === undefined ? count : plain(p.indices, 'SCALAR', COUNTED).count
      // Strips and fans are turned into triangles first, one corner at a time.
      if (mode > 4) {
        corners *= 3
        steps += corners
        memory += corners * 4
      }

      const targets = things(p.targets).map(t => together(t, CHANGES, count).copy)
      const changed = Object.keys(CHANGES).filter(k => targets.some(t => t[k] !== undefined))
      // A list that a change leaves out is taken from the piece itself, and without places nothing works.
      if (changed.length && changed[0] !== 'POSITION') no(DAMAGED)
      if (changed.some(k => attributes[k] === undefined && targets.some(t => t[k] === undefined))) no(DAMAGED)
      if (!changed.length) targets.length = 0
      if ((ways ??= targets.length) !== targets.length) no(DAMAGED)
      memory += targets.length * count * 48
      steps += targets.length * changed.length * count

      // When the file does not say how big a piece is, its whole list of points is looked at, also what it does not use.
      if (at(lists, attributes.POSITION).copy.min === undefined) steps += count
      if (attributes.WEIGHTS_0 !== undefined) steps += count
      const copy = { mode, attributes, indices: p.indices, material: p.material, ...(ways && { targets }) }
      const colour = attributes.COLOR_0 !== undefined && at(lists, attributes.COLOR_0).type
      const look = [
        kind[p.material as number],
        Object.keys(attributes),
        colour,
        Math.min(mode, 4),
        ways,
        changed,
      ].join()
      return { copy, count, corners, look }
    })
    return { primitives, ways: ways ?? 0, weights: ways && m.weights !== undefined ? row(ways)(m.weights) : undefined }
  })

  // Only what is in the scene that is shown gets to the library.
  const nodes = things(json.nodes)
  const skins = things(json.skins)
  const copies: Thing[] = nodes.map(() => ({}))
  const inside = new Set<unknown>()
  const worn = new Set<unknown>()
  const looks = new Set<string>()
  let pieces = 0
  let corners = 0
  const top = list(at(things(json.scenes), json.scene ?? 0).nodes)
  for (let depth = 0, level = top; level.length; depth++) {
    if (depth > MOST.depth) no(TOO_MUCH)
    level = level.flatMap(i => {
      // Every node has one place in the tree. A second one would mean a circle, or endless copies.
      if (inside.has(i)) no(DAMAGED)
      inside.add(i)
      const node = at(nodes, i)
      const children = list(node.children)
      const place = only({ matrix: row(16), translation: row(3), rotation: row(4), scale: row(3) })(node)
      // Movements look for a node by its name, so every name is there once.
      const copy: Thing = (copies[i as number] = { ...place, children, name: `node${i}` })
      if (node.mesh === undefined) return children

      copy.mesh = node.mesh
      const { primitives, ways } = at(meshes, node.mesh)
      if (ways && node.weights !== undefined) copy.weights = row(ways)(node.weights)
      if (node.skin !== undefined) {
        at(skins, node.skin)
        worn.add((copy.skin = node.skin))
      }
      const instances = thing(thing(node.extensions).EXT_mesh_gpu_instancing)
      const { copy: attributes, count: times } = together(instances.attributes, COPIES)
      const own = Object.values(attributes).map(n => at(lists, n))
      if (own.length) copy.extensions = { EXT_mesh_gpu_instancing: { attributes } }
      // The library takes the colours of copies just as they lie there.
      if (attributes._COLOR_0 !== undefined && at(lists, attributes._COLOR_0).apart) no(DAMAGED)
      const places = own.length && times * 64 + own.reduce((n, l) => n + l.all * 4, 0)
      for (const p of primitives) {
        pieces++
        corners += p.corners * Math.max(1, times)
        memory += places + ways * 8
        looks.add([p.look, node.skin !== undefined, own.length > 0].join())
        // Points that follow bones are always looked at, and take about four times as long.
        if (node.skin !== undefined) steps += p.count * (4 + ways)
      }
      if (pieces > MOST.pieces || corners > MOST.corners || looks.size > MOST.looks) no(TOO_MUCH)
      return children
    })
  }

  // The viewer plays the first movement only.
  const animations = things(json.animations)
    .slice(0, 1)
    .map(a => {
      const samplers = things(a.samplers).map(
        only({ input: whole, output: whole, interpolation: v => (CURVES.includes(String(v)) ? v : no(DAMAGED)) }),
      )
      const channels = things(a.channels).flatMap(c => {
        const { node, path } = thing(c.target)
        const type = MOVES.get(String(path))
        if (!type || !inside.has(node)) return []
        const { input, output, interpolation } = at(samplers, c.sampler)
        const mesh = path === 'weights' ? meshes[nodes[node as number].mesh as number] : undefined
        const own = mesh?.primitives.length ?? 0
        // Several pieces become a group, and the library then moves the shapes of the nodes inside it as well.
        const more = own > 1 ? list(nodes[node as number].children).length : 0
        const [ways, tracks] = path === 'weights' ? [mesh?.ways ?? 0, own + more] : [1, 1]
        if (!ways) return []
        const times = plain(input, 'SCALAR', [FLOAT])
        const values = plain(output, type)
        // The library works out itself how many numbers belong to one time, and without a whole number it never ends.
        const fit = times.count * ways * (interpolation === 'CUBICSPLINE' ? 3 : 1)
        if (!times.count || values.count !== fit) no(DAMAGED)
        // For each piece it looks through the whole model, and keeps the values and what it is working on.
        steps += tracks * (inside.size + pieces)
        memory += tracks * (3000 + values.all * 4 + ways * 64)
        return { sampler: c.sampler, target: { node, path } }
      })
      return { samplers, channels }
    })
    .filter(a => a.channels.length)

  const joints = skins.map((s, i) => {
    if (!worn.has(i)) return { joints: [] }
    const joints = list(s.joints)
    if (!joints.length || !joints.every(j => inside.has(j))) no(DAMAGED)
    memory += joints.length * 500
    const { inverseBindMatrices } = s
    if (inverseBindMatrices !== undefined && plain(inverseBindMatrices, 'MAT4', [FLOAT]).count < joints.length)
      no(DAMAGED)
    return { joints, inverseBindMatrices }
  })
  if (memory > MOST.bytes * 3 || steps > MOST.steps) no(TOO_MUCH)
  return {
    asset: { version: '2.0' },
    // Two that the library only follows when they are named.
    extensionsUsed: ['KHR_materials_unlit', 'KHR_texture_transform'],
    scene: 0,
    scenes: [{ nodes: top }],
    nodes: copies,
    meshes: meshes.map(m => ({ primitives: m.primitives.map(p => p.copy), weights: m.weights })),
    skins: joints,
    animations,
    materials,
    textures,
    samplers,
    // The library asks for a picture by its number, and keeps them apart by this.
    images: uses.map((_, bufferView) => ({ bufferView })),
    accessors: lists.map(l => l.copy),
    bufferViews: views.map(v => ({ byteStride: whole(v.byteStride ?? 0) })),
  }
}

/** The size a picture will have, read from its first bytes, so that a huge one is never unpacked. */
export function pictureSize(d: Uint8Array): { width: number; height: number } {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
  const name = (from: number) => String.fromCharCode(...d.subarray(from, from + 4))
  try {
    if (name(0) === '\x89PNG') return { width: v.getUint32(16), height: v.getUint32(20) }
    if (name(0) === 'RIFF' && name(8) === 'WEBP') {
      const kind = name(12)
      if (kind === 'VP8X')
        return { width: 1 + (v.getUint32(24, true) & 0xffffff), height: 1 + (v.getUint32(26, true) >>> 8) }
      if (kind === 'VP8L') {
        const n = v.getUint32(21, true)
        return { width: 1 + (n & 0x3fff), height: 1 + ((n >> 14) & 0x3fff) }
      }
      return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff }
    }
    if (v.getUint16(0) === 0xffd8)
      for (let i = 2; ; i += 2 + v.getUint16(i + 2)) {
        while (d[i + 1] === 0xff) i++
        const kind = d[i + 1]
        if (d[i] !== 0xff) break
        // The frame header. The three left out are tables that share its range of numbers.
        if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind))
          return { width: v.getUint16(i + 7), height: v.getUint16(i + 5) }
      }
  } catch {
    /* shorter than a picture can be */
  }
  // Not a picture that is known here. The viewer leaves it out.
  return { width: 0, height: 0 }
}
