// The start page of Lantern in small, for the choice in Settings.
import './preview.css'

export const Preview = () => (
  <svg className="preview lantern-preview" viewBox="0 0 240 150">
    <defs>
      <radialGradient id="lantern-glow">
        <stop className="glow" />
        <stop offset="1" className="glow" stopOpacity="0" />
      </radialGradient>
      <clipPath id="lantern-arch">
        <path d="M150 172V84a32 32 0 0 1 64 0v88z" />
      </clipPath>
    </defs>
    <path className="wall" d="M0 0h240v150H0z" />
    <g className="light">
      <ellipse cx="186" cy="74" rx="92" ry="86" fill="url(#lantern-glow)" />
      <g clipPath="url(#lantern-arch)" transform="skewY(-11)" transform-origin="150 60">
        <path className="slats" d={Array.from({ length: 15 }, (_, i) => `M140 ${55 + i * 7.5}h90`).join('')} />
      </g>
    </g>
    <path className="side" d="M0 0h44v150H0z" />
    <path className="lines" d="M10 14h18M10 28h24M10 36h20M10 44h22" />
    <path className="title" d="M58 32h72" />
    <rect className="on" x="58" y="46" width="22" height="9" rx="4.5" />
    <path className="lines" d="M88 50.500h14M110 50.500h14M132 50.500h14" />
    <rect className="box" x="58" y="61" width="118" height="30" rx="8" />
    <path className="lines" d="M66 71h40" />
    <circle className="on" cx="166" cy="81" r="4.500" />
  </svg>
)
