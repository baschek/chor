import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { estimateFromTaps, type RecSettings, type TapEstimate } from '../audio/recording'
import { localVersion, recordingMeta, subscribeLocal } from '../data/local'
import type { FeedbackMode, SongData, Stage } from '../data/types'
import { describeFlow } from '../music/flow'
import { melodyVoiceId, STAGE_TEXT } from '../music/stages'
import { sectionRanges } from '../music/timeline'
import { TOLERANCE_STEPS, type Tolerance } from '../scoring/tolerance'
import { practice, usePractice } from '../session/practice'
import { rememberedMelody, rememberMelody, setSettings, useSettings } from '../settings'
import { openPractice } from './actions'
import { useRepo } from './hooks'
import NotationView from './NotationView'
import ResultScreen from './ResultPanel'
import { useUI } from './store'

const STAGES: Stage[] = [1, 2, 3, 4, 5, 6]
const FEEDBACK: { id: FeedbackMode; label: string }[] = [
  { id: 'live', label: 'Live' },
  { id: 'traffic_light', label: 'Ampel' },
  { id: 'summary_only', label: 'Nur Auswertung' },
]

/** Eingabefelder behalten ihre Tasten; Schieberegler behalten nur die Pfeiltasten (Leertaste startet trotzdem). */
function isTyping(t: EventTarget | null, key: string): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true
  if (el.tagName !== 'INPUT') return false
  const type = (el as HTMLInputElement).type
  if (type === 'range') return key.startsWith('Arrow')
  return !['button', 'checkbox', 'radio', 'file'].includes(type)
}

/** Aktueller Takt und Durchgang, getaktet aus dem Player gelesen (kein React-Rendern je Frame). */
function useBarLabel(running: boolean, k0: number, seq: number[]): string {
  const [txt, setTxt] = useState('')
  useEffect(() => {
    const upd = () => {
      const pos = practice.position()
      setTxt(pos ? `Takt ${pos.bar}${pos.times > 1 ? ` · ${pos.time}. Mal` : ''}` : '')
    }
    upd()
    if (!running) return
    const id = window.setInterval(upd, 120)
    return () => window.clearInterval(id)
  }, [running, k0, seq])
  return txt
}

function Slider({ label, value, min, max, step, text, onChange, disabled }: { label: string; value: number; min: number; max: number; step: number; text: string; onChange: (v: number) => void; disabled?: boolean }) {
  return (
    <div className="slidergrp">
      <div className="top2"><span>{label}</span><b>{text}</b></div>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} aria-label={label} aria-valuetext={text} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  )
}

function TapDialog({ songBpm, onClose }: { songBpm: number; onClose: () => void }) {
  const [taps, setTaps] = useState<number[]>([])
  const [playing, setPlaying] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const tapsRef = useRef<number[]>([])
  useEffect(() => () => practice.stopPreview(), [])
  const est: TapEstimate | null = useMemo(() => estimateFromTaps(taps, songBpm), [taps, songBpm])
  async function play() {
    tapsRef.current = []; setTaps([])
    const ok = await practice.startPreview(0)
    if (!ok) { setErr('Die Aufnahme lässt sich nicht abspielen.'); return }
    setPlaying(true)
  }
  function tap() {
    const pos = practice.previewPos
    if (pos === null) return
    tapsRef.current = [...tapsRef.current, pos]
    setTaps(tapsRef.current)
  }
  function stop() { practice.stopPreview(); setPlaying(false) }
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="tap-title">
      <div className="dialog">
        <h3 id="tap-title">Takt 1 antippen</h3>
        <p>Spiele die Aufnahme ab und tippe im Takt der Schläge, beginnend mit Schlag 1 von Takt 1 (Leertaste oder Fläche). Mindestens drei, besser acht bis sechzehn Taps.</p>
        <div className="row" style={{ gap: 8 }}>
          {!playing ? <button type="button" className="btn" onClick={() => void play()}>Aufnahme abspielen</button> : <button type="button" className="btn" onClick={stop}>Anhalten</button>}
        </div>
        <button type="button" className="btn taparea" disabled={!playing} onPointerDown={(e) => { e.preventDefault(); tap() }} onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) tap() } }}>
          {playing ? 'Tippen' : 'erst abspielen'}
        </button>
        <div className="counter" role="status">
          {err ?? (est ? `${taps.length} Taps · Start bei ${est.offsetSec.toFixed(2)} s · ${est.bpm.toFixed(1)} bpm · Faktor ${est.factor.toFixed(3)} · Abweichung ${est.residualMs.toFixed(0)} ms` : `${taps.length} Taps`)}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn pri" disabled={!est} onClick={() => { if (est) { practice.setRec({ offsetMs: Math.round(est.offsetSec * 1000), tempoFactor: Math.round(est.factor * 1000) / 1000 }); onClose() } }}>Übernehmen</button>
          <button type="button" className="btn" onClick={() => { setTaps([]); tapsRef.current = [] }}>Neu beginnen</button>
          <button type="button" className="btn" onClick={onClose}>Schließen</button>
        </div>
      </div>
    </div>
  )
}

export default function PracticeScreen() {
  const repo = useRepo()
  const ui = useUI()
  const st = useSettings()
  const p = usePractice()
  useSyncExternalStore(subscribeLocal, localVersion)
  const [askMelody, setAskMelody] = useState<Stage | null>(null)
  const [showHeadphones, setShowHeadphones] = useState(false)
  const [showTap, setShowTap] = useState(false)
  const [recErr, setRecErr] = useState<string | null>(null)
  const running = p.phase === 'running'
  const barLabel = useBarLabel(running, p.k0, p.seq)

  const songs = repo.list('song').sort((a, b) => a.data.title.localeCompare(b.data.title, 'de'))
  const doc = ui.practiceSongId ? repo.get('song', ui.practiceSongId) : undefined
  const song: SongData | null = doc ? doc.data : null
  const sections = useMemo(() => (song ? sectionRanges(song) : []), [song])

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

  function chooseStage(stage: Stage) {
    if (!song || !ui.practiceSongId) return
    if (stage >= 5 && !melodyVoiceId(song, rememberedMelody(ui.practiceSongId))) { setAskMelody(stage); return }
    practice.applyStage(stage)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (showTap || showHeadphones || askMelody !== null) return
      if (isTyping(e.target, e.key) || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === ' ') { e.preventDefault(); toggle() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepSection(1) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepSection(-1) }
      else if (/^[1-6]$/.test(e.key)) chooseStage(Number(e.key) as Stage)
    }
    // Leertaste auf einem fokussierten Knopf würde beim Loslassen zusätzlich klicken
    const onUp = (e: KeyboardEvent) => { if (e.key === ' ' && !showTap && !showHeadphones && askMelody === null && !isTyping(e.target, e.key) && (e.target as HTMLElement | null)?.tagName === 'BUTTON') e.preventDefault() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onUp)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onUp) }
  })

  if (!song || !doc) return <div className="page"><div className="pagehead"><h1>Üben</h1></div><p className="muted">Wähle zuerst ein Lied unter „Lieder“.</p></div>

  if (p.phase === 'result' && p.result) {
    return <ResultScreen song={song} result={p.result} fromBar={p.fromBar} toBar={p.toBar} />
  }

  const bars = song.bars
  const pct = Math.round((p.bpm / song.tempo_bpm) * 100)
  const mm = melodyVoiceId(song, rememberedMelody(doc.id))
  const flow = practice.flowSetting()
  const tol = practice.toleranceInfo()
  const tolSet = practice.toleranceSetting()
  const rec = practice.recSettings()
  const info = practice.serverAudio()
  const meta = info ? { name: info.source ?? 'Aufnahme vom Pi', size: info.bytes } : recordingMeta(doc.id)
  const viewMode = st.view === 'auto' ? (p.bpm > 120 ? 'line' : 'scroll') : st.view
  const transpose = info?.transpose ?? 0
  const ownName = song.voices.find((v) => v.id === p.voice)?.name ?? p.voice
  const fromBarNow = p.fromBar
  const setRec = (r: Partial<RecSettings>) => practice.setRec(r)
  const whole = p.fromBar === Math.min(...p.seq) && p.toBar === Math.max(...p.seq)
  const sectionName = sections.find((s) => s.fromBar === p.fromBar && s.toBar === p.toBar)

  async function pickFile(f: File | undefined) {
    if (!f) return
    setRecErr(null)
    try { await practice.importRecording(f); setRec({ source: 'both' }) } catch (e) { setRecErr(e instanceof Error ? e.message : 'Die Datei lässt sich nicht laden.') }
  }

  return (
    <div className="page practice">
      <div className="pr-head">
        <div>
          <select className="sel-song" value={doc.id} disabled={running} onChange={(e) => openPractice(e.target.value)} aria-label="Lied">
            {songs.map((s) => <option key={s.id} value={s.id}>{s.data.title}</option>)}
          </select>
          <div className="sub">
            {sectionName ? `Abschnitt ${sectionName.mark}, ` : whole ? 'Ganzes Lied, ' : ''}Takt {fromBarNow} bis {p.toBar} · {p.bpm} bpm · {ownName}
          </div>
        </div>
        {running && p.driftVoice
          ? <div className="driftblock" role="status"><b>!</b><span>Du singst gerade {p.driftVoice}, nicht {ownName}.</span></div>
          : <div className="bar" role="status" aria-live="off">{barLabel}{running && p.micState === 'on' && st.feedback === 'live' && <span className="mono">{p.scored} bewertet · {p.hits} richtig{p.nears ? ` · ${p.nears} knapp` : ''}</span>}{p.micError && <span className="warn-text"> {p.micError}</span>}</div>}
      </div>

      <NotationView mode="live" song={song} own={p.voice} showOthers={st.showOthers} label={`Notenansicht ${song.title}`} seq={p.seq} k0={p.k0} k1={p.k1} running={running} feedback={st.feedback} view={viewMode} lyricsAll={st.lyricsAll} />

      <div className="legend" aria-label="Legende">
        <span className="it"><i className="sw hit" /> richtig (±{tol.cents} Cent)</span>
        <span className="it"><i className="sw near" /> knapp daneben</span>
        <span className="it"><i className="sw oct" /> andere Oktave</span>
        <span className="it"><i className="sw drift" /> falscher Ton</span>
        <span className="it"><i className="sw miss" /> nicht gesungen</span>
        {p.recMsg && <span role="status">{p.recMsg}</span>}
      </div>

      <div className="strip">
        <span className="label">Abschnitt</span>
        <div className="seg">
          <button type="button" className={whole ? 'on' : ''} disabled={running} onClick={() => practice.setRange(Math.min(...p.seq), Math.max(...p.seq))}>Ganz</button>
          {sections.map((s) => (
            <button key={s.mark + s.fromBar} type="button" className={p.fromBar === s.fromBar && p.toBar === s.toBar ? 'on' : ''} disabled={running} onClick={() => practice.setRange(s.fromBar, s.toBar)} title={`Takt ${s.fromBar}–${s.toBar}`}>{s.mark}</button>
          ))}
        </div>
        <label className="chk">Takt von <input type="number" min={1} max={bars} value={p.fromBar} disabled={running} onChange={(e) => practice.setRange(Number(e.target.value), Math.max(Number(e.target.value), p.toBar))} /></label>
        <label className="chk">bis <input type="number" min={1} max={bars} value={p.toBar} disabled={running} onChange={(e) => practice.setRange(p.fromBar, Number(e.target.value))} /></label>
        <label className="chk"><input type="checkbox" checked={p.loop} onChange={(e) => practice.setOptions({ loop: e.target.checked })} /> Schleife</label>
        <span className="muted">Fassung: {flow.mode === 'custom' ? 'eigener Ablauf' : flow.omit.trim() ? `ohne ${flow.omit}` : 'wie notiert'}{flow.skipRests ? ', ohne Pausentakte' : ''} · {p.seq.length} Takte</span>
      </div>

      <div className="strip">
        <label className="chk">Stimme
          <select value={p.voice} disabled={running} onChange={(e) => practice.setVoice(e.target.value)}>
            {song.voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
        <span className="label">Rückmeldung</span>
        <div className="seg">
          {FEEDBACK.map((f) => <button key={f.id} type="button" className={st.feedback === f.id ? 'on' : ''} disabled={running} onClick={() => setSettings({ feedback: f.id })}>{f.label}</button>)}
        </div>
        <span className="row tolgrp" style={{ gap: 14, flexWrap: 'wrap' }}>
        <label className="chk">Toleranz
          <select value={tolSet.mode ?? 'auto'} disabled={running} onChange={(e) => practice.chooseTolerance(e.target.value === 'auto' ? 'auto' : (Number(e.target.value) as Tolerance))} aria-label="Toleranz">
            <option value="auto">automatisch</option>
            {TOLERANCE_STEPS.map((t) => <option key={t} value={t}>{t} Cent</option>)}
          </select>
        </label>
        <span className="muted" role="status">{tol.text}</span>
        <button type="button" className="btn small" disabled={running} onClick={() => practice.resetTolerance()} title="Automatik beginnt wieder bei ±50 Cent; nur neue Sitzungen zählen">zurücksetzen</button>
        </span>
        <label className="chk"><input type="checkbox" checked={st.useMic} disabled={running} onChange={(e) => setSettings({ useMic: e.target.checked })} /> Mikrofon</label>
        <label className="chk"><input type="checkbox" checked={st.showOthers} onChange={(e) => setSettings({ showOthers: e.target.checked })} /> andere Stimmen</label>
        <label className="chk"><input type="checkbox" checked={st.lyricsAll} disabled={!st.showOthers} onChange={(e) => setSettings({ lyricsAll: e.target.checked })} /> Text bei allen Stimmen</label>
        <label className="chk"><input type="checkbox" checked={p.countIn} onChange={(e) => practice.setOptions({ countIn: e.target.checked })} /> Einzählen</label>
      </div>

      <div className="controls">
        <div>
          <button type="button" className={`btn huge ${running ? 'danger' : 'pri'}`} onClick={toggle} disabled={p.calibrating}>{running ? 'Stopp' : 'Start'}</button>
          <div className="kbd">Leertaste startet und stoppt<br />← → Abschnitt · 1–6 Stufe</div>
          <div className="counter" role="status" aria-live="polite">{running && p.micState === 'on' && st.feedback !== 'live' ? 'Aufnahme läuft …' : ''}</div>
        </div>
        <div>
          <span className="label">Stufe</span>
          <div className="stagegrid">
            {STAGES.map((n) => <button key={n} type="button" className={p.stage === n ? 'on' : ''} onClick={() => chooseStage(n)} aria-pressed={p.stage === n} title={STAGE_TEXT[n].text}>{n}</button>)}
          </div>
          <div>
            <b>{p.stage ? STAGE_TEXT[p.stage].title : 'Mixer von Hand'}</b>
            <div className="muted">{p.stage ? STAGE_TEXT[p.stage].text : 'Lautstärken wurden einzeln verändert.'}{mm ? ` Melodie: ${song.voices.find((v) => v.id === mm)?.name}.` : ''}</div>
          </div>
        </div>
        <div>
          <span className="label">Tempo</span>
          <div className="bigtempo"><b>{pct}</b><span className="mono">% · {p.bpm} bpm</span></div>
          <input type="range" min={40} max={100} step={1} value={Math.max(40, Math.min(100, pct))} onChange={(e) => practice.setBpm((Number(e.target.value) / 100) * song.tempo_bpm)} aria-label="Tempo in Prozent" aria-valuetext={`${pct} Prozent`} />
          <label className="chk">Metronom
            <select value={p.metronome} onChange={(e) => practice.setOptions({ metronome: e.target.value as 'off' | 'all' | 'backbeat' })}>
              <option value="off">aus</option><option value="all">alle Viertel</option><option value="backbeat">nur 2 und 4</option>
            </select>
          </label>
        </div>
        <div>
          <span className="label">Begleitung</span>
          <div className="seg">
            {([['synth', 'Synthesizer'], ['recording', 'Aufnahme'], ['both', 'Beides']] as const).map(([id, t]) => (
              <button key={id} type="button" className={rec.source === id ? 'on' : ''} disabled={id !== 'synth' && !meta} onClick={() => setRec({ source: id })}>{t}</button>
            ))}
          </div>
          {meta
            ? <div className="muted">{meta.name}</div>
            : <label className="btn small">Aufnahme wählen<input type="file" accept="audio/*,.mp3,.m4a,.wav" className="sr" onChange={(e) => void pickFile(e.target.files?.[0])} /></label>}
          {info && p.audio.state === 'loading' && <div className="muted" role="status">Aufnahme wird geladen …</div>}
          {info && p.audio.state === 'error' && <div className="warn-text" role="alert">{p.audio.msg} <button type="button" className="btn small" onClick={() => void practice.ensureAudio(true)}>Erneut laden</button></div>}
          {!info && !meta && (song.chords?.length ?? 0) > 0 && st.pianoOn && <div className="muted">Ohne Aufnahme spielt ein Klavier die Akkorde.</div>}
          {info?.timemap?.length && rec.source !== 'synth' ? <div className="muted">Die Aufnahme läuft in ihrem eigenen Tempo; die Noten folgen ihr.</div> : null}
          {rec.source !== 'synth' && <div className="muted">{st.echoSuppress ? 'Echo-Unterdrückung ist an.' : 'Kopfhörer nötig, sonst hört das Mikrofon die Aufnahme mit.'}</div>}
          {recErr && <div className="warn-text" role="alert">{recErr}</div>}
        </div>
      </div>

      <div className="more">
        <section>
          <h3>Ansicht und Begleitung</h3>
          <div className="recgrid">
            <div className="fieldlab">
              <span className="label">Lesansicht</span>
              <div className="seg">
                {([['auto', 'Automatisch'], ['line', 'Zeile'], ['scroll', 'Laufband']] as const).map(([id, t]) => (
                  <button key={id} type="button" className={st.view === id ? 'on' : ''} aria-pressed={st.view === id} onClick={() => setSettings({ view: id })}>{t}</button>
                ))}
              </div>
              <span className="muted">Zeile: etwa vier Takte stehen, ein Cursor läuft, dann wird umgeblättert. Automatisch: Zeile ab Tempo 120.</span>
            </div>
            <label className="chk"><input type="checkbox" checked={st.pianoOn} onChange={(e) => setSettings({ pianoOn: e.target.checked })} /> Klavier aus den Akkorden (wenn es keine Aufnahme gibt)</label>
            <Slider label="Lautstärke Klavier" value={st.pianoVol} min={0} max={1} step={0.01} text={`${Math.round(st.pianoVol * 100)} %`} onChange={(v) => { setSettings({ pianoVol: v }); practice.player?.setPianoVolume(v) }} />
            <label className="chk"><input type="checkbox" checked={st.echoSuppress} disabled={running} onChange={(e) => setSettings({ echoSuppress: e.target.checked })} /> Echo unterdrücken (für Lautsprecher; mit Kopfhörern aus lassen)</label>
          </div>
        </section>

        <section>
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
                  <input type="range" min={-1} max={1} step={0.1} value={m.pan} onChange={(e) => practice.setMix(v.id, { pan: Number(e.target.value) })} aria-label={`Panorama ${v.name}`} title="Panorama (links – rechts)" />
                </li>
              )
            })}
          </ul>
        </section>

        <section>
          <h3>Fassung und Ablauf</h3>
          <div className="recgrid">
            <div className="fieldlab">
              <span className="label">Ablauf</span>
              <div className="seg">
                <button type="button" className={flow.mode === 'auto' ? 'on' : ''} disabled={running} onClick={() => practice.setFlow({ mode: 'auto' })}>Nach Notenbild</button>
                <button type="button" className={flow.mode === 'custom' ? 'on' : ''} disabled={running} onClick={() => practice.setFlow({ mode: 'custom' })}>Eigener Ablauf</button>
              </div>
            </div>
            <label className="chk"><input type="checkbox" checked={flow.skipRests} disabled={running} onChange={(e) => practice.setFlow({ skipRests: e.target.checked })} /> Pausen der eigenen Stimme kürzen</label>
            {flow.mode === 'auto'
              ? <label className="fieldlab">Takte weglassen (z. B. 1-9)<input type="text" value={flow.omit} disabled={running} onChange={(e) => practice.setFlow({ omit: e.target.value })} /></label>
              : <label className="fieldlab">Eigener Ablauf (z. B. 10-30, 39-61)<input type="text" value={flow.custom} disabled={running} onChange={(e) => practice.setFlow({ custom: e.target.value })} /></label>}
            <div className="muted">Spielfolge: {p.seq.length ? describeFlow(p.seq) : '–'}</div>
          </div>
          {p.flowWarnings.map((w) => <div key={w} className="warn-text">{w}</div>)}
        </section>

        <section>
          <h3>{info ? 'Aufnahme vom Pi' : 'Eigene Aufnahme'}</h3>
          {!meta ? (
            <div className="row" style={{ gap: 16 }}>
              <label className="btn">Datei wählen (mp3, m4a, wav)<input type="file" accept="audio/*,.mp3,.m4a,.wav" className="sr" onChange={(e) => void pickFile(e.target.files?.[0])} /></label>
              <span className="muted">Nur als Ausweichlösung: bleibt nur in diesem Browser, wird nicht synchronisiert.</span>
            </div>
          ) : (
            <>
              <div className="recgrid">
                <Slider label="Lautstärke Synthesizer" value={rec.synthVol} min={0} max={1} step={0.01} text={`${Math.round(rec.synthVol * 100)} %`} onChange={(v) => setRec({ synthVol: v })} />
                <Slider label="Lautstärke Aufnahme" value={rec.recVol} min={0} max={1} step={0.01} text={`${Math.round(rec.recVol * 100)} %`} onChange={(v) => setRec({ recVol: v })} />
                {info && transpose !== 0 && (
                  <label className="chk"><input type="checkbox" checked={!!rec.originalKey} disabled={running} onChange={(e) => setRec({ originalKey: e.target.checked })} /> Originaltonart ({transpose > 0 ? '+' : ''}{transpose} Halbtöne: Aufnahme unverändert, Synthesizer und Auswertung gehen mit)</label>
                )}
                {!info?.timemap?.length && <Slider label="Startversatz" value={rec.offsetMs} min={-2000} max={30000} step={10} text={`${rec.offsetMs} ms`} onChange={(v) => setRec({ offsetMs: v })} />}
                {!info?.timemap?.length && <Slider label="Tempo der Aufnahme (Faktor)" value={rec.tempoFactor} min={0.5} max={1.5} step={0.005} text={`${rec.tempoFactor.toFixed(3)} · ${(song.tempo_bpm * rec.tempoFactor).toFixed(1)} bpm`} onChange={(v) => setRec({ tempoFactor: v })} />}
              </div>
              <div className="row" style={{ gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
                {!info?.timemap?.length && <button type="button" className="btn small" disabled={running} onClick={() => setShowTap(true)}>Takt 1 antippen</button>}
                {!info && <button type="button" className="btn small" disabled={running} onClick={() => void practice.removeRecording()}>Aufnahme entfernen</button>}
                <span className="muted">
                  {meta.name} · {(meta.size / 1048576).toFixed(1)} MB{info ? ` · ${info.timemap?.length ? `Takte der Aufnahme zugeordnet (${info.timemap.length})` : 'noch ohne Taktzuordnung: „Takt 1 antippen“'}` : ' · nur lokal'}. Wird im Übungstempo gedehnt, die Tonhöhe bleibt.
                </span>
              </div>
            </>
          )}
        </section>
      </div>

      {showTap && <TapDialog songBpm={song.tempo_bpm} onClose={() => setShowTap(false)} />}
      {showHeadphones && (
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="hp-title">
          <div className="dialog">
            <h3 id="hp-title">Geschlossene Kopfhörer aufsetzen</h3>
            <p>
              Das Mikrofon soll nur deine Stimme hören, nicht die Begleitung. Setze deshalb <b>geschlossene Kopfhörer</b> auf (kein Lautsprecher, keine offenen
              Kopfhörer) und singe in normaler Lautstärke. Echo-Unterdrückung und Rauschfilter sind aus, damit die Tonhöhe sauber bleibt.
            </p>
            <div className="row" style={{ gap: 8 }}>
              <button type="button" className="btn pri" autoFocus onClick={() => { setSettings({ headphonesAck: true }); setShowHeadphones(false); void practice.start(st.feedback) }}>Verstanden, los</button>
              <button type="button" className="btn" onClick={() => setShowHeadphones(false)}>Abbrechen</button>
            </div>
          </div>
        </div>
      )}
      {askMelody !== null && (
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="mel-title">
          <div className="dialog">
            <h3 id="mel-title">Welche Stimme trägt die Melodie?</h3>
            <p>Das Lied sagt es nicht. Die Wahl wird auf diesem Gerät gemerkt.</p>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {song.voices.map((v) => (
                <button key={v.id} type="button" className="btn" onClick={() => { rememberMelody(doc.id, v.id); practice.setMelody(v.id); practice.applyStage(askMelody); setAskMelody(null) }}>{v.name}</button>
              ))}
              <button type="button" className="btn" onClick={() => setAskMelody(null)}>Abbrechen</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
