// Starts the interface.
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/hanken-grotesk/wght.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import '@fontsource-variable/literata/wght-italic.css'
import '@fontsource-variable/literata/wght.css'
import './styles/index.css'
import { App } from './App.tsx'

createRoot(document.getElementById('root')!).render(<App />)
