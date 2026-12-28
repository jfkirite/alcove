// The start page of Tide in small, for the choice in Settings.
import './preview.css'

export const Preview = () => (
  <svg className="preview tide-preview" viewBox="0 0 240 150">
    <defs>
      <linearGradient id="tide-sky" x2="0" y2="1">
        <stop offset=".35" className="sky" />
        <stop offset=".8" className="dawn" />
      </linearGradient>
    </defs>
    <path fill="url(#tide-sky)" d="M0 0h240v150H0z" />
    <path className="stone" d="M172 130V70a22 22 0 0 1 44 0v60z" />
    <path className="way" d="M180 130V71a14 14 0 0 1 28 0v59z" />
    <circle className="moon" cx="197" cy="84" r="5.5" />
    <g className="tide">
      <path className="far" d={`M-60 108q15-5 30 0${'t30 0'.repeat(12)}V170H-60z`} />
      <path className="near" d={`M-40 113q10-4 20 0${'t20 0'.repeat(16)}V170H-40z`} />
    </g>
    <path className="glints" d="M66 126h26M118 136h34M188 121h18M184 128h26M180 136h34M74 144h20" />
    <path className="side" d="M0 0h44v150H0z" />
    <path className="lines" d="M10 14h18M10 28h24M10 36h20M10 44h22" />
    <path className="title" d="M58 26h76" />
    <rect className="on" x="58" y="38" width="22" height="9" rx="4.5" />
    <path className="lines" d="M88 42.500h14M110 42.500h14M132 42.500h14" />
    <rect className="box" x="58" y="52" width="104" height="27" rx="7" />
    <path className="lines" d="M66 61h40" />
    <circle className="on" cx="153" cy="70" r="4.500" />
  </svg>
)
