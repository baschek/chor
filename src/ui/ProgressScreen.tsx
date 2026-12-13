import { useState } from 'react'
import type { SessionDoc } from '../data/types'
import { bestTempo, hitRatioBySection, practicePerWeek } from '../scoring/progress'
import { hitRatio } from '../scoring/analyze'
import { dateTime, minutes, percent, shortDate, voiceName } from './format'
import { useRepo } from './hooks'
import { getApp, toast } from './store'

export default function ProgressScreen() {
  const repo = useRepo()
  const { engine } = getApp()
  const songs = repo.list('song')
  const sessions = repo.list('session')
  const [songId, setSongId] = useState<string>('')
  const sel = songId && songs.some((s) => s.id === songId) ? songId : songs[0]?.id ?? ''
  const song = songs.find((s) => s.id === sel)
  const mine = sessions.filter((s) => s.data.song_id === sel).sort((a, b) => b.data.started_at.localeCompare(a.data.started_at))
  const weeks = practicePerWeek(sessions.map((s) => s.data), new Date(), 8)
  const maxSec = Math.max(60, ...weeks.map((w) => w.seconds))
  const sections = song ? hitRatioBySection(song.data, mine.map((s) => s.data)) : []
  const best = bestTempo(mine.map((s) => s.data))

  const remove = (s: SessionDoc) => {
    if (!window.confirm('Diese Sitzung löschen? Auf dem Pi bleibt sie 30 Tage wiederherstellbar.')) return
    repo.remove('session', s.id)
    engine.schedule(300)
    toast('Sitzung gelöscht.')
  }

  return (
    <div className="page">
      <div className="pagehead"><h1>Verlauf</h1></div>
      {sessions.length === 0 ? <p className="muted">Noch keine Sitzungen. Sie entstehen, wenn du mit Mikrofon übst.</p> : (
        <>
          <div className="block">
            <h3>Übezeit pro Woche</h3>
            <ul className="bars" aria-label="Übezeit pro Woche">
              {weeks.map((w) => (
                <li key={w.week}>
                  <span className="wk">ab {shortDate(w.week)}</span>
                  <span className="track"><span className="fill" style={{ width: `${(w.seconds / maxSec) * 100}%` }} /></span>
                  <span className="val">{w.seconds ? minutes(w.seconds) : '–'}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="block">
            <div className="row" style={{ gap: 16, flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <h3>Lied</h3>
              <select value={sel} onChange={(e) => setSongId(e.target.value)} aria-label="Lied für den Verlauf">
                {songs.map((s) => <option key={s.id} value={s.id}>{s.data.title}</option>)}
              </select>
            </div>
            <p>{mine.length} Sitzungen · bestes Tempo {best ? `${best} bpm` : '–'} · letzte Trefferquote {percent(mine[0] ? hitRatio(mine[0].data) : null)}</p>
            <h4>Trefferquote je Abschnitt</h4>
            <ul className="bars" aria-label="Trefferquote je Abschnitt">
              {sections.map((s) => (
                <li key={s.mark + s.fromBar}>
                  <span className="wk">{s.mark} (Takt {s.fromBar}–{s.toBar})</span>
                  <span className="track"><span className="fill ok" style={{ width: `${(s.ratio ?? 0) * 100}%` }} /></span>
                  <span className="val">{percent(s.ratio)}{s.latest !== null && s.sessions > 1 ? ` (zuletzt ${percent(s.latest)})` : ''}</span>
                </li>
              ))}
            </ul>
            <h4>Sitzungen</h4>
            <div className="tablewrap">
              <table>
                <thead><tr><th>Datum</th><th>Stimme</th><th>Takte</th><th>Tempo</th><th>Stufe</th><th>Dauer</th><th>Treffer</th><th>knapp</th><th>Toleranz</th><th>Drift</th><th /></tr></thead>
                <tbody>
                  {mine.map((s) => (
                    <tr key={s.id}>
                      <td>{dateTime(s.data.started_at)}</td>
                      <td>{song ? voiceName(song.data, s.data.voice) : s.data.voice}</td>
                      <td>{s.data.from_bar ? `${s.data.from_bar}–${s.data.to_bar}` : 'alle'}</td>
                      <td>{s.data.tempo_bpm} bpm</td>
                      <td>{s.data.stage ?? '–'}</td>
                      <td>{minutes(s.data.duration_s)}</td>
                      <td>{percent(hitRatio(s.data))}</td>
                      <td>{s.data.near ?? 0}</td>
                      <td>±{s.data.tolerance_cents ?? 50}</td>
                      <td>{s.data.drift?.length ?? 0}</td>
                      <td><button type="button" className="btn small" onClick={() => remove(s)}>Löschen</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
