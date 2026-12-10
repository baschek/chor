// Wiedergabe: Web Audio mit Vorausplanung (Lookahead-Scheduler), Mixer je Stimme, Metronom, Einzählen, Schleife, Tempowechsel.
// Wiederholungen aus `structure` werden in v1 ignoriert: das Lied wird linear von Takt 1 bis zum letzten Takt gespielt.
import type { SongData } from '../data/types'
import { beatsPerBar, beatsToSeconds, buildVoiceNotes, meanMidi, midiToHz, songLengthBeats, type TNote } from '../music/timeline'
import type { RunSegment } from '../scoring/analyze'
import { timbreFor, type Timbre } from './timbres'

export type MetronomeMode = 'off' | 'all' | 'backbeat'

export interface PlayEvent {
  beat: number
  kind: 'note' | 'click' | 'clap'
  voice?: string
  dur?: number
  midi?: number
  accent?: boolean
}

export interface PlayConfig {
  fromBar: number
  toBar: number
  loop: boolean
  countIn: boolean
  metronome: MetronomeMode
}

/** Ereignisse für einen Durchlauf von `fromBeat` bis `toBeat` (ohne Einzählen), nach Zeit sortiert. */
export function buildEvents(song: SongData, voiceNotes: Record<string, TNote[]>, fromBeat: number, toBeat: number, metronome: MetronomeMode, bpb: number): PlayEvent[] {
  const ev: PlayEvent[] = []
  for (const [voice, notes] of Object.entries(voiceNotes)) {
    for (const n of notes) {
      if (n.start < fromBeat - 1e-6 || n.start >= toBeat - 1e-6) continue
      if (n.clap || n.midi === null) ev.push({ beat: n.start, kind: 'clap', voice })
      else ev.push({ beat: n.start, kind: 'note', voice, dur: Math.min(n.dur, toBeat - n.start), midi: n.midi })
    }
  }
  if (metronome !== 'off') {
    const step = 1
    for (let b = Math.ceil(fromBeat - 1e-6) + 0; b < toBeat - 1e-6; b += step) {
      const inBar = ((b % bpb) + bpb) % bpb
      if (metronome === 'backbeat' && !(Math.round(inBar) % 2 === 1)) continue // Schläge 2 und 4 (0-basiert 1 und 3)
      ev.push({ beat: b, kind: 'click', accent: inBar < 1e-6 })
    }
  }
  void song
  return ev.sort((a, b) => a.beat - b.beat)
}
export function countInEvents(fromBeat: number, bpb: number): PlayEvent[] {
  const n = Math.max(1, Math.round(bpb))
  return Array.from({ length: n }, (_, i) => ({ beat: fromBeat - n + i, kind: 'click' as const, accent: i === 0 }))
}

interface VoiceChannel { gain: GainNode; pan: StereoPannerNode; timbre: Timbre; wave: PeriodicWave; vol: number; mute: boolean; solo: boolean; panValue: number }
interface Scheduled { at: number; stop: (when: number) => void }

export interface PlayerState {
  playing: boolean
  /** Position als Liedschlag (absolute Viertel), nur sinnvoll während `playing` */
  beat: number
  countingIn: boolean
}

export class Player {
  readonly ctx: AudioContext
  private master: GainNode
  private channels = new Map<string, VoiceChannel>()
  private song: SongData
  private voiceNotes: Record<string, TNote[]>
  private bpb: number
  private timer: ReturnType<typeof setInterval> | null = null
  private scheduled: Scheduled[] = []
  private events: PlayEvent[] = []
  private idx = 0
  private anchor = { ctx: 0, beat: 0 }
  private passEnd = 0
  private passStart = 0
  private cfg: PlayConfig = { fromBar: 1, toBar: 1, loop: false, countIn: false, metronome: 'off' }
  private _bpm = 100
  private pass = 0
  segments: RunSegment[] = []
  playing = false
  countingIn = false
  clickVolume = 0.5
  onEnd?: () => void

  constructor(ctx: AudioContext, song: SongData) {
    this.ctx = ctx
    this.song = song
    this.voiceNotes = buildVoiceNotes(song)
    this.bpb = beatsPerBar(song.time_signature)
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -14; comp.ratio.value = 4
    this.master = ctx.createGain()
    this.master.gain.value = 0.8
    this.master.connect(comp).connect(ctx.destination)
    this.buildChannels()
  }

  private buildChannels() {
    const ranked = this.song.voices.map((v) => ({ id: v.id, m: meanMidi(this.voiceNotes[v.id] ?? []) ?? 0 })).sort((a, b) => b.m - a.m)
    for (const v of this.song.voices) {
      const rank = ranked.findIndex((r) => r.id === v.id)
      const timbre = timbreFor(v.id, rank, ranked.length)
      const real = new Float32Array(timbre.harmonics.length + 1)
      const imag = new Float32Array(timbre.harmonics.length + 1)
      timbre.harmonics.forEach((a, i) => { imag[i + 1] = a })
      const wave = this.ctx.createPeriodicWave(real, imag)
      const gain = this.ctx.createGain()
      const pan = this.ctx.createStereoPanner()
      gain.connect(pan).connect(this.master)
      this.channels.set(v.id, { gain, pan, timbre, wave, vol: 0.7, mute: false, solo: false, panValue: 0 })
    }
    this.applyGains()
  }

  // --- Mixer ---
  setVoice(id: string, p: Partial<{ vol: number; mute: boolean; solo: boolean; pan: number }>) {
    const c = this.channels.get(id)
    if (!c) return
    if (p.vol !== undefined) c.vol = p.vol
    if (p.mute !== undefined) c.mute = p.mute
    if (p.solo !== undefined) c.solo = p.solo
    if (p.pan !== undefined) { c.panValue = p.pan; c.pan.pan.setTargetAtTime(p.pan, this.ctx.currentTime, 0.02) }
    this.applyGains()
  }
  private applyGains() {
    const anySolo = [...this.channels.values()].some((c) => c.solo)
    for (const c of this.channels.values()) {
      const audible = anySolo ? c.solo : !c.mute
      c.gain.gain.setTargetAtTime(audible ? c.vol : 0, this.ctx.currentTime, 0.015)
    }
  }

  // --- Tempo und Zeitachse ---
  get bpm() { return this._bpm }
  /** Liedschlag zur AudioContext-Zeit (während der Wiedergabe). */
  beatAt(ctxTime: number) { return this.anchor.beat + ((ctxTime - this.anchor.ctx) * this._bpm) / 60 }
  ctxAt(beat: number) { return this.anchor.ctx + beatsToSeconds(beat - this.anchor.beat, this._bpm) }
  get currentBeat() { return this.beatAt(this.ctx.currentTime) }
  get range() { return { from: this.passStart, to: this.passEnd } }

  setBpm(bpm: number) {
    if (!this.playing) { this._bpm = bpm; return }
    const now = this.ctx.currentTime + 0.04
    const beat = this.beatAt(now)
    this.cancelFuture(now)
    const counting = beat < this.passStart
    if (!counting) this.closeSegment(beat)
    this._bpm = bpm
    this.anchor = { ctx: now, beat }
    this.idx = this.events.findIndex((e) => e.beat >= beat - 1e-6)
    if (this.idx < 0) this.idx = this.events.length
    if (counting) { // noch im Einzählen: erstes Segment neu verankern
      const first = this.segments[this.segments.length - 1]
      if (first) { first.ctxStart = this.ctxAt(this.passStart); first.bpm = bpm }
    } else {
      this.segments.push({ ctxStart: now, beatStart: beat, beatEnd: this.passEnd, bpm, pass: this.pass })
    }
  }

  private closeSegment(beat: number) {
    const s = this.segments[this.segments.length - 1]
    if (s) s.beatEnd = Math.min(s.beatEnd, Math.max(s.beatStart, beat))
  }

  // --- Start/Stop ---
  start(cfg: PlayConfig, bpm: number) {
    this.stop(false)
    void this.ctx.resume()
    this.cfg = cfg
    this._bpm = bpm
    this.passStart = (cfg.fromBar - 1) * this.bpb
    this.passEnd = cfg.toBar * this.bpb
    const end = songLengthBeats(this.song)
    this.passEnd = Math.min(this.passEnd, end)
    this.pass = 0
    this.segments = []
    this.playing = true
    const t0 = this.ctx.currentTime + 0.12
    const ci = cfg.countIn ? countInEvents(this.passStart, this.bpb) : []
    this.countingIn = ci.length > 0
    const first = ci.length ? this.passStart - ci.length : this.passStart
    this.anchor = { ctx: t0, beat: first }
    this.events = [...ci, ...buildEvents(this.song, this.voiceNotes, this.passStart, this.passEnd, cfg.metronome, this.bpb)]
    this.idx = 0
    this.segments.push({ ctxStart: this.ctxAt(this.passStart), beatStart: this.passStart, beatEnd: this.passEnd, bpm, pass: 0 })
    this.timer = setInterval(() => this.tick(), 25)
    this.tick()
  }

  stop(notify = true) {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.playing) {
      this.closeSegment(Math.min(this.passEnd, Math.max(this.passStart, this.currentBeat)))
      this.cancelFuture(this.ctx.currentTime, true)
    }
    this.playing = false
    this.countingIn = false
    if (notify) this.onEnd?.()
  }

  setMetronome(mode: MetronomeMode) {
    this.cfg = { ...this.cfg, metronome: mode }
    if (!this.playing) return
    // Ereignisse neu aufbauen ab der aktuellen Position
    const now = this.ctx.currentTime + 0.04
    const beat = this.beatAt(now)
    this.cancelFuture(now)
    this.events = buildEvents(this.song, this.voiceNotes, this.passStart, this.passEnd, mode, this.bpb)
    this.idx = this.events.findIndex((e) => e.beat >= beat - 1e-6)
    if (this.idx < 0) this.idx = this.events.length
    // Töne, die gerade klingen, bleiben; ab jetzt neu geplante Töne ersetzen die abgebrochenen
  }

  private cancelFuture(from: number, all = false) {
    for (const s of this.scheduled) if (all || s.at >= from) s.stop(from)
    this.scheduled = this.scheduled.filter((s) => !all && s.at < from)
  }

  private tick() {
    const now = this.ctx.currentTime
    this.scheduled = this.scheduled.filter((s) => s.at > now - 2)
    const horizon = now + 0.15
    if (this.countingIn && this.beatAt(now) >= this.passStart) this.countingIn = false
    for (;;) {
      while (this.idx < this.events.length && this.ctxAt(this.events[this.idx].beat) < horizon) {
        this.play(this.events[this.idx], Math.max(this.ctxAt(this.events[this.idx].beat), now))
        this.idx++
      }
      if (this.idx < this.events.length) break
      const endCtx = this.ctxAt(this.passEnd)
      if (endCtx >= horizon) break
      if (this.cfg.loop) {
        this.pass++
        this.anchor = { ctx: endCtx, beat: this.passStart }
        this.events = buildEvents(this.song, this.voiceNotes, this.passStart, this.passEnd, this.cfg.metronome, this.bpb)
        this.idx = 0
        this.segments.push({ ctxStart: endCtx, beatStart: this.passStart, beatEnd: this.passEnd, bpm: this._bpm, pass: this.pass })
      } else {
        if (now >= endCtx + 0.1) this.stop()
        break
      }
    }
  }

  // --- Klang ---
  private play(e: PlayEvent, when: number) {
    if (e.kind === 'click') return this.click(when, e.accent ? 1500 : 1000, e.accent ? 1 : 0.7)
    if (e.kind === 'clap') return this.click(when, 2200, 0.8)
    const ch = this.channels.get(e.voice as string)
    if (!ch || e.midi === undefined) return
    const t = ch.timbre
    const dur = Math.max(0.05, beatsToSeconds(e.dur ?? 1, this._bpm) * 0.97)
    const end = when + dur
    const osc = this.ctx.createOscillator()
    osc.setPeriodicWave(ch.wave)
    osc.frequency.value = midiToHz(e.midi)
    const env = this.ctx.createGain()
    const attack = Math.min(t.attack, dur / 3)
    const release = Math.min(t.release, dur / 3)
    env.gain.setValueAtTime(0, when)
    env.gain.linearRampToValueAtTime(t.trim * 0.5, when + attack)
    env.gain.setValueAtTime(t.trim * 0.5, Math.max(when + attack, end - release))
    env.gain.linearRampToValueAtTime(0, end)
    osc.connect(env).connect(ch.gain)
    let lfo: OscillatorNode | null = null
    if (t.vibratoHz > 0) {
      lfo = this.ctx.createOscillator()
      lfo.frequency.value = t.vibratoHz
      const depth = this.ctx.createGain()
      depth.gain.value = t.vibratoCents
      lfo.connect(depth).connect(osc.detune)
      lfo.start(when)
      lfo.stop(end + 0.05)
    }
    osc.start(when)
    osc.stop(end + 0.05)
    this.scheduled.push({
      at: when,
      stop: (w) => {
        try {
          env.gain.cancelScheduledValues(w)
          env.gain.setValueAtTime(env.gain.value, w)
          env.gain.linearRampToValueAtTime(0, w + 0.03)
          osc.stop(w + 0.04); lfo?.stop(w + 0.04)
        } catch { /* schon beendet */ }
      },
    })
  }

  /** Kurzer Klick (Metronom, Einzählen, Klatschen); läuft direkt auf dem Master, nicht über den Mixer. */
  click(when: number, freq: number, level: number) {
    const osc = this.ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.value = freq
    const g = this.ctx.createGain()
    const v = level * this.clickVolume
    g.gain.setValueAtTime(0, when)
    g.gain.linearRampToValueAtTime(v, when + 0.002)
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05)
    osc.connect(g).connect(this.master)
    osc.start(when)
    osc.stop(when + 0.06)
    this.scheduled.push({ at: when, stop: (w) => { try { osc.stop(w) } catch { /* egal */ } } })
  }

  dispose() {
    this.stop(false)
    for (const c of this.channels.values()) { c.gain.disconnect(); c.pan.disconnect() }
    this.master.disconnect()
  }
}
