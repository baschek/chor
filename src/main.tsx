import './styles.css'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { bootstrap, needsLogin } from './app'
import { loadLocalPrefs } from './data/local'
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
  const loggedOut = await needsLogin(app)
  setUI({ loggedOut })
  createRoot(document.getElementById('root')!).render(<App />)
  void app.engine.sync() // Sync beim Start (ohne Anmeldung meldet der Motor „nicht angemeldet“, die lokale Kopie bleibt nutzbar)
  try { registerSW({ immediate: true }) } catch { /* ohne Service Worker */ }
}
void main()
