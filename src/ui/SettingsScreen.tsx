import { useState } from 'react'
import { configuredServer, envLocked, needsLogin, resetDemo, setDemoLoggedOut, setServerUrl } from '../app'
import { getSession, loginWithPasskey, logout, pairDevice, registerPasskey, setSession } from '../data/http'
import { BackendError } from '../data/types'
import { practice, usePractice } from '../session/practice'
import { setSettings, useSettings } from '../settings'
import { dateTime } from './format'
import { useRepo, useSyncState } from './hooks'
import { getApp, setUI, toast, useUI } from './store'

export function statusLabel(demo: boolean, health: string, loggedOut: boolean): string {
  if (demo) return 'Demo-Modus'
  if (loggedOut || health === 'auth') return 'nicht angemeldet'
  if (health === 'offline') return 'offline'
  if (health === 'error') return 'Verbindungsproblem'
  return 'verbunden'
}

function Connection() {
  const app = getApp()
  const repo = useRepo()
  const sync = useSyncState()
  const ui = useUI()
  const [url, setUrl] = useState(configuredServer() ?? '')
  const [code, setCode] = useState('')
  const [name, setName] = useState('Laptop')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const locked = envLocked()
  const loggedOutNow = !app.demo && !getSession()

  const afterLogin = async () => {
    setUI({ loggedOut: await needsLogin(app) })
    void app.engine.sync()
  }
  const run = async (what: () => Promise<void>, fail: string) => {
    setBusy(true); setMsg(null)
    try { await what() } catch (e) {
      setMsg(e instanceof BackendError && e.status === 0 ? 'Keine Verbindung zu TESS (Adresse, Tailscale, CORS-Herkunft prüfen).' : fail)
    } finally { setBusy(false) }
  }
  const hasDevice = () => app.repo.kvGet('device')

  return (
    <section>
      <h2>Verbindung</h2>
      <p>Status: <b>{statusLabel(app.demo, sync.health, ui.loggedOut)}</b>
        {sync.lastSyncAt ? ` · zuletzt synchronisiert ${dateTime(sync.lastSyncAt)}` : ''}
        {sync.pending ? ` · ${sync.pending} Änderungen warten (Outbox)` : ''}
        {sync.lastError ? ` · ${sync.lastError}` : ''}</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn pri" onClick={() => void app.engine.sync()} disabled={sync.phase === 'syncing'}>{sync.phase === 'syncing' ? 'Synchronisiere …' : 'Jetzt synchronisieren'}</button>
      </div>
      {app.demo && <p className="muted">Ohne Adresse läuft der Demo-Modus mit einer selbst geschriebenen Übung und einem simulierten Server im Browser.</p>}
      <form className="sub" onSubmit={(e) => { e.preventDefault(); setServerUrl(url || null); location.reload() }}>
        <label className="fieldlab">TESS-Adresse (HTTPS, z. B. https://pi.tailnet-name.ts.net)
          <input type="url" value={url} disabled={locked} placeholder="https://…ts.net" onChange={(e) => setUrl(e.target.value)} />
        </label>
        {!locked && <button type="submit" className="btn">Adresse speichern (lädt neu)</button>}
        {locked && <span className="muted">Die Adresse ist beim Bauen festgelegt (VITE_TESS_URL).</span>}
      </form>
      {!app.demo && (
        <div className="sub">
          <h3>Anmelden</h3>
          <p className="muted">
            Gerät koppeln: auf dem Pi <code>./tessctl chor-pair</code> ausführen und den Code eingeben. Passkey einrichten: <code>./tessctl chor-passkey-code</code>.
            Die Herkunft dieser Seite muss in <code>TESS_CHOR_WEB_ORIGINS</code> stehen.
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <label className="fieldlab">Code <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} /></label>
            <label className="fieldlab">Gerätename <input value={name} onChange={(e) => setName(e.target.value)} /></label>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn" disabled={busy || !code.trim()} onClick={() => void run(async () => {
              const d = await pairDevice(app.serverUrl as string, code.trim(), name.trim() || 'Gerät')
              await app.repo.kvSet('device', d); setCode(''); toast('Gerät gekoppelt'); await afterLogin()
            }, 'Kopplung abgelehnt (Code falsch oder abgelaufen?).')}>Gerät koppeln</button>
            <button type="button" className="btn" disabled={busy || !code.trim()} onClick={() => void run(async () => {
              await registerPasskey(app.serverUrl as string, code.trim(), name.trim() || 'Passkey'); await loginWithPasskey(app.serverUrl as string); setCode(''); toast('Passkey eingerichtet'); await afterLogin()
            }, 'Passkey-Einrichtung nicht möglich.')}>Passkey einrichten</button>
            <button type="button" className="btn pri" disabled={busy} onClick={() => void run(async () => { await loginWithPasskey(app.serverUrl as string); await afterLogin() }, 'Anmeldung nicht möglich. Passkey für diese Seite eingerichtet?')}>Mit Passkey anmelden</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
              await logout(app.serverUrl as string); setSession(null)
              if (await hasDevice()) { await app.repo.kvSet('device', undefined) }
              setUI({ loggedOut: true }); toast('Abgemeldet. Die Offline-Kopie bleibt.')
            }, 'Abmelden fehlgeschlagen.')}>Abmelden</button>
          </div>
          {loggedOutNow && <span className="muted">Aktuell ist keine Sitzung offen (Passkey-Sitzungen laufen nach 12 Stunden ab).</span>}
        </div>
      )}
      {msg && <p className="warn-text" role="alert">{msg}</p>}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn danger" onClick={() => {
          if (!window.confirm('Lokale Kopie löschen? Ungesendete Änderungen (Outbox) gehen verloren.')) return
          void repo.clearAll().then(() => { toast('Lokale Kopie gelöscht.'); void app.engine.sync() })
        }}>Lokale Kopie löschen</button>
        {app.demo && <button type="button" className="btn danger" onClick={() => { resetDemo(); setDemoLoggedOut(false); void repo.clearAll().then(() => location.reload()) }}>Demo zurücksetzen</button>}
      </div>
      {repo.notices.length > 0 && (
        <div>
          <h3>Hinweise</h3>
          <ul>
            {repo.notices.map((n, i) => (
              <li key={i}>
                {n.kind === 'conflict'
                  ? `Konflikt bei „${n.name}“: ${n.winner === 'mine' ? 'deine Änderung wurde übernommen' : 'die Version vom Server wurde übernommen'}.`
                  : `„${n.name}“ wurde abgelehnt: ${n.reason}`}{' '}
                <button type="button" className="btn small" onClick={() => repo.dismissNotice(n)}>OK</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
function Audio() {
  const st = useSettings()
  const p = usePractice()
  const [msg, setMsg] = useState<string | null>(null)
  return (
    <section>
      <h2>Mikrofon und Latenz</h2>
      <p className="muted">
        Geschlossene Kopfhörer tragen. Das Mikrofon läuft ohne Echo-Unterdrückung, Rauschfilter und automatische Pegelregelung.
        Der Regler verschiebt die Auswertung, wenn Noten systematisch zu früh oder zu spät erkannt werden (positiv = Gesang kommt später an).
      </p>
      <label className="chk"><input type="checkbox" checked={st.useMic} onChange={(e) => setSettings({ useMic: e.target.checked })} /> Mikrofon beim Üben verwenden</label>
      <label className="fieldlab">Latenz-Korrektur: {st.offsetMs} ms
        <input type="range" min={-300} max={500} step={5} value={st.offsetMs} onChange={(e) => setSettings({ offsetMs: Number(e.target.value) })} />
      </label>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={p.calibrating || p.phase === 'running'} onClick={() => {
          setMsg('Es erklingen vier Klicks. Das Mikrofon muss sie hören (Lautsprecher oder Kopfhörer kurz lüften) …')
          void practice.measureLatency().then((d) => {
            if (d === null) { setMsg('Kein Klick erkannt – stelle den Regler von Hand ein.'); return }
            const extra = Math.round((d - practice.apiLatency) * 1000)
            setSettings({ offsetMs: Math.max(-300, Math.min(500, extra)) })
            setMsg(`Gemessen: ${Math.round(d * 1000)} ms Gesamtverzögerung, Korrektur auf ${extra} ms gesetzt.`)
          })
        }}>{p.calibrating ? 'Messe …' : 'Latenz messen'}</button>
        <label className="fieldlab">Klick-Lautstärke <input type="range" min={0} max={1} step={0.05} value={st.clickVolume} onChange={(e) => { setSettings({ clickVolume: Number(e.target.value) }); practice.setClickVolume(Number(e.target.value)) }} /></label>
      </div>
      {msg && <p role="status">{msg}</p>}
    </section>
  )
}

export default function SettingsScreen() {
  const st = useSettings()
  const themes = [['light', 'Hell'], ['dark', 'Dunkel'], ['auto', 'System']] as const
  return (
    <div className="page">
      <div className="pagehead"><h1>Einstellungen</h1></div>
      <div className="setgrid">
        <Connection />
        <Audio />
        <section>
          <h2>Darstellung</h2>
          <div className="fieldlab">
            <span className="label">Farbschema</span>
            <div className="seg" role="group" aria-label="Farbschema">
              {themes.map(([id, t]) => <button key={id} type="button" className={st.theme === id ? 'on' : ''} aria-pressed={st.theme === id} onClick={() => setSettings({ theme: id })}>{t}</button>)}
            </div>
          </div>
          <div className="sub">
            <h3>Tasten beim Üben</h3>
            <div className="keys"><b>Leertaste</b><span>Start und Stopp</span><b>← →</b><span>Abschnitt wechseln</span><b>1 bis 6</b><span>Stufe wählen</span></div>
          </div>
          <div className="sub">
            <h3>Schrift und Noten</h3>
            <p className="muted">Archivo und Martian Mono (SIL OFL), Notenzeichen Bravura (SIL OFL), alles lokal ausgeliefert. Lizenztexte unter <code>licenses/</code>.</p>
          </div>
        </section>
      </div>
    </div>
  )
}
