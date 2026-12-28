// The start page of Rooms in small, for the choice in Settings.
import './preview.css'

const PAINT = ['#2657d8', '#0b7d5e', '#f2a51f', '#d23560', '#7445cb']

export const Preview = () => (
  <svg className="preview rooms-preview" viewBox="0 0 240 150">
    <path className="wall" d="M0 0h240v150H0z" />
    <path className="sun" d="M158 92l12-62a22 22 0 0 1 44-4l-12 66z" />
    <path className="floor" d="M0 91h240v59H0z" />
    <path className="sun floor-sun" d="M158 91h44l24 59h-44z" />
    {PAINT.map((paint, i) => {
      const x = 58 + i * 30
      return (
        <g key={paint} fill={paint}>
          <path className="frame" d={`M${x - 1.5} 74V52a13.500 13.500 0 0 1 27 0v22z`} />
          <path className="room" d={`M${x} 74V52a12 12 0 0 1 24 0v22z`} />
          <path d={`M${x} 74V65h24v9z`} />
          <g className="leaves" style={{ animationDelay: `${i * 1.1}s` }}>
            <path className="leaf" d={`M${x} 74V52a12 12 0 0 1 12-12v34z`} />
            <path className="leaf" d={`M${x + 24} 74V52a12 12 0 0 0-12-12v34z`} />
          </g>
        </g>
      )
    })}
    <path className="side" d="M0 0h44v150H0z" />
    <path className="lines" d="M10 14h18M10 28h24M10 36h20M10 44h22" />
    <path className="title" d="M58 22h72" />
    <path className="box" d="M56 74h148v32H56z" />
    <path fill={PAINT[0]} d="M56 74h148v2.500H56zM56 101h148v5H56z" />
    <path className="tiles" d="M58 103.500h146" />
    <path className="lines" d="M66 85h40" />
    <path fill={PAINT[0]} d="M190 97v-6a5 5 0 0 1 10 0v6z" />
  </svg>
)
