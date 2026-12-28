// The alcove with the sea in it that each choice of effects has.
import { useId } from 'react'
import type { Effects } from '../look.tsx'

const WAVES: Record<Effects, number> = { full: 7, calm: 2.5, off: 0 }
const ARCH = 'M2 70V30a28 28 0 0 1 56 0v40z'

export function Sea({ effects }: { effects: Effects }) {
  const id = useId()
  const wave = WAVES[effects]
  return (
    <svg className="sea" viewBox="0 0 60 70">
      <clipPath id={id}>
        <path d={ARCH} />
      </clipPath>
      <g clipPath={`url(#${id})`}>
        <path className="sea-sky" d={ARCH} />
        <circle className="disc" cx="38" cy="24" r="5.5" />
        <path className="sea-far" d={`M-30 43q7.500-${wave} 15 0${'t15 0'.repeat(8)}V72H-30z`} />
        <path className="sea-near" d={`M-40 48q10-${wave} 20 0${'t20 0'.repeat(6)}V72H-40z`} />
      </g>
    </svg>
  )
}
