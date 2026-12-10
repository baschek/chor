import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FeedbackMode, SongData, Stage } from '../data/types'
import { melodyVoiceId, STAGE_TEXT } from '../music/stages'
import { sectionRanges } from '../music/timeline'
import { practice, usePractice } from '../session/practice'
import { rememberedMelody, rememberMelody, setSettings, useSettings } from '../settings'
import { openPractice } from './actions'
import { useRepo } from './hooks'
import PianoRoll from './PianoRoll'
import ResultPanel from './ResultPanel'
import { useUI } from './store'

const STAGES: Stage[] = [1, 2, 3, 4, 5, 6]
const FEEDBACK: Record<FeedbackMode, string> = {
  live: 'Live (Linie und Ampel)',
  traffic_light: 'Nur Ampel nach jeder Note',
  summary_only: 'Nur Auswertung am Ende',
}

/** Eingabefelder behalten ihre Tasten; Schieberegler behalten nur die Pfeiltasten (Leertaste startet trotzdem). */
function isTyping(t: EventTarget | null, key: string): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true
  if (el.tagName !== 'INPUT') return false
  const type = (el as HTMLInputElement).type
  if (type === 'range') return key.startsWith('Arrow')
  return !['button', 'checkbox', 'radio'].includes(type)
}

export default function PracticeScreen() {
  const repo = useRepo()
  const ui = useUI()
  const st = useSettings()
  const p = usePractice()
  const [askMelody, setAskMelody] = useState<Stage | null>(null)
  const [showHeadphones, setShowHeadphones] = useState(false)

  const songs = repo.list('song').sort((a, b) => a.data.title.localeCompare(b.data.title, 'de'))
  const doc = ui.practiceSongId ? repo.get('song', ui.practiceSongId) : undefined
  const song: SongData | null = doc ? doc.data : null
  const sections = useMemo(() => (song ? sectionRanges(song) : []), [song])
  const running = p.phase === 'running'

  // Lied automatisch laden, falls noch keins geöffnet ist
  useEffect(() => {
    if (!ui.practiceSongId && songs.length) openPractice(songs[0].id)
  })

  const begin = useCallback(async () => {
    if (st.useMic && !st.headphonesAck) { setShowHeadphones(true); return }
    await practice.start(st.feedback)
  }, [st.useMic, st.headphonesAck, st.feedback])
  const toggle = useCallback(() => { if (practice.snap.phase === 'running') practice.stop(); else void begin() }, [begin])

  const stepSection = useCallback((dir: 1 | -1) => {
    if (!sections.length) return
    const s = practice.snap
    const cur = sections.findIndex((x) => x.fromBar === s.fromBar && x.toBar === s.toBar)
    const idx = cur < 0 ? (dir === 1 ? 0 : sections.length - 1) : (cur + dir + sections.length) % sections.length
    practice.setRange(sections[idx].fromBar, sections[idx].toBar)
  }, [sections])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target, e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === ' ') { e.preventDefault(); toggle() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepSection(1) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepSection(-1) }
      else if (/^[1-6]$/.test(e.key)) chooseStage(Number(e.key) as Stage)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function chooseStage(stage: Stage) {
    if (!song || !ui.practiceSongId) return
    if (stage >= 5 && !melodyVoiceId(song, rememberedMelody(ui.practiceSongId))) { setAskMelody(stage); return }
    practice.applyStage(stage)
  }

  if (!song || !doc) return <section><h2>Üben</h2><p className="muted">Wähle zuerst ein Lied unter „Lieder“.</p></section>
  const bars = song.bars
  const pct = Math.round((p.bpm / song.tempo_bpm) * 100)
  const voiceOptions = song.voices
  const mm = melodyVoiceId(song, rememberedMelody(doc.id))

  return (
    <section aria-labelledby="h-practice" className="practice">
      <h2 id="h-practice">Üben</h2>

      <div className="card controls">
        <div className="row wrap gap">
          <label>Lied{' '}
            <select value={doc.id} disabled={running} onChange={(e) => openPractice(e.target.value)}>
              {songs.map((s) => <option key={s.id} value={s.id}>{s.data.title}</option>)}
            </select>
          </label>
          <label>Deine Stimme{' '}
            <select value={p.voice} disabled={running} onChange={(e) => practice.setVoice(e.target.value)}>
              {voiceOptions.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </label>
          <label>Rückmeldung{' '}
            <select value={st.feedback} disabled={running} onChange={(e) => setSettings({ feedback: e.target.value as FeedbackMode })}>
              {(Object.keys(FEEDBACK) as FeedbackMode[]).map((k) => <option key={k} value={k}>{FEEDBACK[k]}</option>)}
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={st.useMic} disabled={running} onChange={(e) => setSettings({ useMic: e.target.checked })} /> Mikrofon</label>
          <label className="check"><input type="checkbox" checked={st.showOthers} onChange={(e) => setSettings({ showOthers: e.target.checked })} /> andere Stimmen zeigen</label>
        </div>

        <fieldset className="range">
          <legend>Abschnitt</legend>
          <div className="row wrap gap">
            <button type="button" className={`btn ${p.fromBar === 1 && p.toBar === bars ? 'sel' : ''}`} disabled={running} onClick={() => practice.setRange(1, bars)}>Ganzes Lied</button>
            {sections.map((s) => (
              <button key={s.mark + s.fromBar} type="button" className={`btn ${p.fromBar === s.fromBar && p.toBar === s.toBar ? 'sel' : ''}`} disabled={running} onClick={() => practice.setRange(s.fromBar, s.toBar)} title={`Takt ${s.fromBar}–${s.toBar}`}>
                {s.mark}
              </button>
            ))}
            <label>Takt von{' '}
              <input type="number" min={1} max={bars} value={p.fromBar} disabled={running} onChange={(e) => practice.setRange(Number(e.target.value), Math.max(Number(e.target.value), p.toBar))} />
            </label>
            <label>bis{' '}
              <input type="number" min={1} max={bars} value={p.toBar} disabled={running} onChange={(e) => practice.setRange(p.fromBar, Number(e.target.value))} />
            </label>
            <label className="check"><input type="checkbox" checked={p.loop} onChange={(e) => practice.setOptions({ loop: e.target.checked })} /> Schleife</label>
          </div>
          <div className="muted small">Pfeiltasten ← → wechseln den Abschnitt. Wiederholungszeichen der Noten werden in v1 ignoriert, das Lied läuft linear.</div>
        </fieldset>

        <fieldset className="stages">
          <legend>Stufe</legend>
          <div className="stagegrid">
            {STAGES.map((n) => (
              <button key={n} type="button" className={`stagebtn ${p.stage === n ? 'sel' : ''}`} onClick={() => chooseStage(n)} aria-pressed={p.stage === n} title={STAGE_TEXT[n].text}>
                <span className="num">{n}</span>
                <span className="lbl">{STAGE_TEXT[n].title}</span>
              </button>
            ))}
          </div>
          <div className="muted small">
            {p.stage ? STAGE_TEXT[p.stage].text : 'Mixer von Hand eingestellt.'}
            {mm ? ` Melodie: ${song.voices.find((v) => v.id === mm)?.name}.` : ' Melodiestimme noch unbekannt (wird bei Stufe 5/6 gefragt).'}
            {' '}Tasten 1–6 wählen die Stufe.
          </div>
        </fieldset>

        <div className="row wrap gap">
          <label>Tempo{' '}
            <input type="range" min={40} max={100} step={1} value={Math.max(40, Math.min(100, pct))} onChange={(e) => practice.setBpm((Number(e.target.value) / 100) * song.tempo_bpm)} aria-valuetext={`${pct} Prozent`} />
          </label>
          <span>{pct} %</span>
          <label><input type="number" min={20} max={300} value={p.bpm} onChange={(e) => practice.setBpm(Number(e.target.value))} className="bpm" aria-label="Tempo in Schlägen pro Minute" /> bpm</label>
          <span className="muted small">(Original: Viertel = {song.tempo_bpm})</span>
          <label>Metronom{' '}
            <select value={p.metronome} onChange={(e) => practice.setOptions({ metronome: e.target.value as 'off' | 'all' | 'backbeat' })}>
              <option value="off">aus</option>
              <option value="all">alle Viertel</option>
              <option value="backbeat">nur 2 und 4</option>
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={p.countIn} onChange={(e) => practice.setOptions({ countIn: e.target.checked })} /> 1 Takt einzählen</label>
        </div>
      </div>

      <div className="card mixer">
        <h3>Mixer</h3>
        <ul className="mix">
          {song.voices.map((v) => {
            const m = p.mix[v.id]
            if (!m) return null
            const own = v.id === p.voice
            return (
              <li key={v.id} className={own ? 'own' : ''}>
                <span className="vname">{v.name}{own ? ' (du)' : ''}{v.id === mm ? ' ♪' : ''}</span>
                <input type="range" min={0} max={1} step={0.01} value={m.vol} onChange={(e) => practice.setMix(v.id, { vol: Number(e.target.value) })} aria-label={`Lautstärke ${v.name}`} />
                <button type="button" className={`mini ${m.mute ? 'on' : ''}`} aria-pressed={m.mute} onClick={() => practice.setMix(v.id, { mute: !m.mute })} title="Stumm">M</button>
                <button type="button" className={`mini ${m.solo ? 'on' : ''}`} aria-pressed={m.solo} onClick={() => practice.setMix(v.id, { solo: !m.solo })} title="Solo">S</button>
                <input type="range" min={-1} max={1} step={0.1} value={m.pan} onChange={(e) => practice.setMix(v.id, { pan: Number(e.target.value) })} aria-label={`Panorama ${v.name}`} className="pan" title="Panorama (links – rechts)" />
              </li>
            )
          })}
        </ul>
      </div>

      <div className="card stage">
        <div className="row between wrap gap">
          <button type="button" className={`btn big ${running ? 'danger' : 'pri'}`} onClick={toggle} disabled={p.calibrating}>
            {running ? 'Stopp (Leertaste)' : 'Start (Leertaste)'}
          </button>
          <div role="status" aria-live="polite" className="status">
            {running && p.driftVoice && <span className="drift">Du singst gerade {p.driftVoice}!</span>}
            {running && !p.driftVoice && p.micState === 'on' && st.feedback === 'live' && <span className="muted">{p.scored} Noten bewertet, {p.hits} richtig</span>}
            {running && p.micState === 'on' && st.feedback !== 'live' && <span className="muted">Aufnahme läuft …</span>}
            {p.micError && <span className="warn-text">{p.micError}</span>}
          </div>
          <div className="legend small" aria-label="Legende">
            <span><span className="dot ok" /> richtig (±50 Cent)</span>
            <span><span className="dot warn" /> andere Oktave</span>
            <span><span className="dot bad" /> falscher Ton</span>
            <span><span className="dot miss" /> nicht gesungen</span>
          </div>
        </div>
        <PianoRoll
          song={song} voice={p.voice} fromBar={p.fromBar} toBar={p.toBar} showOthers={st.showOthers} running={running} feedback={st.feedback}
          result={p.phase === 'result' && p.result ? { notes: p.result.analysis.notes, segments: p.result.segments } : null}
        />
      </div>

      {p.phase === 'result' && p.result && <ResultPanel song={song} result={p.result} />}

      {showHeadphones && (
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="hp-title">
          <div className="card">
            <h3 id="hp-title">Geschlossene Kopfhörer aufsetzen</h3>
            <p>
              Das Mikrofon soll nur deine Stimme hören, nicht die Begleitung. Setze deshalb <b>geschlossene Kopfhörer</b> auf (kein Lautsprecher, keine offenen
              Kopfhörer) und singe in normaler Lautstärke. Echo-Unterdrückung und Rauschfilter sind aus, damit die Tonhöhe sauber bleibt.
            </p>
            <div className="row gap">
              <button type="button" className="btn pri" autoFocus onClick={() => { setSettings({ headphonesAck: true }); setShowHeadphones(false); void practice.start(st.feedback) }}>Verstanden, los</button>
              <button type="button" className="btn" onClick={() => setShowHeadphones(false)}>Abbrechen</button>
            </div>
          </div>
        </div>
      )}
      {askMelody !== null && (
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="mel-title">
          <div className="card">
            <h3 id="mel-title">Welche Stimme trägt die Melodie?</h3>
            <p>Das Lied sagt es nicht. Die Wahl wird auf diesem Gerät gemerkt.</p>
            <div className="row gap wrap">
              {song.voices.map((v) => (
                <button key={v.id} type="button" className="btn" onClick={() => { rememberMelody(doc.id, v.id); practice.setMelody(v.id); practice.applyStage(askMelody); setAskMelody(null) }}>{v.name}</button>
              ))}
              <button type="button" className="btn" onClick={() => setAskMelody(null)}>Abbrechen</button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
