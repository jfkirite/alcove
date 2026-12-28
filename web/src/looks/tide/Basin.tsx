// A frame of the size of the picture, which fills while the picture is made. Then the water runs out and leaves it there.
import { useEffect, useState, type ReactNode } from 'react'
import type { Size } from '../look.tsx'
import { LightPath } from './Water.tsx'

const frame = ({ width, height }: Size) => ({
  aspectRatio: `${width} / ${height}`,
  width: `min(100%, 62vh * ${(width / height).toFixed(4)})`,
})
export function Basin({ size, share }: { size: Size; share?: number }) {
  const level = Math.max(0.05, share ?? 0)
  return (
    <div className="basin" style={frame(size)} aria-hidden="true">
      <div className="basin-water" style={{ transform: `translateY(${(1 - level) * 100}%)` }}>
        <i />
        <svg viewBox="66 0 100 150">
          <LightPath />
        </svg>
        <b className={level > 0.8 ? 'below' : ''}>{share !== undefined && `${Math.round(share * 100)}%`}</b>
      </div>
      <i className="gauge" />
    </div>
  )
}

type MadeProps = { size?: Size; fresh: boolean; children: ReactNode }
export const Made = ({ size, fresh, children }: MadeProps) =>
  fresh && size ? <Reveal size={size}>{children}</Reveal> : children

/** Shows something that was just made: the water over it drains away once the file is there. */
function Reveal({ size, children }: { size: Size; children: ReactNode }) {
  const [there, setThere] = useState(false)
  useEffect(() => {
    // A file that can't be shown must not stay under water.
    const t = setTimeout(() => setThere(true), 2500)
    return () => clearTimeout(t)
  }, [])
  const ready = () => setThere(true)
  return (
    <div
      className={`reveal ${there ? 'there' : ''}`}
      style={there ? undefined : frame(size)}
      onLoadCapture={ready}
      onLoadedDataCapture={ready}
    >
      {children}
      <div className="basin-water">
        <i />
      </div>
    </div>
  )
}
