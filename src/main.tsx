// The entry point: only what the first paint needs. See Front.tsx.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Front } from './Front.tsx'
import { storedUserId } from './lib/session.ts'
import { watchForUpdates } from './lib/update.ts'
import './index.css'

const loadRest = () => import('./App.tsx')

watchForUpdates()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Front initialUser={storedUserId()} load={loadRest} />
  </StrictMode>,
)
