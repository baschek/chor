import type { PlanDoc, SongDoc } from '../data/types'
import { bestTempo } from '../scoring/progress'
import { voiceName } from './format'
import { openPractice, planBpm } from './actions'
import { useRepo } from './hooks'
import { getApp, setUI, useUI } from './store'

function planActive(p: PlanDoc, today: string): boolean {
  const d = p.data
  return d.active !== false && (!d.valid_until || d.valid_until >= today)
}
const dateDe = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.` : iso)

function SongRow({ doc, index, selected, best }: { doc: SongDoc; index: number; selected: boolean; best: number | null }) {
  const { repo, engine } = getApp()
  const song = doc.data
  const my = song.my_voice && song.voices.some((v) => v.id === song.my_voice) ? song.my_voice : ''
  const checked = song.review_state === 'geprueft'
  return (
    <li className={`songrow ${selected ? 'sel' : ''}`} aria-current={selected ? 'true' : undefined} onClick={(e) => { if (!(e.target as HTMLElement).closest('button, select, label, a, input')) setUI({ songsSelId: doc.id }) }}>
      <span className="no">{String(index + 1).padStart(2, '0')}</span>
      <div>
        <h3>{song.title}</h3>
        <div className="sub">{song.bars} Takte · {song.time_signature ?? '4/4'} · {Math.round(song.tempo_bpm)} bpm</div>
      </div>
      <label className="fieldlab voice-c">
        <span className="label">Stimme</span>
        <select value={my} onChange={(e) => { repo.patch('song', doc.id, { my_voice: e.target.value }); engine.schedule(300) }} aria-label={`Deine Stimme in ${song.title}`}>
          {!my && <option value="">wählen …</option>}
          {song.voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </label>
      <div className="status-c">
        <span className="label">Status</span>
        <div className="val row" style={{ gap: 8 }}><i className="sq" style={checked ? undefined : { background: 'none', border: '2px solid currentColor' }} />{checked ? 'geprüft' : 'Entwurf'}</div>
      </div>
      <div className="best">
        <span className="label">Bestes Tempo</span>
        <div className="val">{best ? `${Math.round(best)} bpm` : '–'}</div>
      </div>
      <div className="acts">
        <button type="button" className="btn pri" onClick={() => openPractice(doc.id)}>Üben</button>
        <button type="button" className="btn" onClick={() => setUI({ screen: 'review', reviewSongId: doc.id })}>Prüfen</button>
      </div>
    </li>
  )
}

export default function SongsScreen() {
  const repo = useRepo()
  const ui = useUI()
  const songs = repo.list('song').sort((a, b) => a.data.title.localeCompare(b.data.title, 'de'))
  const sessions = repo.list('session')
  const today = new Date().toISOString().slice(0, 10)
  const plans = repo.list('plan').filter((p) => planActive(p, today))
  const openId = songs.some((x) => x.id === ui.songsSelId) ? ui.songsSelId : null // nichts vorgewählt: kein Marker, Prüfbericht des ersten Lieds
  return (
    <section className="page" aria-labelledby="h-songs">
      <div className="pagehead">
        <h1 id="h-songs">Lieder</h1>
        <div className="meta">{songs.length === 1 ? '1 Lied' : `${songs.length} Lieder`}, alle offline verfügbar</div>
      </div>
      {plans.map((p) => {
        const song = repo.get('song', p.data.song_id)
        if (!song) return null
        const voice = p.data.voice ?? song.data.my_voice ?? 'B'
        const foci = p.data.focus?.length ? p.data.focus : [null]
        return (
          <div key={p.id} className="planband">
            <div>
              <span className="label">Übeplan{p.data.valid_until ? ` bis ${dateDe(p.data.valid_until)}` : ''}</span>
              <h3>{song.data.title}</h3>
            </div>
            <p>
              {p.data.focus?.length ? `${p.data.focus.map((f) => `Takt ${f.from_bar} bis ${f.to_bar}${f.label ? ` (${f.label})` : ''}`).join(', ')}, ` : ''}
              {voiceName(song.data, voice)}{p.data.stage ? `, Stufe ${p.data.stage}` : ''}{p.data.target_bpm ? `, Ziel ${p.data.target_bpm} bpm` : ''}.{p.data.note ? ` ${p.data.note}` : ''}
            </p>
            <div className="col" style={{ gap: 8 }}>
              {foci.map((f, i) => (
                <button key={i} type="button" className="btn"
                  onClick={() => openPractice(p.data.song_id, { voice, stage: p.data.stage, bpm: planBpm(p.data, song.data), ...(f ? { fromBar: f.from_bar, toBar: f.to_bar } : {}) })}>
                  {f ? `Takt ${f.from_bar}–${f.to_bar} üben` : 'Plan üben'}
                </button>
              ))}
            </div>
          </div>
        )
      })}
      {songs.length === 0 ? (
        <p className="muted" style={{ padding: '24px 0' }}>Noch keine Lieder. Sie kommen vom Pi: Claude überträgt die Noten nach TESS, danach unter Einstellungen → Verbindung abgleichen.</p>
      ) : (
        <ul>
          {songs.map((s, i) => (
            <SongRow key={s.id} doc={s} index={i} selected={s.id === openId} best={bestTempo(sessions.filter((x) => x.data.song_id === s.id).map((x) => x.data))} />
          ))}
        </ul>
      )}
      {songs.length > 0 && (
        <div className="footnote">
          {(() => {
            const d = songs.find((s) => s.id === (openId ?? songs[0].id))?.data
            if (!d) return null
            const c = d.check
            const n = (c?.errors?.length ?? 0) + (c?.warnings?.length ?? 0) + (c?.uncertain?.length ?? 0)
            return <span>Prüfbericht {d.title}: {n ? `${c?.errors?.length ?? 0} Fehler, ${c?.warnings?.length ?? 0} Warnungen, ${c?.uncertain?.length ?? 0} unsichere Noten.` : 'keine Auffälligkeiten.'}</span>
          })()}
        </div>
      )}
    </section>
  )
}
