// Übe-Steuerung: verbindet Player (Wiedergabe), Mikrofon (Tonhöhe), Auswertung und Sitzungsdokument.
// Ein einziges Objekt (`practice`), das die Oberfläche per useSyncExternalStore beobachtet; der Canvas liest die Live-Daten direkt.
import { useSyncExternalStore } from 'react'
import { Mic } from '../audio/mic'
import { Player, type MetronomeMode } from '../audio/player'
import type { FeedbackMode, SessionData, SongData, Stage } from '../data/types'
import { beatsPerBar, voiceRangeMidi, buildVoiceNotes } from '../music/timeline'
import { stageMix } from '../music/stages'
import { analyzeRun, buildSession, weakestBars, type Analysis, type RunSegment, type Weakest } from '../scoring/analyze'
import { estimateLatency, filterFrames, medianSmooth, rangeForVoice, type PitchFrame, type VoicedFrame } from '../scoring/pitch-track'
import { getSettings } from '../settings'

export const MIN_CLARITY = 0.9
export interface VoiceMix { vol: number; mute: boolean; solo: boolean; pan: number }

export interface ResultView {
  session: SessionData | null
  saved: boolean
  reason?: string
  weakest: Weakest[]
  analysis: Analysis
  segments: RunSegment[]
  hitRatio: number | null
}

export interface PracticeSnapshot {
  phase: 'idle' | 'running' | 'result'
  songId: string | null
  voice: string
  fromBar: number
  toBar: number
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
  countingIn: boolean
  result: ResultView | null
  calibrating: boolean
}

const INITIAL: PracticeSnapshot = {
  phase: 'idle', songId: null, voice: 'B', fromBar: 1, toBar: 1, loop: false, countIn: true, metronome: 'off', bpm: 100, stage: 1,
  mix: {}, micState: 'off', micError: null, driftVoice: null, scored: 0, hits: 0, countingIn: false, result: null, calibrating: false,
}

class Practice {
  snap: PracticeSnapshot = INITIAL
  private listeners = new Set<() => void>()
  song: SongData | null = null
  private ctx: AudioContext | null = null
  player: Player | null = null
  private mic: Mic | null = null
  private raw: PitchFrame[] = []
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
  onSession?: (d: SessionData, songId: string) => void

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
  }
  setMelody(melody: string | null) { this.melody = melody; if (this.snap.stage && this.snap.stage >= 5) this.applyStage(this.snap.stage) }
  setVoice(voice: string) { this.set({ voice }); if (this.snap.stage) this.applyStage(this.snap.stage) }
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
  }
  setRange(fromBar: number, toBar: number) {
    const bars = this.song?.bars ?? 1
    const f = Math.max(1, Math.min(bars, Math.round(fromBar)))
    const t = Math.max(f, Math.min(bars, Math.round(toBar)))
    this.set({ fromBar: f, toBar: t })
  }
  setOptions(p: Partial<Pick<PracticeSnapshot, 'loop' | 'countIn' | 'metronome'>>) {
    this.set(p)
    if (p.metronome !== undefined) this.player?.setMetronome(p.metronome)
  }
  setClickVolume(v: number) { if (this.player) this.player.clickVolume = v }

  // --- Start / Stop ---
  async start(feedback: FeedbackMode) {
    if (!this.song || this.snap.phase === 'running') return
    const st = getSettings()
    this.feedback = feedback
    const player = this.ensurePlayer()
    await player.ctx.resume()
    this.raw = []; this.voiced = []; this.smoothed = []; this.smoothedUpTo = 0; this.analysis = null
    this.mic?.close(); this.mic = null
    let micState: PracticeSnapshot['micState'] = 'off'
    let micError: string | null = null
    if (st.useMic) {
      try {
        this.mic = await Mic.open(player.ctx)
        this.mic.userOffset = st.offsetMs / 1000
        micState = 'on'
      } catch (e) {
        micState = 'error'
        micError = e instanceof Error && e.name === 'NotAllowedError' ? 'Mikrofon nicht erlaubt. Erlaube den Zugriff in der Adressleiste, sonst läuft nur die Wiedergabe.' : 'Mikrofon nicht verfügbar, es läuft nur die Wiedergabe.'
      }
    }
    this.startedAt = new Date().toISOString()
    this.startMs = Date.now()
    this.set({ phase: 'running', result: null, micState, micError, driftVoice: null, scored: 0, hits: 0 })
    const s = this.snap
    player.start({ fromBar: s.fromBar, toBar: s.toBar, loop: s.loop, countIn: s.countIn, metronome: s.metronome }, s.bpm)
    this.loop()
  }

  private loop = () => {
    if (this.snap.phase !== 'running') return
    if (this.mic) {
      const { frame } = this.mic.read()
      this.raw.push(frame)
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
    this.voiced = filterFrames(this.raw, { ...r, minClarity: MIN_CLARITY })
    const from = Math.max(0, this.smoothedUpTo - 4)
    const tail = medianSmooth(this.voiced.slice(from))
    this.smoothed = [...this.smoothed.slice(0, from), ...tail]
    this.smoothedUpTo = this.smoothed.length
    return this.smoothed
  }

  private liveAnalyze() {
    const p = this.player
    if (!p || !this.song) return
    const grace = 0.1 * p.bpm / 60 // 100 ms nach Notenende abwarten
    const segs = p.segments.map((s, i, a) => (i === a.length - 1 ? { ...s, beatEnd: Math.min(s.beatEnd, Math.max(s.beatStart, p.currentBeat - grace)) } : s))
    if (!this.mic) { this.set({ countingIn: p.countingIn }); return }
    const frames = this.voicedFrames()
    this.analysis = analyzeRun(this.song, this.snap.voice, segs, frames, { frameDt: 1 / 60 })
    const hits = this.analysis.notes.filter((n) => n.score.status === 'hit').length
    const active = this.analysis.drift.active
    const driftVoice = this.feedback === 'live' && active ? (this.song.voices.find((v) => v.id === active.toVoice)?.name ?? active.toVoice) : null
    this.set({ scored: this.analysis.notes.length, hits, driftVoice, countingIn: p.countingIn })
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
      const analysis = analyzeRun(song, this.snap.voice, segments, frames, { frameDt: 1 / 60 })
      const s = this.snap
      const dur = (Date.now() - this.startMs) / 1000
      const data = buildSession(song, {
        song_id: s.songId ?? '', voice: s.voice, started_at: this.startedAt, duration_s: dur, from_bar: s.fromBar, to_bar: s.toBar,
        stage: s.stage ?? undefined, feedback: this.feedback, device: 'Chor-PWA',
      }, segments, analysis)
      const voiced = (data.hit ?? 0) + (data.octave ?? 0) + (data.wrong ?? 0)
      const ok = (data.notes_scored ?? 0) > 0 && voiced > 0 && dur >= 3
      result = {
        session: data, saved: ok, analysis, segments, weakest: weakestBars(data.per_bar ?? []),
        hitRatio: data.notes_scored ? (data.hit ?? 0) / data.notes_scored : null,
        reason: ok ? undefined : 'Es wurden keine gesungenen Töne erkannt – die Sitzung wird nicht gespeichert.',
      }
      if (ok && s.songId) this.onSession?.(data, s.songId)
    } else {
      result = { session: null, saved: false, analysis: { notes: [], drift: { verdicts: [], segments: [], active: null }, observations: [] }, segments, weakest: [], hitRatio: null, reason: 'Ohne Mikrofon wird nichts ausgewertet.' }
    }
    this.mic?.close(); this.mic = null
    this.analysis = result.analysis
    this.set({ phase: 'result', result, driftVoice: null, countingIn: false })
  }

  closeResult() { this.set({ phase: 'idle', result: null }); this.analysis = null }

  // --- Live-Daten für die Anzeige ---
  /** Sungene Linie (geglättet) mit Zeit im Takt des Spielers. */
  get frames(): VoicedFrame[] { return this.smoothed }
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
