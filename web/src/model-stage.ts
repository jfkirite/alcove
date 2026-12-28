// Draws one 3D model. Loaded only when a chat has a model, because the library behind it is large.
import {
  AnimationMixer,
  Box3,
  DirectionalLight,
  Group,
  InstancedMesh,
  LoadingManager,
  Mesh,
  NeutralToneMapping,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  Sphere,
  Texture,
  WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { CantShow, DAMAGED, MOST, pictureSize, readGlb, TOO_MUCH, type Glb } from './glb.ts'

const NO_3D = '3D pictures are switched off in this window, so the model can not be drawn.'
const TOO_SLOW = 'This model took too long to load.'
/** Up and down, in degrees, how much the viewer sees. */
const ANGLE = 32
const STEP = Math.PI / 12

export type View = number[]
export type Stage = {
  canvas: HTMLCanvasElement
  /** The model has movement of its own, such as walking. */
  moves: boolean
  play: (on: boolean) => void
  /** Answers a key and says whether it did something. */
  key: (e: { key: string; shiftKey: boolean }) => boolean
  zoom: (closer: boolean) => void
  reset: () => void
  /** Whether the wheel and every finger work on the model. Otherwise they scroll the page. */
  hold: (on: boolean) => void
  view: () => View
  /** What is on screen now, as a picture. */
  still: () => Promise<Blob | null>
  /** Gives the graphics memory back. */
  free: () => void
}
type Options = { view?: View; signal: AbortSignal; onLost: () => void }

export async function openStage(src: string, { view, signal: left, onLost }: Options): Promise<Stage> {
  const late = AbortSignal.timeout(60_000)
  const signal = AbortSignal.any([left, late])
  const canvas = document.createElement('canvas')
  // The weaker graphics chip is enough here, where there are two.
  const context = canvas.getContext('webgl2', { antialias: true, powerPreference: 'low-power' })
  if (!context) throw new CantShow(NO_3D)
  const pictures: ImageBitmap[] = []
  const undo: (() => void)[] = [() => pictures.forEach(p => p.close())]
  const free = () => {
    for (const f of undo.splice(0).reverse()) f()
  }
  try {
    const renderer = new WebGLRenderer({ canvas, context })
    undo.push(() => {
      renderer.dispose()
      renderer.forceContextLoss()
    })
    renderer.toneMapping = NeutralToneMapping
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))

    const glb = readGlb(await download(src, signal))
    const { model, mixer, round, moves } = await orStop(build(glb, pictures), signal)
    // Every model gets the same size here, so that the same steps and distances fit them all.
    model.position.sub(round.center)
    const holder = new Group().add(model)
    holder.scale.setScalar(1 / round.radius)
    const scene = new Scene().add(holder)
    const room = new RoomEnvironment()
    const light = new PMREMGenerator(renderer)
    scene.environment = light.fromScene(room, 0.04).texture
    scene.environmentIntensity = 0.65
    room.dispose()
    light.dispose()

    // A lamp that comes along with the viewer gives the visible side its shape.
    const camera = new PerspectiveCamera(ANGLE, 1, 0.01, 50)
    const lamp = new DirectionalLight(0xffffff, 1.5)
    lamp.position.set(-1.5, 2, 1)
    scene.add(camera.add(lamp, lamp.target))
    const far = 1.02 / Math.sin((ANGLE * Math.PI) / 360)
    camera.position.set(0.55, 0.35, 1).setLength(far)
    const controls = new OrbitControls(camera, canvas)
    undo.push(() => controls.dispose())
    controls.saveState()
    controls.minDistance = 0.1
    controls.maxDistance = far * 3
    controls.zoomToCursor = true
    controls.enableDamping = !matchMedia('(prefers-reduced-motion: reduce)').matches
    controls.dampingFactor = 0.15
    controls.cursorStyle = 'grab'
    const hold = (on: boolean) => {
      controls.enableZoom = on
      canvas.style.touchAction = on ? 'none' : 'pan-y'
    }
    hold(false)
    if (view) {
      camera.position.fromArray(view)
      controls.target.fromArray(view, 3)
    }

    // Draws only when something changed, so a model that rests costs nothing.
    let frame = 0
    let playing = false
    let last = 0
    const draw = (now = 0) => {
      frame = 0
      if (playing) mixer.update(Math.min(0.1, (now - last) / 1000))
      last = now
      controls.update()
      renderer.render(scene, camera)
      if (playing) ask()
    }
    const ask = () => {
      frame ||= requestAnimationFrame(draw)
    }
    undo.push(() => cancelAnimationFrame(frame))
    controls.addEventListener('change', ask)
    const fit = () => {
      const { clientWidth: width, clientHeight: height } = canvas
      if (!width || !height) return
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      // In a tall frame the sides are what the model has to fit between.
      const half = Math.tan((ANGLE * Math.PI) / 360) / Math.min(1, camera.aspect)
      camera.fov = (Math.atan(half) * 360) / Math.PI
      camera.updateProjectionMatrix()
      // At once, because a new size empties the picture.
      renderer.render(scene, camera)
    }
    await orStop(renderer.compileAsync(scene, camera), signal)
    const watch = new ResizeObserver(fit)
    watch.observe(canvas)
    undo.push(() => watch.disconnect())
    const lost = (e: Event) => {
      e.preventDefault()
      onLost()
    }
    canvas.addEventListener('webglcontextlost', lost)
    undo.push(() => canvas.removeEventListener('webglcontextlost', lost))

    const zoom = (closer: boolean) => controls.dollyIn(closer ? 0.8 : 1.25) // a smaller number is a shorter distance
    const reset = () => controls.reset()
    const key = (e: { key: string; shiftKey: boolean }) => {
      // The model follows the arrow, as it follows a dragging pointer.
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
      if (arrow && e.shiftKey) controls.pan(arrow[0] * 40, arrow[1] * 40)
      else if (arrow) {
        controls.rotateLeft(arrow[0] * STEP)
        controls.rotateUp(arrow[1] * STEP)
      } else if (e.key === '+' || e.key === '=') zoom(true)
      else if (e.key === '-') zoom(false)
      else if (e.key === '0' || e.key === 'Home') reset()
      else return false
      return true
    }
    return {
      canvas,
      moves,
      play(on) {
        playing = on
        last = performance.now()
        ask()
      },
      key,
      zoom,
      reset,
      hold,
      view: () => [...camera.position.toArray(), ...controls.target.toArray()],
      still() {
        renderer.render(scene, camera)
        return new Promise(ok => canvas.toBlob(ok, 'image/webp', 0.9))
      },
      free,
    }
  } catch (e) {
    free()
    if (e instanceof CantShow || left.aborted) throw e
    throw new CantShow(late.aborted ? TOO_SLOW : DAMAGED)
  }
}

/** The answer, or an error as soon as the work is no longer wanted. */
const orStop = <T>(work: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((ok, no) => {
    const stop = () => no(signal.reason)
    if (signal.aborted) stop()
    signal.addEventListener('abort', stop, { once: true })
    work.then(ok, no).finally(() => signal.removeEventListener('abort', stop))
  })

async function download(src: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const r = await fetch(src, { signal }).catch(e => {
    signal.throwIfAborted()
    throw new CantShow(`The model could not be loaded: ${e.message}`, '')
  })
  if (!r.ok) throw new CantShow((await r.json().catch(() => null))?.error ?? 'The model could not be loaded.', '')
  if (Number(r.headers.get('content-length')) > MOST.bytes) {
    void r.body?.cancel()
    throw new CantShow(TOO_MUCH)
  }
  return r.arrayBuffer()
}

/** Turns the checked file into something that can be drawn. Nothing in here may load from an address. */
export async function build(glb: Glb, pictures: ImageBitmap[]) {
  const manager = new LoadingManager()
  manager.setURLModifier(() => {
    throw new CantShow(DAMAGED)
  })
  const loader = new GLTFLoader(manager)
  loader.register(parser => {
    const known = new Map<number, Promise<Texture>>()
    let last: Promise<unknown> = Promise.resolve()
    // The usual way goes through a blob address, which the rules of this page don't allow. One at a time saves memory.
    parser.loadImageSource = i => {
      const same = known.get(i)
      if (same) return same.then(t => t.clone())
      const mine = last.then(() => texture(glb.picture(i), pictures))
      last = mine.catch(() => {})
      known.set(i, mine)
      return mine
    }
    return { name: 'own parts only', loadBufferView: async i => glb.view(i).slice().buffer }
  })
  // The loader also takes text that was read already, and so it shows exactly what was checked.
  const { scene: model, animations } = await loader.parseAsync(glb.json as unknown as string, '')
  model.traverse(o => {
    o.frustumCulled = false
    // The library leaves this out for copies of a shape that can change, and then fails when it draws them.
    if (o instanceof InstancedMesh) Mesh.prototype.updateMorphTargets.call(o)
  })
  const mixer = new AnimationMixer(model)
  if (animations.length) {
    mixer.clipAction(animations[0]).play()
    mixer.update(0)
  }
  const round = new Box3().setFromObject(model).getBoundingSphere(new Sphere())
  if (!(round.radius > 0 && round.radius < Infinity)) throw new CantShow('There is nothing to see in this model.')
  return { model, mixer, round, moves: animations.length > 0 }
}

async function texture(data: Uint8Array<ArrayBuffer>, pictures: ImageBitmap[]): Promise<Texture> {
  const { width, height } = pictureSize(data)
  if (!width || !height) throw new Error('unknown kind of picture')
  const smaller = MOST.sharp / Math.max(width, height)
  const side = (n: number) => Math.max(1, Math.round(n * smaller))
  const picture = await createImageBitmap(new Blob([data]), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
    ...(smaller < 1 ? { resizeWidth: side(width), resizeHeight: side(height), resizeQuality: 'high' as const } : {}),
  })
  pictures.push(picture)
  const t = new Texture(picture)
  t.needsUpdate = true
  return t
}
