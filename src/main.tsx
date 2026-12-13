import './styles.css'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { bootstrap, needsLogin } from './app'
import { loadLocalPrefs, pruneAudio } from './data/local'
import type { SongData } from './data/types'
import { getSettings } from './settings'
import { practice } from './session/practice'
import App from './ui/App'
import { saveSession } from './ui/actions'
import { setApp, setUI } from './ui/store'

async function main() {
  document.documentElement.dataset.theme = getSettings().theme
  await loadLocalPrefs()
  const app = await bootstrap()
  setApp(app)
  practice.onSession = (data) => saveSession(data)
  practice.sessionSource = () => app.repo.list('session').filter((d) => !d.deleted).map((d) => d.data)
  practice.audioFetch = (id) => app.engine.backend.audio(id)
  const loggedOut = await needsLogin(app)
  setUI({ loggedOut })
  createRoot(document.getElementById('root')!).render(<App />)
  void app.engine.sync().then(() => { // Aufnahmen aufräumen, die kein Lied mehr braucht
    const keep = new Set(app.repo.all().filter((d) => d.entity === 'song' && !d.deleted).map((d) => (d.data as SongData).audio?.sha256).filter((x): x is string => !!x))
    if (keep.size || app.repo.all().some((d) => d.entity === 'song')) void pruneAudio(keep)
  }).catch(() => undefined) // Sync beim Start (ohne Anmeldung meldet der Motor „nicht angemeldet“, die lokale Kopie bleibt nutzbar)
  try { registerSW({ immediate: true }) } catch { /* ohne Service Worker */ }
}
void main()
