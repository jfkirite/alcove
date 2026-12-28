// The arch that fills as graphics memory fills.
import { useId } from 'react'

const SHAPE = 'M4 58V24a20 20 0 0 1 40 0v34z'
type Props = { level: number; size?: number; busy?: boolean; mark?: boolean }
/** The alcove: an arch that fills as graphics memory fills. As a mark it is the app's logo. */
export function Arch({ level, size = 40, busy, mark }: Props) {
  const id = useId()
  const top = 58 - 52 * Math.min(1, Math.max(0.04, level))
  return (
    <svg
      className={`arch ${busy ? 'busy' : ''} ${mark ? 'mark' : ''}`}
      width={size * 0.8}
      height={size}
      viewBox="0 0 48 60"
      aria-hidden="true"
    >
      <clipPath id={id}>
        <path d={SHAPE} />
      </clipPath>
      <path className="arch-edge" d={SHAPE} />
      <g clipPath={`url(#${id})`}>
        <rect className="arch-room" width="48" height="60" />
        <g className="arch-fill" style={{ transform: `translateY(${top}px)` }}>
          <path d="M-48 3q12-6 24 0t24 0 24 0 24 0 24 0V64H-48z" />
        </g>
      </g>
    </svg>
  )
}
