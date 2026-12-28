// Plays a sound in the chat.
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Icon } from './Icon.tsx'

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** Only one sound plays at a time. */
let playing: HTMLAudioElement | null = null

export function Sound({ src }: { src: string }) {
  const audio = useRef<HTMLAudioElement>(null)
  const [on, setOn] = useState(false)
  const [at, setAt] = useState(0)
  const [length, setLength] = useState(0)
  const [failed, setFailed] = useState(false)
  // The browser reports the time only a few times a second, which looks jerky in a short sound.
  useEffect(() => {
    if (!on) return
    let frame = 0
    const tick = () => {
      setAt(audio.current?.currentTime ?? 0)
      frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [on])

  if (failed) {
    return <p className="note">This sound can't be played here. Download it to open it in another program.</p>
  }
  const toggle = () => {
    const a = audio.current!
    if (!a.paused) return a.pause()
    if (playing !== a) playing?.pause()
    playing = a
    a.play().catch(() => {}) // a file that can't be played reports that itself, below
  }
  const part = length ? (at / length) * 100 : 0
  return (
    <div className="sound">
      <audio
        ref={audio}
        src={src}
        preload="metadata"
        onPlay={() => setOn(true)}
        onPause={() => setOn(false)}
        onTimeUpdate={e => setAt(e.currentTarget.currentTime)}
        // Some recordings do not say how long they are.
        onDurationChange={e => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
        onError={() => setFailed(true)}
      />
      <button type="button" className="send" aria-label={on ? 'Pause' : 'Play'} onClick={toggle}>
        <Icon name={on ? 'pause' : 'play'} />
      </button>
      <input
        type="range"
        aria-label="Position in the sound"
        aria-valuetext={`${clock(at)} of ${clock(length)}`}
        max={100}
        step={0.5}
        value={part}
        disabled={!length}
        style={{ '--done': `${part}%` } as CSSProperties}
        onChange={e => {
          audio.current!.currentTime = (Number(e.target.value) / 100) * length
          setAt(audio.current!.currentTime)
        }}
      />
      <span>{length ? `${clock(at)} / ${clock(length)}` : clock(at)}</span>
    </div>
  )
}
