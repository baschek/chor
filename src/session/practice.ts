// Übe-Steuerung: verbindet Player (Wiedergabe), Mikrofon (Tonhöhe), Auswertung und Sitzungsdokument.
// Ein einziges Objekt (`practice`), das die Oberfläche per useSyncExternalStore beobachtet; der Canvas liest die Live-Daten direkt.
import { useSyncExternalStore } from 'react'
import { Mic } from '../audio/mic'
import { Player, type MetronomeMode } from '../audio/player'
import { buildRunBuffers, DEFAULT_REC, planRuns, type RecRun, type RecSettings, type RunBuffer } from '../audio/recording'
import { barSpans, pitchFactor, planTimemapRuns, tempoDurations } from '../audio/timemap'
import { makeTempoMap, speedFor } from '../audio/tempomap'
import { deleteRecording, getAudio, getPref, loadRecording, putAudio, recordingMeta, saveRecording, setPref } from '../data/local'
import { buildPianoEvents } from '../music/piano'
import { DEFAULT_FLOW, passInfo, resolveFlow, sliceFor, type FlowSetting } from '../music/flow'
import type { AudioInfo, FeedbackMode, SessionData, SongData, Stage } from '../data/types'
import { beatsPerBar, voiceRangeMidi, buildVoiceNotes } from '../music/timeline'
import { stageMix } from '../music/stages'
import { analyzeRun, buildSession, weakestBars, type Analysis, type RunSegment, type Weakest } from '../scoring/analyze'
import { estimateLatency, filterFrames, fixOctaves, medianSmooth, rangeForVoice, resampleLine, type PitchFrame, type VoicedFrame } from '../scoring/pitch-track'
import { buildSeqTimes, buildTrace } from '../scoring/trace'
import { getSettings } from '../settings'
import { toleranceFor, toleranceInfo, type Tolerance, type ToleranceInfo, type ToleranceSetting } from '../scoring/tolerance'

/** Klarheit, ab der ein Ton gilt; einmal erkannt, bleibt er bis ca. 0,6 erhalten (Hysterese in filterFrames). */
export const MIN_CLARITY = 0.75
export interface VoiceMix { vol: number; mute: boolean; solo: boolean; pan: number }

export interface ResultView {
  session: SessionData | null
  saved: boolean
  reason?: string
  weakest: Weakest[]
  analysis: Analysis
  segments: RunSegment[]
  hitRatio: number | null
  /** Neue Toleranz (Cent), wenn diese Sitzung den Aufstieg zur engeren Stufe ausgelöst hat */
  promotedTo?: number
  /** Spielfolge (gedruckte Takte in Spielreihenfolge) dieses Durchlaufs, für die Auswertung je Durchgang */
  seq: number[]
}

export interface PracticeSnapshot {
  phase: 'idle' | 'running' | 'result'
  songId: string | null
  voice: string
  fromBar: number
  toBar: number
  /** Spielfolge der Fassung (gedruckte Takte) und Index-Bereich des Übungsbereichs darin */
  seq: number[]
  k0: number
  k1: number
  flowWarnings: string[]
  /** Meldung zur Aufnahme („wird geladen …“), sonst null */
  recMsg: string | null
  /** Aufnahme vom Pi: Zustand des Ladens (none = das Lied hat keine) */
  audio: { state: 'none' | 'loading' | 'ready' | 'error'; msg: string | null }
  loop: boolean
  countIn: boolean
  metronome: MetronomeMode
  bpm: number
  stage: Stage | null
  mix: Record<string, VoiceMix>
  micState: 'off' | 'on' | 'error'
  micError: string | null
  /** Meldung „Du singst gerade Tenor“ (nur im Modus live) */
  driftVoice: string | null
  scored: number
  hits: number
  nears: number
  countingIn: boolean
  result: ResultView | null
  calibrating: boolean
}

const INITIAL: PracticeSnapshot = {
  phase: 'idle', songId: null, voice: 'B', fromBar: 1, toBar: 1, seq: [], k0: 0, k1: 0, flowWarnings: [], recMsg: null, audio: { state: 'none', msg: null }, loop: false, countIn: true, metronome: 'off', bpm: 100, stage: 1,
  mix: {}, micState: 'off', micError: null, driftVoice: null, scored: 0, hits: 0, nears: 0, countingIn: false, result: null, calibrating: false,
}

class Practice {
  snap: PracticeSnapshot = INITIAL
  private listeners = new Set<() => void>()
  song: SongData | null = null
  private ctx: AudioContext | null = null
  player: Player | null = null
  private mic: Mic | null = null
  private rawFrames: PitchFrame[] = []
  private voiced: VoicedFrame[] = []
  private smoothed: VoicedFrame[] = []
  private smoothedUpTo = 0
  analysis: Analysis | null = null
  private raf = 0
  private lastAnalysis = 0
  private startedAt = ''
  private startMs = 0
  private feedback: FeedbackMode = 'live'
  private melody: string | null = null
  private auto: number[] = []
  private raw: { key: string; buffer: AudioBuffer } | null = null
  /** Holt die Aufnahme eines Liedes vom Pi (von main.tsx gesetzt); null = keine */
  audioFetch?: (songId: string) => Promise<Blob | null>
  private audioBlob: { sha: string; blob: Blob } | null = null
  private traceOrigin = 0
  private runCache: { key: string; buffers: RunBuffer[] } | null = null
  private preview: { src: AudioBufferSourceNode; startCtx: number } | null = null
  onSession?: (d: SessionData, songId: string) => void
  /** Bisherige Sitzungen (von main.tsx gesetzt) für die automatische Toleranz */
  sessionSource?: () => SessionData[]
  /** Toleranz (Cent) des laufenden Durchlaufs, beim Start festgelegt */
  private tol = 50

  // --- Toleranz je Lied ---
  toleranceSetting(): ToleranceSetting { return getPref<ToleranceSetting>(`tol:${this.snap.songId}`, {}) }
  setToleranceSetting(p: ToleranceSetting) {
    if (!this.snap.songId) return
    setPref(`tol:${this.snap.songId}`, { ...this.toleranceSetting(), ...p })
  }
  /** „zurücksetzen“: automatisch, zurück auf ±50 Cent; nur Sitzungen ab jetzt zählen. */
  resetTolerance() { this.setToleranceSetting({ mode: 'auto', resetAt: new Date().toISOString() }) }
  toleranceInfo(): ToleranceInfo { return toleranceInfo(this.sessionSource?.() ?? [], this.snap.songId ?? '', this.toleranceSetting()) }
  chooseTolerance(m: 'auto' | Tolerance) { this.setToleranceSetting({ mode: m }) }

  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l) } }
  getSnapshot = () => this.snap
  private set(p: Partial<PracticeSnapshot>) { this.snap = { ...this.snap, ...p }; this.listeners.forEach((l) => l()) }

  // --- Lied laden ---
  loadSong(songId: string, song: SongData, voice: string, melody: string | null) {
    if (this.snap.phase === 'running') this.stop()
    const changed = this.snap.songId !== songId
    this.song = song
    this.melody = melody
    this.player?.dispose()
    this.player = null
    if (changed || !this.snap.mix[voice]) {
      const mix: Record<string, VoiceMix> = {}
      for (const v of song.voices) mix[v.id] = { vol: 0.7, mute: false, solo: false, pan: 0 }
      this.set({ songId, voice, mix, fromBar: 1, toBar: song.bars, bpm: Math.round(song.tempo_bpm), result: null, phase: 'idle', stage: null })
      this.applyStage(this.snap.stage ?? 1)
    } else {
      this.set({ voice })
    }
    this.recomputeFlow()
    void this.ensureAudio()
  }

  // --- Aufnahme vom Pi ---
  serverAudio(): AudioInfo | null { return this.song?.audio ?? null }
  /** Lädt die Aufnahme des Liedes (Zwischenspeicher IndexedDB, Schlüssel sha256; sonst vom Pi, Prüfsumme wird geprüft). */
  ensureAudio(retry = false): Promise<boolean> {
    if (!this.audioLoad) this.audioLoad = this.loadAudio(retry).finally(() => { this.audioLoad = null })
    return this.audioLoad
  }
  private audioLoad: Promise<boolean> | null = null
  private async loadAudio(retry: boolean): Promise<boolean> {
    const a = this.serverAudio()
    const id = this.snap.songId
    if (!a || !id) { this.audioBlob = null; this.set({ audio: { state: 'none', msg: null } }); return false }
    if (this.audioBlob?.sha === a.sha256) { if (this.snap.audio.state !== 'ready') this.set({ audio: { state: 'ready', msg: null } }); return true }
    if (this.snap.audio.state === 'error' && !retry && this.failedSha === a.sha256) return false
    this.set({ audio: { state: 'loading', msg: 'Aufnahme wird geladen …' } })
    try {
      let blob = await getAudio(a.sha256)
      if (!blob) {
        if (!this.audioFetch) throw new Error('offline')
        const got = await this.audioFetch(id)
        if (!got) throw new Error('missing')
        const sum = await sha256Hex(await got.arrayBuffer())
        if (sum && sum !== a.sha256) throw new Error('checksum')
        blob = got
        await putAudio(a.sha256, got)
      }
      this.audioBlob = { sha: a.sha256, blob }
      this.failedSha = null
      this.set({ audio: { state: 'ready', msg: null } })
      return true
    } catch (e) {
      this.failedSha = a.sha256
      const m = e instanceof Error ? e.message : ''
      this.set({ audio: { state: 'error', msg: m === 'checksum' ? 'Die Aufnahme ist beschädigt (Prüfsumme stimmt nicht).' : m === 'missing' ? 'Die Aufnahme liegt nicht (mehr) auf dem Pi.' : 'Die Aufnahme konnte nicht geladen werden (offline?).' } })
      return false
    }
  }
  private failedSha: string | null = null

  // --- Fassung / Ablauf ---
  flowSetting(): FlowSetting { return getPref(`flow:${this.snap.songId}`, DEFAULT_FLOW) }
  setFlow(p: Partial<FlowSetting>) {
    if (!this.snap.songId) return
    setPref(`flow:${this.snap.songId}`, { ...this.flowSetting(), ...p })
    this.recomputeFlow()
  }
  /** Spielfolge neu berechnen (Lied, Stimme oder Fassung geändert); der Bereich bleibt, wenn er in der Fassung vorkommt. */
  recomputeFlow() {
    const song = this.song
    if (!song) return
    const r = resolveFlow(song, this.flowSetting(), this.snap.voice)
    this.auto = r.auto
    let { fromBar, toBar } = this.snap
    let sl = sliceFor(r.sequence, fromBar, toBar)
    if (!sl) { fromBar = Math.min(...r.sequence); toBar = Math.max(...r.sequence); sl = sliceFor(r.sequence, fromBar, toBar) }
    this.set({ seq: r.sequence, flowWarnings: r.warnings, fromBar, toBar, k0: sl?.k0 ?? 0, k1: sl?.k1 ?? r.sequence.length - 1 })
  }
  /** Position in der Spielfolge: gedruckter Takt, wievielter Durchgang und wie viele es gibt. */
  position(): { k: number; bar: number; time: number; times: number } | null {
    const s = this.snap
    if (!s.seq.length) return null
    const p = this.player
    const bpb = this.barLength
    const beat = p?.playing ? p.currentBeat : s.k0 * bpb
    const k = Math.max(s.k0, Math.min(s.k1, Math.floor(beat / bpb + 1e-9)))
    const info = passInfo(s.seq)[k]
    return { k, bar: s.seq[k], time: info.time, times: info.times }
  }

  // --- Eigene Aufnahme (nur lokal) ---
  recSettings(): RecSettings { return getPref(`rec:${this.snap.songId}`, { ...DEFAULT_REC, source: this.serverAudio() ? 'recording' : 'synth' } as RecSettings) }
  /** Ob die Aufnahme vom Pi benutzt wird (sonst die lokale Datei als Ausweichlösung). */
  get useServer(): boolean { return !!this.serverAudio() }
  setRec(p: Partial<RecSettings>) {
    if (!this.snap.songId) return
    const next = { ...this.recSettings(), ...p }
    setPref(`rec:${this.snap.songId}`, next)
    this.runCache = null
    if (this.player && this.snap.phase === 'running') this.player.setSources(next.source === 'recording' ? 0 : next.synthVol, next.source === 'synth' ? 0 : next.recVol)
    this.listeners.forEach((l) => l())
  }
  private async ensureRaw(): Promise<AudioBuffer | null> {
    const id = this.snap.songId
    if (!id) return null
    const server = this.serverAudio()
    const key = server ? server.sha256 : `local:${id}`
    if (this.raw && this.raw.key === key) return this.raw.buffer
    let blob: Blob | undefined
    if (server) {
      if (!(await this.ensureAudio())) return null
      blob = this.audioBlob?.blob
    } else blob = (await loadRecording(id))?.blob
    if (!blob) return null
    this.set({ recMsg: 'Aufnahme wird geladen …' })
    try {
      if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'interactive' })
      const buffer = await this.ctx.decodeAudioData(await blob.arrayBuffer())
      this.raw = { key, buffer }
      if (!server) setPref(`recdur:${id}`, { sec: buffer.duration })
      this.set({ recMsg: null })
      return buffer
    } catch {
      this.set({ recMsg: 'Die Audiodatei lässt sich nicht lesen (mp3, m4a oder wav?).' })
      return null
    }
  }
  /** Datei wählen: lokal speichern (IndexedDB), prüfen, dass sie sich dekodieren lässt. Gibt die Dauer in Sekunden zurück oder wirft. */
  async importRecording(file: File): Promise<number> {
    const id = this.snap.songId
    if (!id) throw new Error('Kein Lied gewählt.')
    if (!/\.(mp3|m4a|wav|aac|ogg|flac)$/i.test(file.name) && !file.type.startsWith('audio/')) throw new Error('Das ist keine Audiodatei (mp3, m4a oder wav).')
    await saveRecording(id, file, file.name)
    this.raw = null
    this.runCache = null
    const buf = await this.ensureRaw()
    if (!buf) { await deleteRecording(id); throw new Error('Die Audiodatei lässt sich nicht lesen (mp3, m4a oder wav?).') }
    this.set({ recMsg: null })
    return buf.duration
  }
  async removeRecording() {
    const id = this.snap.songId
    if (!id) return
    this.stopPreview()
    await deleteRecording(id)
    setPref(`recdur:${id}`, { sec: 0 })
    this.raw = null
    this.runCache = null
    this.setRec({ source: 'synth' })
  }
  hasRecording(): boolean { return this.useServer || (!!this.snap.songId && !!recordingMeta(this.snap.songId)) }
  /** Aufnahme ab `fromSec` abspielen (für „Takt 1 antippen“); Position über previewPos. */
  async startPreview(fromSec = 0): Promise<boolean> {
    this.stopPreview()
    const buf = await this.ensureRaw()
    if (!buf || !this.ctx) return false
    await this.ctx.resume()
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    src.connect(this.ctx.destination)
    const when = this.ctx.currentTime + 0.05
    src.start(when, Math.max(0, fromSec))
    src.onended = () => { if (this.preview?.src === src) this.preview = null }
    this.preview = { src, startCtx: when - Math.max(0, fromSec) }
    return true
  }
  stopPreview() {
    if (this.preview) { try { this.preview.src.stop() } catch { /* egal */ } this.preview = null }
  }
  /** Position der laufenden Vorschau in Sekunden der Datei. */
  get previewPos(): number | null { return this.preview && this.ctx ? this.ctx.currentTime - this.preview.startCtx : null }

  /** Aufnahme für diesen Start vorbereiten: Abschnitte (aus der timemap des Pi oder den Antipp-Werten), ggf. gedehnt auf das Übungstempo und in der Tonhöhe angepasst. */
  private async prepareRecording(player: Player): Promise<boolean> {
    const rs = this.recSettings()
    const song = this.song
    player.pitchOffset = 0
    player.setGaps([])
    if (!player.playing) player.setTempoMap(null)
    const none = () => { player.setRecording(null); player.setSources(1, 0); return false }
    if (rs.source === 'synth' || !song || !this.snap.songId || !this.hasRecording()) return none()
    const raw = await this.ensureRaw()
    if (!raw) return none()
    const s = this.snap
    const bpb = beatsPerBar(song.time_signature)
    const info = this.serverAudio()
    const transpose = info?.transpose ?? 0
    const original = !!rs.originalKey && transpose !== 0
    const pitch = info ? pitchFactor(transpose, original) : 1
    let runs: RecRun[]
    let gaps: number[] = []
    // Modus B (Aufnahme vom Pi mit timemap): Zeitachse folgt den echten Taktzeiten, die ganze Aufnahme läuft mit einheitlichem Tempofaktor
    const natural = !!info?.timemap?.length
    const speed = speedFor(s.bpm, song.tempo_bpm)
    if (info?.timemap?.length) {
      const spans = barSpans(info.timemap, info.end)
      const plan = planTimemapRuns(s.seq, this.auto, spans, s.k0, s.k1, bpb, true)
      runs = plan.runs; gaps = plan.gaps
      if (!player.playing) player.setTempoMap(makeTempoMap(tempoDurations(s.seq, this.auto, spans, bpb, song.tempo_bpm), bpb))
    } else runs = planRuns(s.seq, this.auto, s.k0, s.k1, bpb, song.tempo_bpm, rs)
    const tempoKey = natural ? `B${speed.toFixed(4)}` : `${rs.offsetMs}|${rs.tempoFactor}|${s.bpm}`
    const key = `${s.songId}|${info?.sha256 ?? 'local'}|${s.seq.join(',')}|${s.k0}-${s.k1}|${tempoKey}|${pitch.toFixed(4)}`
    let buffers = this.runCache?.key === key ? this.runCache.buffers : null
    if (!buffers) {
      const rateOf = natural ? (): number => speed : (r: RecRun) => (r.secPerBeat * s.bpm) / 60 // Dateisekunden je gespielter Sekunde (< 1 = langsamer üben)
      if (runs.some((r) => Math.abs(rateOf(r) / pitch - 1) > 0.004)) { this.set({ recMsg: 'Aufnahme wird auf das Übungstempo gedehnt …' }); await new Promise((r) => setTimeout(r, 30)) }
      buffers = buildRunBuffers(player.ctx, raw, runs, rateOf, pitch)
      this.runCache = { key, buffers }
      this.set({ recMsg: null })
    }
    player.setRecording({ runs, raw, buffers, bpm: s.bpm })
    player.setGaps(gaps)
    player.pitchOffset = original ? transpose : 0
    player.setSources(rs.source === 'recording' ? 0 : rs.synthVol, rs.recVol)
    return true
  }
  setMelody(melody: string | null) { this.melody = melody; if (this.snap.stage && this.snap.stage >= 5) this.applyStage(this.snap.stage) }
  setVoice(voice: string) { this.set({ voice }); if (this.snap.stage) this.applyStage(this.snap.stage); this.recomputeFlow() }
  get melodyVoice() { return this.melody }

  private ensurePlayer(): Player {
    if (!this.song) throw new Error('Kein Lied')
    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'interactive' })
    if (!this.player) {
      this.player = new Player(this.ctx, this.song)
      this.player.clickVolume = getSettings().clickVolume
      this.player.onEnd = () => { if (this.snap.phase === 'running') this.finishSoon() }
      for (const [id, m] of Object.entries(this.snap.mix)) this.player.setVoice(id, m)
    }
    return this.player
  }

  // --- Mixer, Stufen, Tempo ---
  setMix(id: string, p: Partial<VoiceMix>, manual = true) {
    const cur = this.snap.mix[id]
    if (!cur) return
    this.set({ mix: { ...this.snap.mix, [id]: { ...cur, ...p } }, ...(manual ? { stage: null } : {}) })
    this.player?.setVoice(id, p)
  }
  applyStage(stage: Stage) {
    if (!this.song) return
    const m = stageMix(stage, this.song, this.snap.voice, this.melody)
    const mix = { ...this.snap.mix }
    for (const [id, lv] of Object.entries(m)) {
      mix[id] = { ...mix[id], vol: lv.vol, mute: lv.mute, solo: false }
      this.player?.setVoice(id, { vol: lv.vol, mute: lv.mute, solo: false })
    }
    this.set({ mix, stage })
  }
  setBpm(bpm: number) {
    const v = Math.max(20, Math.min(300, Math.round(bpm)))
    this.set({ bpm: v })
    this.player?.setBpm(v)
    // Läuft eine Aufnahme mit: nach kurzer Pause (Regler wird noch gezogen) neu dehnen, damit Tonhöhe und Klang bleiben
    if (this.player?.playing && this.player.hasRecording) {
      if (this.rebuildTimer) clearTimeout(this.rebuildTimer)
      this.rebuildTimer = setTimeout(() => { this.rebuildTimer = null; void this.restretch() }, 350)
    }
  }
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null
  private restretchSeq = 0
  private async restretch() {
    const player = this.player
    if (!player?.playing) return
    const my = ++this.restretchSeq
    const bpm = this.snap.bpm
    const ok = await this.prepareRecording(player)
    if (ok && my === this.restretchSeq && player.playing && this.snap.bpm === bpm) player.resumeRec()
  }
  setRange(fromBar: number, toBar: number) {
    const bars = this.song?.bars ?? 1
    const f = Math.max(1, Math.min(bars, Math.round(fromBar)))
    const t = Math.max(f, Math.min(bars, Math.round(toBar)))
    const sl = sliceFor(this.snap.seq, f, t)
    if (!sl) return
    this.set({ fromBar: f, toBar: t, k0: sl.k0, k1: sl.k1 })
  }
  setOptions(p: Partial<Pick<PracticeSnapshot, 'loop' | 'countIn' | 'metronome'>>) {
    this.set(p)
    if (p.metronome !== undefined) this.player?.setMetronome(p.metronome)
  }
  setClickVolume(v: number) { if (this.player) this.player.clickVolume = v }

  // --- Start / Stop ---
  async start(feedback: FeedbackMode) {
    if (!this.song || this.snap.phase === 'running') return
    const song = this.song
    const st = getSettings()
    this.feedback = feedback
    this.tol = toleranceFor(this.sessionSource?.() ?? [], this.snap.songId ?? '', this.toleranceSetting())
    const player = this.ensurePlayer()
    await player.ctx.resume()
    this.stopPreview()
    const withRec = await this.prepareRecording(player)
    player.setPianoVolume(st.pianoVol)
    const piano = st.pianoOn && !withRec && (song.chords?.length ?? 0) > 0 ? buildPianoEvents(song, this.snap.seq, this.snap.k0, this.snap.k1, this.barLength) : []
    this.rawFrames = []; this.voiced = []; this.smoothed = []; this.smoothedUpTo = 0; this.analysis = null
    this.mic?.close(); this.mic = null
    let micState: PracticeSnapshot['micState'] = 'off'
    let micError: string | null = null
    if (st.useMic) {
      try {
        this.mic = await Mic.open(player.ctx, st.echoSuppress)
        this.mic.userOffset = st.offsetMs / 1000
        micState = 'on'
      } catch (e) {
        micState = 'error'
        micError = e instanceof Error && e.name === 'NotAllowedError' ? 'Mikrofon nicht erlaubt. Erlaube den Zugriff in der Adressleiste, sonst läuft nur die Wiedergabe.' : 'Mikrofon nicht verfügbar, es läuft nur die Wiedergabe.'
      }
    }
    this.startedAt = new Date().toISOString()
    this.startMs = Date.now()
    this.set({ phase: 'running', result: null, micState, micError, driftVoice: null, scored: 0, hits: 0, nears: 0 })
    const s = this.snap
    this.traceOrigin = player.ctx.currentTime
    player.start({ sequence: s.seq, k0: s.k0, k1: s.k1, loop: s.loop, countIn: s.countIn, metronome: s.metronome, piano }, s.bpm)
    this.loop()
  }

  private loop = () => {
    if (this.snap.phase !== 'running') return
    if (this.mic) {
      const { frame } = this.mic.read()
      this.rawFrames.push(frame)
    }
    const now = performance.now()
    if (now - this.lastAnalysis > 200) { this.lastAnalysis = now; this.liveAnalyze() }
    this.raf = requestAnimationFrame(this.loop)
  }

  /** Geglättete, gefilterte Frames (inkrementell: nur der Rand wird neu geglättet). */
  private voicedFrames(): VoicedFrame[] {
    if (!this.song) return []
    const own = buildVoiceNotes(this.song)[this.snap.voice] ?? []
    const r = rangeForVoice(this.snap.voice, voiceRangeMidi(own))
    const up = this.originalKeyShift()
    const scale = 2 ** (up / 12) // Originaltonart: der Chor singt höher als notiert
    this.voiced = fixOctaves(filterFrames(this.rawFrames, { minHz: r.minHz * scale, maxHz: r.maxHz * scale, minClarity: MIN_CLARITY }))
    if (up) this.voiced = this.voiced.map((f) => ({ t: f.t, midi: f.midi - up }))
    const from = Math.max(0, this.smoothedUpTo - 4)
    const tail = medianSmooth(this.voiced.slice(from))
    this.smoothed = [...this.smoothed.slice(0, from), ...tail]
    this.smoothedUpTo = this.smoothed.length
    return this.smoothed
  }

  private liveAnalyze() {
    const p = this.player
    if (!p || !this.song) return
    // 100 ms nach Notenende abwarten: Segmente des laufenden Durchlaufs (mit Tempokarte vorab je Takt angelegt) enden dort
    const cut = p.beatAt(p.ctx.currentTime - 0.1)
    const pass = p.segments[p.segments.length - 1]?.pass
    const segs = p.segments.map((s) => (s.pass === pass ? { ...s, beatEnd: Math.min(s.beatEnd, Math.max(s.beatStart, cut)) } : s)).filter((s) => s.beatEnd > s.beatStart)
    if (!this.mic) { this.set({ countingIn: p.countingIn }); return }
    const frames = this.voicedFrames()
    this.analysis = analyzeRun(this.song, this.snap.voice, segs, frames, { frameDt: 1 / 60, toleranceCents: this.tol }, {}, this.snap.seq)
    const hits = this.analysis.notes.filter((n) => n.score.status === 'hit').length
    const active = this.analysis.drift.active
    const driftVoice = this.feedback === 'live' && active ? (this.song.voices.find((v) => v.id === active.toVoice)?.name ?? active.toVoice) : null
    const nears = this.analysis.notes.filter((n) => n.score.status === 'near').length
    this.set({ scored: this.analysis.notes.length, hits, nears, driftVoice, countingIn: p.countingIn })
  }

  /** Halbtöne, um die in der Originaltonart höher gesungen wird (sonst 0). */
  private originalKeyShift(): number {
    const a = this.serverAudio()
    return a && this.recSettings().originalKey && this.recSettings().source !== 'synth' ? (a.transpose ?? 0) : 0
  }

  /** Nach dem natürlichen Ende kurz auf die letzten Frames warten. */
  private finishSoon() {
    setTimeout(() => { if (this.snap.phase === 'running') this.stop() }, 300)
  }

  stop() {
    if (this.snap.phase !== 'running' || !this.song) return
    cancelAnimationFrame(this.raf)
    const p = this.player
    p?.stop(false)
    const segments = (p?.segments ?? []).filter((s) => s.beatEnd > s.beatStart)
    const song = this.song
    let result: ResultView
    const withMic = this.snap.micState === 'on'
    if (withMic) {
      const frames = this.voicedFrames()
      const analysis = analyzeRun(song, this.snap.voice, segments, frames, { frameDt: 1 / 60, toleranceCents: this.tol }, {}, this.snap.seq)
      const s = this.snap
      const dur = (Date.now() - this.startMs) / 1000
      const data = buildSession(song, {
        song_id: s.songId ?? '', voice: s.voice, started_at: this.startedAt, duration_s: dur, from_bar: s.fromBar, to_bar: s.toBar,
        stage: s.stage ?? undefined, feedback: this.feedback, device: 'Chor-PWA', tempo_bpm: s.bpm, tolerance_cents: this.tol,
      }, segments, analysis)
      const voiced = (data.hit ?? 0) + (data.near ?? 0) + (data.octave ?? 0) + (data.wrong ?? 0)
      const ok = (data.notes_scored ?? 0) > 0 && voiced > 0 && dur >= 3
      result = {
        session: data, saved: ok, analysis, segments, weakest: weakestBars(data.per_bar ?? []),
        hitRatio: data.notes_scored ? (data.hit ?? 0) / data.notes_scored : null, seq: this.snap.seq,
        reason: ok ? undefined : 'Es wurden keine gesungenen Töne erkannt – die Sitzung wird nicht gespeichert.',
      }
      if (ok) {
        const end = p?.ctx.currentTime ?? this.traceOrigin
        const tr = buildTrace(frames, this.traceOrigin, end)
        if (tr) data.trace = tr
        const st = buildSeqTimes(segments, this.snap.seq, this.barLength, this.traceOrigin)
        if (st.seq_times.length) { data.seq_times = st.seq_times; data.seq_bars = st.seq_bars }
      }
      if (ok && s.songId) {
        const before = this.sessionSource?.() ?? []
        const set = this.toleranceSetting()
        const oldT = toleranceFor(before, s.songId, set)
        const newT = toleranceFor([...before, data], s.songId, set)
        if (newT < oldT) result.promotedTo = newT
        this.onSession?.(data, s.songId)
      }
    } else {
      result = { session: null, saved: false, analysis: { notes: [], drift: { verdicts: [], segments: [], active: null }, observations: [] }, segments, weakest: [], hitRatio: null, seq: this.snap.seq, reason: 'Ohne Mikrofon wird nichts ausgewertet.' }
    }
    this.mic?.close(); this.mic = null
    this.analysis = result.analysis
    this.set({ phase: 'result', result, driftVoice: null, countingIn: false })
  }

  closeResult() { this.set({ phase: 'idle', result: null }); this.analysis = null }

  // --- Live-Daten für die Anzeige ---
  /** Sungene Linie (geglättet) mit Zeit im Takt des Spielers. */
  get frames(): VoicedFrame[] { return this.smoothed }
  private lineCache: { src: VoicedFrame[]; n: number; out: ReturnType<typeof resampleLine> } | null = null
  /** Anzeige-Linie: Lücken bis 150 ms überbrückt, zeitproportional abgetastet; `brk` = Stift absetzen. */
  get lineFrames(): ReturnType<typeof resampleLine> {
    const f = this.smoothed
    if (this.lineCache?.src === f && this.lineCache.n === f.length) return this.lineCache.out
    const out = resampleLine(f.slice(-1200))
    this.lineCache = { src: f, n: f.length, out }
    return out
  }
  get feedbackMode() { return this.feedback }

  // --- Latenzmessung ---
  /** Spielt vier Klicks und misst, wann das Mikrofon sie hört (nur wenn der Ton den Mikrofon erreicht, z. B. über Lautsprecher). Ergebnis in Sekunden oder null. */
  async measureLatency(): Promise<number | null> {
    if (this.snap.phase === 'running') return null
    if (!this.song) return null
    this.set({ calibrating: true })
    const player = this.ensurePlayer()
    await player.ctx.resume()
    let mic: Mic | null = null
    try { mic = await Mic.open(player.ctx) } catch { this.set({ calibrating: false }); return null }
    const t0 = player.ctx.currentTime + 0.6
    const clicks = [0, 1, 2, 3].map((i) => t0 + i * 0.9)
    for (const c of clicks) player.click(c, 1800, 1)
    const levels: { t: number; rms: number }[] = []
    await new Promise<void>((resolve) => {
      const step = () => {
        levels.push({ t: player.ctx.currentTime, rms: mic.read().rms })
        if (player.ctx.currentTime < clicks[3] + 0.7) requestAnimationFrame(step); else resolve()
      }
      step()
    })
    mic.close()
    this.set({ calibrating: false })
    const base = Math.min(...levels.slice(0, 20).map((l) => l.rms)) || 0
    return estimateLatency(clicks, levels, { threshold: Math.max(0.02, base * 4) })
  }

  /** Von der Oberfläche gerufen: kennt die API-Latenz (Ein- + Ausgang), um den Regler zu setzen. */
  get apiLatency(): number {
    const c = this.ctx
    return c ? (c.baseLatency || 0) + (c.outputLatency || c.baseLatency || 0) : 0
  }
  get barLength() { return this.song ? beatsPerBar(this.song.time_signature) : 4 }
}

export const practice = new Practice()
export function usePractice(): PracticeSnapshot {
  return useSyncExternalStore(practice.subscribe, practice.getSnapshot)
}

/** SHA-256 als Hex (leer, wenn der Browser crypto.subtle nicht anbietet, z. B. ohne sicheren Kontext). */
async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  try {
    if (!globalThis.crypto?.subtle) return ''
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
    return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('')
  } catch { return '' }
}
export { sha256Hex }
