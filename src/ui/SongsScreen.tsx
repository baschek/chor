import { useState } from 'react'
import type { PlanDoc, SongData, SongDoc } from '../data/types'
import { voiceName } from './format'
import { downloadMusicXml, openPractice, planBpm } from './actions'
import { useRepo } from './hooks'
import { getApp, toast } from './store'

function planActive(p: PlanDoc, today: string): boolean {
  const d = p.data
  return d.active !== false && (!d.valid_until || d.valid_until >= today)
}

function CheckReport({ song }: { song: SongData }) {
  const c = song.check
  const list = (title: string, items: unknown[] | undefined) =>
    items && items.length ? (
      <div>
        <h4>{title} ({items.length})</h4>
        <ul>{items.map((x, i) => <li key={i}>{typeof x === 'string' ? x : JSON.stringify(x)}</li>)}</ul>
      </div>
    ) : null
  if (!c) return <p className="muted">Kein Prüfbericht vorhanden.</p>
  const empty = !c.errors?.length && !c.warnings?.length && !c.uncertain?.length
  return (
    <div className="report">
      {empty && <p>Keine Fehler, Warnungen oder unsicheren Noten gemeldet.</p>}
      {list('Fehler', c.errors)}
      {list('Warnungen', c.warnings)}
      {list('Unsichere Noten', c.uncertain)}
    </div>
  )
}

function SongCard({ doc }: { doc: SongDoc }) {
  const { repo, engine } = getApp()
  const [open, setOpen] = useState(false)
  const song = doc.data
  const my = song.my_voice && song.voices.some((v) => v.id === song.my_voice) ? song.my_voice : ''
  const checked = song.review_state === 'geprueft'
  const nIssues = (song.check?.errors?.length ?? 0) + (song.check?.warnings?.length ?? 0) + (song.check?.uncertain?.length ?? 0)

  const remove = () => {
    if (!window.confirm(`„${song.title}“ wirklich löschen? Auf dem Pi bleibt es 30 Tage wiederherstellbar.`)) return
    repo.remove('song', doc.id)
    engine.schedule(300)
    toast('Lied gelöscht.')
  }
  return (
    <li className="card song">
      <div className="row between">
        <div>
          <h3>{song.title}</h3>
          <div className="muted">
            {[song.composer, song.arranger && `Arr. ${song.arranger}`].filter(Boolean).join(' · ')}
            {(song.composer || song.arranger) && ' · '}
            {song.bars} Takte · {song.time_signature ?? '4/4'} · Viertel = {song.tempo_bpm} · {song.voices.map((v) => v.name).join(', ')}
          </div>
        </div>
        <span className={`badge ${checked ? 'ok' : 'draft'}`} title={checked ? 'Du hast das Lied kontrolliert.' : 'Noch nicht kontrolliert – bitte in MuseScore prüfen.'}>
          {checked ? 'geprüft' : 'Entwurf'}
        </span>
      </div>
      <div className="row wrap gap">
        <label>
          Deine Stimme{' '}
          <select value={my} onChange={(e) => { repo.patch('song', doc.id, { my_voice: e.target.value }); engine.schedule(300) }}>
            {!my && <option value="">– wählen –</option>}
            {song.voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
        <button type="button" className="btn pri" onClick={() => openPractice(doc.id)}>Üben</button>
        <button type="button" className="btn" onClick={() => setOpen(!open)} aria-expanded={open}>
          Prüfbericht{nIssues ? ` (${nIssues})` : ''}
        </button>
        <button type="button" className="btn" onClick={() => void downloadMusicXml(doc.id, song.title)}>MusicXML herunterladen</button>
        <button
          type="button" className="btn"
          onClick={() => { repo.patch('song', doc.id, { review_state: checked ? 'entwurf' : 'geprueft' }); engine.schedule(300) }}
        >
          {checked ? 'Wieder als Entwurf markieren' : 'Als geprüft markieren'}
        </button>
        <button type="button" className="btn danger" onClick={remove}>Löschen</button>
      </div>
      {open && (
        <div className="panel">
          <p className="muted">
            Zum Kontrollieren das MusicXML in MuseScore öffnen und mit der Vorlage vergleichen; unsichere Noten sind dort rot.
            {!checked && ' Erst nach der Kontrolle als geprüft markieren.'}
          </p>
          <CheckReport song={song} />
          {song.notes_text && <p><b>Notizen:</b> {song.notes_text}</p>}
        </div>
      )}
    </li>
  )
}

export default function SongsScreen() {
  const repo = useRepo()
  const songs = repo.list('song').sort((a, b) => a.data.title.localeCompare(b.data.title, 'de'))
  const today = new Date().toISOString().slice(0, 10)
  const plans = repo.list('plan').filter((p) => planActive(p, today))
  return (
    <section aria-labelledby="h-songs">
      <h2 id="h-songs">Lieder</h2>
      {plans.length > 0 && (
        <div className="plans">
          <h3>Übepläne</h3>
          <ul className="list">
            {plans.map((p) => {
              const song = repo.get('song', p.data.song_id)
              if (!song) return null
              const voice = p.data.voice ?? song.data.my_voice ?? 'B'
              return (
                <li key={p.id} className="card plan">
                  <div className="row between wrap gap">
                    <div>
                      <b>{song.data.title}</b> <span className="muted">({voiceName(song.data, voice)}{p.data.stage ? `, Stufe ${p.data.stage}` : ''}{p.data.target_bpm ? `, Ziel ${p.data.target_bpm} bpm` : ''}{p.data.valid_until ? `, bis ${p.data.valid_until}` : ''})</span>
                      {p.data.focus?.length ? <div>Schwerpunkt: {p.data.focus.map((f) => `Takt ${f.from_bar}–${f.to_bar}${f.label ? ` (${f.label})` : ''}`).join(', ')}</div> : null}
                      {p.data.note && <div className="muted">{p.data.note}</div>}
                    </div>
                    <div className="row gap wrap">
                      {(p.data.focus?.length ? p.data.focus : [null]).map((f, i) => (
                        <button
                          key={i} type="button" className="btn pri"
                          onClick={() => openPractice(p.data.song_id, { voice, stage: p.data.stage, bpm: planBpm(p.data, song.data), ...(f ? { fromBar: f.from_bar, toBar: f.to_bar } : {}) })}
                        >
                          {f ? `Üben: Takt ${f.from_bar}–${f.to_bar}` : 'Üben'}
                        </button>
                      ))}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {songs.length === 0 ? (
        <p className="muted">Noch keine Lieder. Sie kommen vom Pi: Claude überträgt die Noten nach TESS, danach hier synchronisieren (Einstellungen → Verbindung).</p>
      ) : (
        <ul className="list">{songs.map((s) => <SongCard key={s.id} doc={s} />)}</ul>
      )}
    </section>
  )
}
