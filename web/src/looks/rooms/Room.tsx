// The rooms of the house: one behind each door, with its own tiles and one thing standing in it.
import type { ReactNode, Ref } from 'react'
import type { Mode } from '../../api.ts'

const [WHITE, SAFFRON, ROSE, BLUE, INK] = ['#fff4e6', '#f2a51f', '#e4486f', '#2657d8', '#2d1820']
/** What stands in each room, drawn from flat pieces as if cut from paper. The floor begins at 116. */
const THINGS: Record<Mode, ReactNode> = {
  // Two chairs, turned to each other
  chat: (
    <>
      <path fill={SAFFRON} d="M28 82h6v35h21v7h-4v24h-5v-24H34v24h-6z" />
      <path fill={ROSE} d="M92 82h-6v35H65v7h4v24h5v-24h12v24h6z" />
    </>
  ),
  // Building blocks
  code: (
    <>
      <path fill={BLUE} d="M34 126h20v22H34z" />
      <path fill={SAFFRON} d="M66 126h20v22H66z" />
      <path fill={ROSE} d="M34 104h52v22H73a13 13 0 0 0-26 0H34z" />
      <path fill={SAFFRON} d="M44 104l16-20 16 20z" />
    </>
  ),
  // An easel
  image: (
    <>
      <path fill="none" stroke={INK} strokeWidth="4" d="M60 70v78M47 116l-11 33M73 116l11 33" />
      <path fill={WHITE} d="M34 78h52v42H34z" />
      <path fill={ROSE} d="M67 85a7 7 0 1 1 0 14 7 7 0 0 1 0-14z" />
      <path fill={BLUE} d="M34 120v-9l15-16 14 15 8-7 15 14v3z" />
    </>
  ),
  // A film camera
  video: (
    <>
      <path fill="none" stroke={INK} strokeWidth="4" d="M57 120l-17 29M57 120v29M57 120l17 29" />
      <path fill={SAFFRON} d="M46 74a12 12 0 1 1 0 24 12 12 0 0 1 0-24zM70 74a12 12 0 1 1 0 24 12 12 0 0 1 0-24z" />
      <path fill={BLUE} d="M33 97h48v26H33zM83 107l13-8v22l-13-8z" />
    </>
  ),
  // Stairs up to a flag
  agent: (
    <>
      <path fill={SAFFRON} d="M28 149v-12h14v-12h14v-12h14v-12h20v48z" />
      <path fill="none" stroke={INK} strokeWidth="3.500" d="M82 101V66" />
      <path fill={ROSE} d="M82 66v18l-22-9z" />
    </>
  ),
}

type Props = { mode: Mode; open?: boolean; ref?: Ref<HTMLSpanElement> }
/** A doorway with its room. Two leaves stand in front of it until `open`. */
export function Room({ mode, open, ref }: Props) {
  return (
    <span ref={ref} className={`room ${open ? 'open' : ''}`} data-mode={mode} aria-hidden="true">
      <span className="room-wall" />
      <svg viewBox="0 0 120 168" preserveAspectRatio="xMidYMax slice">
        <path className="room-window" d="M48 58V37a12 12 0 0 1 24 0v21z" />
        <circle className="room-moon" cx="60" cy="41" r="4" />
        <path className="room-side" d="M0 0h24v116L0 168z" />
        <path className="room-side" d="M120 0H96v116l24 52z" />
        <path className="room-floor" d="M24 116h72l24 52H0z" />
        <path className="room-beam" d="M46 120h28l10 48H36z" />
        <g className="room-shade">{THINGS[mode]}</g>
        {THINGS[mode]}
      </svg>
      <i className="leaf" />
      <i className="leaf" />
    </span>
  )
}
