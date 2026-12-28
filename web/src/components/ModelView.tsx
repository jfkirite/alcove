// A 3D model in the chat. It can be turned and zoomed, here or in the full window.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Stage, View } from '../model-stage.ts'
import { Button, IconButton } from './controls.tsx'
import { Dialog } from './Dialog.tsx'

/** Models that can be turned right now. Each uses graphics memory, so there are only a few. */
const MOST_AWAKE = 3
type Model = {
  stage?: Stage
  loading?: AbortController
  /** Where the user left it, for when it comes back. */
  view?: View
  visible: boolean
  sleep: () => void
}
/** The one used longest ago comes first. */
const awake = new Set<Model>()
function use(m: Model) {
  awake.delete(m)
  awake.add(m)
  if (awake.size > MOST_AWAKE) [...awake].sort((a, b) => Number(a.visible) - Number(b.visible))[0].sleep()
}

/** Models load one after the other, so that a chat full of them does not hold up the window. */
let last: Promise<unknown> = Promise.resolve()
function inTurn(job: () => Promise<void>) {
  const mine = last.then(job)
  last = mine.catch(() => {})
  return mine
}

/** Wakes the model when it comes into view, and leaves only a picture of it when it is far away. */
function useModel(src: string, visible: boolean, near: boolean) {
  const [stage, setStage] = useState<Stage>()
  const [still, setStill] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const model = useRef<Model>({ visible, sleep: () => {} }).current
  model.visible = visible

  const drop = useCallback(() => {
    model.loading?.abort()
    model.loading = undefined
    awake.delete(model)
    const s = model.stage
    model.stage = undefined
    return s
  }, [model])
  /** Leaves a picture in its place and gives the graphics memory back. */
  model.sleep = () => {
    const s = drop()
    if (!s) return
    model.view = s.view()
    void s.still().then(picture => {
      if (picture) setStill(URL.createObjectURL(picture))
      setStage(now => (now === s ? undefined : now))
      s.free()
    })
  }

  const wake = useCallback(() => {
    if (model.stage || model.loading) return
    const ctl = (model.loading = new AbortController())
    setError('')
    setBusy(true)
    inTurn(async () => {
      // It may be out of view again before its turn comes.
      if (ctl.signal.aborted || !model.visible) return
      const { openStage } = await import('../model-stage.ts')
      const onLost = () => {
        drop()?.free()
        setStage(undefined)
      }
      const s = await openStage(src, { view: model.view, signal: ctl.signal, onLost })
      if (ctl.signal.aborted) return s.free()
      model.stage = s
      setStage(s)
      use(model)
    })
      .catch(e => ctl.signal.aborted || setError(e.message))
      .finally(() => {
        if (model.loading && model.loading !== ctl) return
        model.loading = undefined
        setBusy(false)
      })
  }, [src, model, drop])

  useEffect(() => {
    if (visible) wake()
  }, [visible, wake])
  useEffect(() => {
    if (!near) model.sleep()
  }, [near, model])
  useEffect(() => () => drop()?.free(), [drop])
  useEffect(() => () => URL.revokeObjectURL(still), [still])
  return { stage, still, error, busy, wake, used: () => model.stage && use(model) }
}

/** Whether an element is on screen, and whether it is at most a screen or so away. */
function useSight(box: React.RefObject<HTMLElement | null>) {
  const [sight, setSight] = useState({ visible: false, near: false })
  useEffect(() => {
    const root = box.current!.closest('.scroll')
    const watch = (what: 'visible' | 'near', rootMargin: string) => {
      const o = new IntersectionObserver(seen => setSight(s => ({ ...s, [what]: seen.at(-1)!.isIntersecting })), {
        root,
        rootMargin,
      })
      o.observe(box.current!)
      return o
    }
    const both = [watch('visible', '0px'), watch('near', '120% 0px')]
    return () => both.forEach(o => o.disconnect())
  }, [box])
  return sight
}

type TurntableProps = { stage: Stage; full?: boolean; onUse: () => void }
/** Holds the drawing. The same one moves between the chat and the full window, so nothing loads twice. */
function Turntable({ stage, full = false, onUse }: TurntableProps) {
  const holder = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    holder.current!.append(stage.canvas)
    stage.hold(full)
  }, [stage, full])
  return (
    <>
      <div
        className="model-view"
        ref={holder}
        role="application"
        tabIndex={0}
        aria-label="3D model. The arrow keys turn it, plus and minus zoom, and 0 goes back to the first view."
        onKeyDown={e => {
          if (e.ctrlKey || e.altKey || e.metaKey || !stage.key(e)) return
          e.preventDefault()
          onUse()
        }}
        // In the chat the wheel scrolls the page, until the model is pressed.
        onPointerDown={() => {
          stage.hold(true)
          onUse()
        }}
        onPointerLeave={() => stage.hold(full)}
      />
      <div className="model-tools">
        <span>Drag to turn</span>
        <IconButton small icon="minus" label="Zoom out" onClick={() => stage.zoom(false)} />
        <IconButton small icon="plus" label="Zoom in" onClick={() => stage.zoom(true)} />
        <IconButton small icon="reset" label="Back to the first view" onClick={stage.reset} />
      </div>
    </>
  )
}

/** `children` are the buttons that go below any file. */
export function ModelView({ src, children }: { src: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const { visible, near } = useSight(box)
  const [full, setFull] = useState(false)
  const [moving, setMoving] = useState(false)
  const { stage, still, error, busy, wake, used } = useModel(src, visible, near || full)
  useEffect(() => {
    if (!stage) {
      setFull(false)
      setMoving(false)
    }
  }, [stage])

  const move = stage?.moves && (
    <Button
      look="ghost"
      icon={moving ? 'pause' : 'play'}
      onClick={() => {
        stage.play(!moving)
        setMoving(!moving)
      }}
    >
      {moving ? 'Pause movement' : 'Play movement'}
    </Button>
  )
  return (
    <>
      <div className={`model ${error ? 'failed' : ''}`} ref={box}>
        {stage && !full && <Turntable stage={stage} onUse={used} />}
        {!stage && still && <img src={still} alt="3D model" />}
        {error && <p role="alert">{error}</p>}
        {!stage && busy && (
          <p className="working" role="status">
            <i className="dot live" />
            Loading the model
          </p>
        )}
        {!stage && !busy && !error && visible && <Button onClick={wake}>Show in 3D</Button>}
      </div>
      <figcaption>
        {children}
        {stage && (
          <Button look="ghost" icon="expand" onClick={() => setFull(true)}>
            Full window
          </Button>
        )}
        {move}
      </figcaption>
      {full && stage && (
        <Dialog full title="3D model" onClose={() => setFull(false)}>
          <div className="model">
            <Turntable stage={stage} onUse={used} full />
          </div>
          <div className="dialog-actions">
            {move}
            <Button onClick={() => setFull(false)}>Close</Button>
          </div>
        </Dialog>
      )}
    </>
  )
}
