import { useEffect } from 'react'
import { useSettings } from '../settings'
import { syncNow } from './actions'
import { useSyncState } from './hooks'
import PracticeScreen from './PracticeScreen'
import ProgressScreen from './ProgressScreen'
import SettingsScreen, { statusLabel } from './SettingsScreen'
import SongsScreen from './SongsScreen'
import { getApp, setUI, useUI, type Screen } from './store'

const TABS: { id: Screen; label: string }[] = [
  { id: 'songs', label: 'Lieder' },
  { id: 'practice', label: 'Üben' },
  { id: 'progress', label: 'Verlauf' },
  { id: 'settings', label: 'Einstellungen' },
]

export default function App() {
  const ui = useUI()
  const st = useSettings()
  const sync = useSyncState()
  const app = getApp()

  useEffect(() => { document.documentElement.dataset.theme = st.theme }, [st.theme])
  useEffect(() => {
    const on = () => syncNow()
    window.addEventListener('online', on)
    return () => window.removeEventListener('online', on)
  }, [])

  const label = statusLabel(app.demo, sync.health, ui.loggedOut)
  const kind = app.demo ? 'demo' : label === 'verbunden' ? 'ok' : label === 'offline' ? 'offline' : 'bad'
  return (
    <div className="app">
      <a className="skip" href="#main">Zum Inhalt</a>
      <header>
        <h1>Chor</h1>
        <nav aria-label="Bereiche">
          {TABS.map((t) => (
            <button key={t.id} type="button" className={ui.screen === t.id ? 'tab sel' : 'tab'} aria-current={ui.screen === t.id ? 'page' : undefined} onClick={() => setUI({ screen: t.id })}>{t.label}</button>
          ))}
        </nav>
        <button type="button" className={`chip ${kind}`} onClick={() => (ui.loggedOut ? setUI({ screen: 'settings' }) : syncNow())} title="Jetzt synchronisieren" aria-label={`Verbindung: ${label}${sync.pending ? `, ${sync.pending} Änderungen warten` : ''}. Klicken zum Synchronisieren.`}>
          {sync.phase === 'syncing' ? '⟳ ' : '● '}{label}{sync.pending ? ` · ${sync.pending}` : ''}
        </button>
      </header>
      <main id="main">
        {ui.screen === 'songs' && <SongsScreen />}
        {ui.screen === 'practice' && <PracticeScreen />}
        {ui.screen === 'progress' && <ProgressScreen />}
        {ui.screen === 'settings' && <SettingsScreen />}
      </main>
      {ui.toast && <div className="toast" role="status">{ui.toast}</div>}
    </div>
  )
}
