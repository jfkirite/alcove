// A picture or video on its way: a wall that is tiled as the work gets done, and opens on the result.
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { Size } from '../look.tsx'

const TILES = 96
/** The four corners of a pattern file. Each holds the same tile, turned another way. */
export const CORNERS = ['0 0', '100% 0', '100% 100%', '0 100%']
/** Always the same "random" number for the same tile, so a wall never changes its mind. */
const chance = (n: number) => (Math.sin(n * 127.1) * 43758.5453) % 1

type Props = { share: number; size: Size; open?: boolean; onOpen?: () => void }
/** Tiles are laid from the floor up, like a tide with a ragged edge. `open` takes them away again. */
function Mosaic({ share, size: { width, height }, open, onOpen }: Props) {
  const across = Math.max(6, Math.round(Math.sqrt((TILES * width) / height)))
  const rows = Math.max(4, Math.round((across * height) / width))
  const tiles = useMemo(() => {
    const all = Array.from({ length: across * rows }, (_, i) => {
      const fromFloor = rows - 1 - Math.floor(i / across)
      return { i, at: fromFloor + Math.abs(chance(i + 1)) * 2.2, turn: Math.floor(Math.abs(chance(i + 7)) * 4) }
    })
    const place = new Map([...all].sort((a, b) => a.at - b.at).map((t, n) => [t.i, n]))
    return all.map(t => ({ ...t, place: place.get(t.i)! }))
  }, [across, rows])
  const all = tiles.length
  const laid = Math.round(share * all)
  return (
    <div
      className={`mosaic ${open ? 'open' : ''}`}
      style={
        {
          '--across': across,
          '--rows': rows,
          aspectRatio: `${width} / ${height}`,
          width: `min(100%, 62vh * ${width / height})`,
        } as CSSProperties
      }
      aria-hidden="true"
    >
      {tiles.map(t => (
        <i
          key={t.i}
          className={t.place < laid ? 'laid' : ''}
          style={
            { backgroundPosition: CORNERS[t.turn], '--wait': `${Math.round((t.place / all) * 650)}ms` } as CSSProperties
          }
          onAnimationEnd={t.place === all - 1 ? onOpen : undefined}
        />
      ))}
    </div>
  )
}

export const Making = ({ size, share = 0 }: { size: Size; share?: number }) => (
  <div className="niche">
    <Mosaic share={share} size={size} />
  </div>
)

type MadeProps = { size?: Size; fresh: boolean; children: ReactNode }
/** The niche a picture hangs in. One that was finished just now still stands behind its wall of tiles, until it is loaded. */
export function Made({ size, fresh, children }: MadeProps) {
  const [veil, setVeil] = useState<'closed' | 'open' | ''>(fresh ? 'closed' : '')
  const seen = () => setVeil(v => v && 'open')
  return (
    <div className="niche" onLoadCapture={seen} onLoadedDataCapture={seen} onErrorCapture={() => setVeil('')}>
      <div className="frame">
        {children}
        {veil && size && <Mosaic share={1} size={size} open={veil === 'open'} onOpen={() => setVeil('')} />}
      </div>
    </div>
  )
}
