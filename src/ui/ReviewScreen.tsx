// Liedprüfung: Prüfbericht mit Notenausschnitt, Status, Stimme und Melodiestimme, Spielfolge des Liedes.
import { useMemo, useState } from 'react'
import type { SongData } from '../data/types'
import { computePlaySequence, describeFlow, linearSequence } from '../music/flow'
import { melodyVoiceId } from '../music/stages'
import { getSettings, rememberedMelody, rememberMelody } from '../settings'
import { downloadMusicXml } from './actions'
import NotationView from './NotationView'
import { useRepo } from './hooks'
import { getApp, setUI, toast, useUI } from './store'

type Kind = 'error' | 'warning' | 'uncertain'
interface Issue { kind: Kind; text: string; bar: number | null; barTo: number | null; voice: string | null }

const KIND_TEXT: Record<Kind, string> = { error: 'Fehler', warning: 'Warnung', uncertain: 'Unsichere Note' }

function toIssue(kind: Kind, x: unknown, song: SongData): Issue {
  let text = ''
  let bar: number | null = null
  let barTo: number | null = null
  let voice: string | null = null
  if (typeof x === 'string') text = x
  else if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>
    const msg = o.message ?? o.text ?? o.msg ?? o.reason ?? o.note ?? o.description
    text = typeof msg === 'string' ? msg : JSON.stringify(x)
    const b = Number(o.bar ?? o.bar_from ?? o.from_bar)
    if (Number.isFinite(b) && b >= 1) bar = Math.round(b)
    const bt = Number(o.bar_to ?? o.to_bar)
    if (Number.isFinite(bt) && bt >= 1) barTo = Math.round(bt)
    const v = o.voice ?? o.voice_id ?? o.stimme
    if (typeof v === 'string') voice = song.voices.find((s) => s.id === v || s.name.toLowerCase() === v.toLowerCase())?.id ?? null
  }
  if (bar === null) { const m = /\b(?:Takt|Takte|bar|m\.)\s*(\d+)/i.exec(text); if (m) bar = Number(m[1]) }
  if (bar !== null && bar > song.bars) bar = null
  if (!voice) voice = song.voices.find((v) => new RegExp(`\\b${v.name}\\b`, 'i').test(text))?.id ?? null
  return { kind, text, bar, barTo, voice }
}

function MarkIcon({ kind }: { kind: Kind }) { return <i className={`mk ${kind}`} aria-hidden="true" /> }

export default function ReviewScreen() {
  const repo = useRepo()
  const ui = useUI()
  const { engine } = getApp()
  const doc = ui.reviewSongId ? repo.get('song', ui.reviewSongId) : undefined
  const [sel, setSel] = useState<number | null>(null)
  const [fromK, setFromK] = useState(0)
  const song = doc?.data
  const flow = useMemo(() => (song ? computePlaySequence(song.structure, song.bars) : { sequence: [], warnings: [] }), [song])
  const issues = useMemo<Issue[]>(() => {
    if (!song) return []
    const c = song.check
    return [
      ...(c?.errors ?? []).map((x) => toIssue('error', x, song)),
      ...(c?.uncertain ?? []).map((x) => toIssue('uncertain', x, song)),
      ...(c?.warnings ?? []).map((x) => toIssue('warning', x, song)),
      ...flow.warnings.map((text): Issue => ({ kind: 'warning', text: `Ablauf: ${text}`, bar: null, barTo: null, voice: null })),
    ]
  }, [song, flow])
  const lin = useMemo(() => (song ? linearSequence(song.bars) : []), [song])

  if (!doc || !song) {
    return (
      <section className="page"><div className="pagehead"><h1>Prüfung</h1></div>
        <p className="muted">Kein Lied gewählt.</p>
        <p style={{ marginTop: 12 }}><button type="button" className="btn" onClick={() => setUI({ screen: 'songs' })}>Zu den Liedern</button></p>
      </section>
    )
  }
  const checked = song.review_state === 'geprueft'
  const counts = { error: 0, warning: 0, uncertain: 0 }
  for (const i of issues) counts[i.kind]++
  const my = song.my_voice && song.voices.some((v) => v.id === song.my_voice) ? song.my_voice : song.voices[song.voices.length - 1].id
  const mel = melodyVoiceId(song, rememberedMelody(doc.id))
  const cur = sel !== null ? issues[sel] : null
  const ownVoice = cur?.voice ?? my
  const showFrom = cur?.bar ? Math.max(0, Math.min(song.bars - 4, cur.bar - 2)) : fromK
  const bars = Math.min(4, song.bars)
  const mark = cur?.bar ? { fromK: cur.bar - 1, toK: (cur.barTo ?? cur.bar) - 1 } : undefined
  const caption = cur?.bar
    ? `Ausschnitt ${song.voices.find((v) => v.id === ownVoice)?.name ?? ''}, Takt ${cur.bar}${cur.barTo && cur.barTo !== cur.bar ? ` bis ${cur.barTo}` : ''}`
    : `Ausschnitt Takt ${showFrom + 1} bis ${showFrom + bars}`
  const shift = (d: number) => { setSel(null); setFromK(Math.max(0, Math.min(song.bars - bars, showFrom + d))) }

  const setState = (v: 'entwurf' | 'geprueft') => { repo.patch('song', doc.id, { review_state: v }); engine.schedule(300) }
  const remove = () => {
    if (!window.confirm(`„${song.title}“ wirklich löschen? Auf dem Pi bleibt es 30 Tage wiederherstellbar.`)) return
    repo.remove('song', doc.id)
    engine.schedule(300)
    toast('Lied gelöscht.')
    setUI({ screen: 'songs', reviewSongId: null })
  }

  return (
    <section className="page" aria-labelledby="h-review" style={{ paddingBottom: 0 }}>
      <div className="rv">
        <div>
          <div className="row between" style={{ alignItems: 'flex-end', gap: 24 }}>
            <h1 id="h-review">{song.title}</h1>
            <div className="fieldlab" style={{ alignItems: 'flex-end' }}>
              <span className="label">Status</span>
              <div className="seg big" role="group" aria-label="Status des Liedes">
                <button type="button" className={checked ? '' : 'on'} aria-pressed={!checked} onClick={() => setState('entwurf')}>Entwurf</button>
                <button type="button" className={checked ? 'on' : ''} aria-pressed={checked} onClick={() => setState('geprueft')}>geprüft</button>
              </div>
            </div>
          </div>
          <div className="sec" style={{ marginTop: 22 }}>
            <h2>Prüfbericht</h2>
            <span className="mono small grey">{counts.error} Fehler · {counts.warning} {counts.warning === 1 ? 'Warnung' : 'Warnungen'} · {counts.uncertain} unsichere {counts.uncertain === 1 ? 'Note' : 'Noten'}</span>
          </div>
          {issues.length === 0 ? <p className="muted" style={{ padding: '16px 0' }}>{song.check ? 'Keine Fehler, Warnungen oder unsicheren Noten gemeldet.' : 'Kein Prüfbericht vorhanden.'}</p> : (
            <ul className="issues hair" style={{ marginTop: 8 }}>
              {issues.map((it, i) => (
                <li key={i} className={sel === i ? 'on' : ''}>
                  <MarkIcon kind={it.kind} />
                  <b className="where">{it.bar ? `Takt ${it.bar}` : 'Lied'}{it.voice ? ` · ${song.voices.find((v) => v.id === it.voice)?.name}` : ''}</b>
                  <span><span className="sr">{KIND_TEXT[it.kind]}: </span>{it.text}</span>
                  {it.bar ? <button type="button" className="linkbtn small" onClick={() => setSel(i)}>im Notenbild zeigen</button> : <span />}
                </li>
              ))}
            </ul>
          )}
          <div className="excerpt pr-static">
            <div className="row between">
              <span className="label">{caption}</span>
              <span className="row" style={{ gap: 8 }}>
                <button type="button" className="btn small" onClick={() => shift(-2)} disabled={showFrom <= 0}>Takte davor</button>
                <button type="button" className="btn small" onClick={() => shift(2)} disabled={showFrom >= song.bars - bars}>Takte danach</button>
              </span>
            </div>
            <NotationView mode="static" lyricsAll={getSettings().lyricsAll} song={song} own={ownVoice} showOthers seq={lin} fromK={showFrom} bars={bars} mark={mark} label={caption} />
          </div>
          <p className="small grey" style={{ marginTop: 16 }}>
            Spielfolge: {describeFlow(flow.sequence) || '–'}{flow.sequence.length === song.bars && flow.sequence.every((b, i) => b === i + 1) ? ' (linear, keine Wiederholungen)' : ''}
          </p>
        </div>
        <aside>
          <p>Öffne das MusicXML in MuseScore und vergleiche es mit der Vorlage. Unsichere Noten sind dort rot. Erst danach als geprüft markieren.</p>
          <button type="button" className="btn pri block" onClick={() => void downloadMusicXml(doc.id, song.title)}>MusicXML herunterladen</button>
          <button type="button" className="btn block" onClick={() => setState(checked ? 'entwurf' : 'geprueft')}>{checked ? 'Wieder als Entwurf markieren' : 'Als geprüft markieren'}</button>
          <div className="hair col" style={{ paddingTop: 16 }}>
            <label className="fieldlab"><span className="label">Deine Stimme</span>
              <select style={{ width: '100%' }} value={my} onChange={(e) => { repo.patch('song', doc.id, { my_voice: e.target.value }); engine.schedule(300) }}>
                {song.voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </label>
            <label className="fieldlab"><span className="label">Melodiestimme (nur auf diesem Gerät)</span>
              <select style={{ width: '100%' }} value={mel ?? ''} onChange={(e) => { rememberMelody(doc.id, e.target.value); toast('Melodiestimme gemerkt.') }}>
                {!mel && <option value="">noch unbekannt</option>}
                {song.voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </label>
          </div>
          {song.notes_text && <div className="hair small grey" style={{ paddingTop: 16, lineHeight: 1.45 }}><b style={{ color: 'var(--ink)' }}>Notiz:</b> {song.notes_text}</div>}
          <button type="button" className="btn danger block" style={{ marginTop: 'auto' }} onClick={remove}>Lied löschen</button>
        </aside>
      </div>
    </section>
  )
}
