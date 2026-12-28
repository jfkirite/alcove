// Starts the interface.
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/hanken-grotesk/wght.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import '@fontsource-variable/literata/wght-italic.css'
import '@fontsource-variable/literata/wght.css'
import './styles/index.css'
import { DEFAULT_LOOK, isLook } from '../../server/looks.ts'
import { App } from './App.tsx'
import { wear } from './looks/index.ts'

// The server marks the page with the chosen look. Nothing is drawn before that look is here.
const { look } = document.documentElement.dataset
await wear(isLook(look) ? look : DEFAULT_LOOK).catch(() => {}) // the app tries again and says what is wrong
createRoot(document.getElementById('root')!).render(<App />)
