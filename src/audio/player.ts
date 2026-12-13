// Wiedergabe: Web Audio mit Vorausplanung (Lookahead-Scheduler), Mixer je Stimme, Metronom, Einzählen, Schleife, Tempowechsel.
// Wiederholungen aus `structure` werden in v1 ignoriert: das Lied wird linear von Takt 1 bis zum letzten Takt gespielt.
import type { SongData } from '../data/types'
import { beatsPerBar, beatsToSeconds, buildVoiceNotes, meanMidi, midiToHz, type TNote } from '../music/timeline'
import type { RunSegment } from '../scoring/analyze'
import type { PianoNote } from '../music/piano'
import { runBufferSlices, type RecRun, type RunBuffer } from './recording'
import { speedFor, type TempoMap } from './tempomap'
import { timbreFor, type Timbre } from './timbres'

export type MetronomeMode = 'off' | 'all' | 'backbeat'

export interface PlayEvent {
  beat: number
  kind: 'note' | 'click' | 'clap' | 'piano'
  /** Folgetakt, zu dem das Ereignis gehört (für Lücken der Aufnahme) */
  k?: number
  midis?: number[]
  vel?: number
  voice?: string
  dur?: number
  midi?: number
  accent?: boolean
}

export interface PlayConfig {
  /** Spielfolge der Fassung (gedruckte Takte in Spielreihenfolge); die Zeitachse des Players läuft in Folgetakten (Index · Takte pro Schlag) */
  sequence: number[]
  /** erster und letzter Folge-Index des Übungsbereichs (einschließlich) */
  k0: number
  k1: number
  loop: boolean
  countIn: boolean
  metronome: MetronomeMode
  /** Klavier-Begleitung (virtuelle Zeit wie die Folge), leer oder fehlend = keine */
  piano?: PianoNote[]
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
/**
 * Ereignisse für die Folgetakte k0…k1 der Spielfolge. Die Zeit ist „virtuell“: Folgetakt k beginnt bei k · bpb.
 * Noten, die über einen Sprung hinaus gebunden wären, werden am Taktende gekappt; springt die Folge in einen Takt, in dem
 * eine gebundene Note schon klingt, setzt sie dort neu an.
 */
export function buildSequenceEvents(voiceNotes: Record<string, TNote[]>, seq: number[], k0: number, k1: number, metronome: MetronomeMode, bpb: number): PlayEvent[] {
  const ev: PlayEvent[] = []
  for (let k = k0; k <= k1 && k < seq.length; k++) {
    const bar = seq[k]
    const b0 = (bar - 1) * bpb
    const v0 = k * bpb
    let cont = 1
    while (k + cont <= k1 && seq[k + cont] === bar + cont) cont++
    const maxEnd = b0 + cont * bpb
    const fresh = k === k0 || seq[k - 1] !== bar - 1
    for (const [voice, notes] of Object.entries(voiceNotes)) {
      for (const n of notes) {
        const inBar = n.start >= b0 - 1e-6 && n.start < b0 + bpb - 1e-6
        const tail = fresh && n.start < b0 - 1e-6 && n.start + n.dur > b0 + 1e-6
        if (!inBar && !tail) continue
        const start = inBar ? n.start : b0
        const beat = v0 + (start - b0)
        if (n.clap || n.midi === null) { if (inBar) ev.push({ beat, kind: 'clap', voice, k }); continue }
        ev.push({ beat, kind: 'note', voice, dur: Math.min(n.start + n.dur, maxEnd) - start, midi: n.midi, k })
      }
    }
  }
  if (metronome !== 'off') {
    const from = k0 * bpb
    const to = (k1 + 1) * bpb
    for (let b = from; b < to - 1e-6; b += 1) {
      const inBar = ((b % bpb) + bpb) % bpb
      if (metronome === 'backbeat' && !(Math.round(inBar) % 2 === 1)) continue
      ev.push({ beat: b, kind: 'click', accent: inBar < 1e-6 })
    }
  }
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

export interface RecPlan { runs: RecRun[]; raw: AudioBuffer; buffers: RunBuffer[]; /** Übungstempo, auf das die Puffer gedehnt sind */ bpm: number }

export class Player {
  readonly ctx: AudioContext
  private master: GainNode
  private synthBus: GainNode
  private recGain: GainNode
  private gapBus: GainNode
  private pianoBus: GainNode
  private gapKs = new Set<number>()
  /** Halbtöne, um die der Synthesizer nach oben geht (Originaltonart) */
  pitchOffset = 0
  private recPlan: RecPlan | null = null
  private recSources: AudioBufferSourceNode[] = []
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
  private cfg: PlayConfig = { sequence: [1], k0: 0, k1: 0, loop: false, countIn: false, metronome: 'off' }
  private _bpm = 100
  /** Tempokarte (Modus B): echte Taktzeiten der Aufnahme bei 100 %; null = starres Tempo */
  private map: TempoMap | null = null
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
    this.synthBus = ctx.createGain()
    this.synthBus.connect(this.master)
    this.recGain = ctx.createGain()
    this.recGain.gain.value = 0
    this.recGain.connect(this.master)
    this.gapBus = ctx.createGain()
    this.gapBus.gain.value = 0
    this.gapBus.connect(this.master)
    this.pianoBus = ctx.createGain()
    this.pianoBus.gain.value = 0.6
    this.pianoBus.connect(this.master)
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
      gain.connect(pan).connect(this.synthBus)
      this.channels.set(v.id, { gain, pan, timbre, wave, vol: 0.7, mute: false, solo: false, panValue: 0 })
    }
    this.applyGains()
  }

  // --- Eigene Aufnahme als Hintergrund ---
  /** Lautstärke von Synthesizer und Aufnahme (0 = aus); Klick und Metronom laufen unabhängig davon. */
  setSources(synth: number, rec: number) {
    // Mit Aufnahme ohne Synthesizer: Takte ohne Aufnahme (Lücken) spielt der Synthesizer trotzdem
    this.gapBus.gain.setTargetAtTime(rec > 0 && synth <= 0 ? 1 : 0, this.ctx.currentTime, 0.015)
    this.synthBus.gain.setTargetAtTime(synth, this.ctx.currentTime, 0.015)
    this.recGain.gain.setTargetAtTime(rec, this.ctx.currentTime, 0.015)
  }
  /** Folgetakte ohne Aufnahme. */
  setGaps(ks: number[]) { this.gapKs = new Set(ks) }
  setPianoVolume(v: number) { this.pianoBus.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015) }
  /** Aufnahme-Abschnitte, gedehnt auf `bpm`; null = keine Aufnahme. Passt `bpm` nicht zum Übungstempo, schweigt die Aufnahme bis zum nächsten Plan. */
  setRecording(plan: RecPlan | null) { this.recPlan = plan }
  get hasRecording() { return !!this.recPlan }
  /** Nach einem neuen Plan (z. B. nach Tempowechsel) die Aufnahme ab der aktuellen Stelle weiterspielen. */
  resumeRec() {
    if (!this.playing || !this.recPlan) return
    this.stopRec()
    this.scheduleRec(Math.max(this.passStart, this.beatAt(this.ctx.currentTime + 0.05)))
  }
  private stopRec() {
    const t = this.ctx.currentTime + 0.02
    for (const s of this.recSources) { try { s.stop(t) } catch { /* schon beendet */ } }
    this.recSources = []
  }
  private startRecSource(buf: AudioBuffer, when: number, offset: number, dur: number, rate: number) {
    const now = this.ctx.currentTime
    if (when < now) { const skip = (now - when) * rate; offset += skip; dur -= skip; when = now }
    if (dur <= 0.01 || offset >= buf.duration) return
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = rate
    src.connect(this.recGain)
    src.onended = () => { this.recSources = this.recSources.filter((x) => x !== src); src.disconnect() }
    src.start(when, offset, Math.min(dur, buf.duration - offset))
    this.recSources.push(src)
  }
  /** Plant die Aufnahme ab dem Liedschlag `fromBeat` aus den gedehnten Puffern (Tonhöhe bleibt, auch mitten im Abschnitt). */
  private scheduleRec(fromBeat: number) {
    const plan = this.recPlan
    if (!plan || Math.abs(plan.bpm - this._bpm) > 1e-6) return
    const elapsedOf = this.map ? (run: RecRun, v: number) => (this.sec(v) - this.sec(run.vStart)) / this.speed : undefined
    for (const sl of runBufferSlices(plan.buffers, fromBeat, this._bpm, elapsedOf)) this.startRecSource(sl.buffer, this.ctxAt(sl.atBeat) + sl.lead, sl.offset, sl.duration, sl.rate)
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
  /**
   * Tempokarte setzen (Modus B: Zeitachse folgt den echten Taktzeiten der Aufnahme) oder null (starres Tempo).
   * Nur wirksam, solange nicht gespielt wird; das Tempo der Wiedergabe ist dann `bpm / Liedtempo` mal die Kartenzeit.
   */
  setTempoMap(map: TempoMap | null) { if (!this.playing) this.map = map }
  get tempoMap() { return this.map }
  /** Tempofaktor gegenüber 100 % (nur mit Tempokarte). */
  private get speed() { return speedFor(this._bpm, this.song.tempo_bpm) }
  /** Kartenzeit (Sekunden bei 100 % ab Folgebeginn) zum Folge-Schlag; das Einzählen vor dem Bereich läuft im Tempo des ersten Takts. */
  private sec(v: number) {
    const m = this.map as TempoMap
    if (v >= this.passStart) return m.secOf(v)
    return m.secOf(this.passStart) - ((this.passStart - v) * m.barDur(Math.round(this.passStart / this.bpb))) / this.bpb
  }
  private beatOfSec(s: number) {
    const m = this.map as TempoMap
    const s0 = m.secOf(this.passStart)
    if (s >= s0) return m.beatOf(s)
    return this.passStart - ((s0 - s) * this.bpb) / m.barDur(Math.round(this.passStart / this.bpb))
  }
  /** Liedschlag zur AudioContext-Zeit (während der Wiedergabe). */
  beatAt(ctxTime: number) {
    if (!this.map) return this.anchor.beat + ((ctxTime - this.anchor.ctx) * this._bpm) / 60
    return this.beatOfSec(this.sec(this.anchor.beat) + (ctxTime - this.anchor.ctx) * this.speed)
  }
  ctxAt(beat: number) {
    if (!this.map) return this.anchor.ctx + beatsToSeconds(beat - this.anchor.beat, this._bpm)
    return this.anchor.ctx + (this.sec(beat) - this.sec(this.anchor.beat)) / this.speed
  }
  /** Dauer (s) eines Ereignisses, das bei `beat` beginnt und `dur` Schläge lang ist. */
  private secLen(beat: number, dur: number) { return this.map ? this.ctxAt(beat + dur) - this.ctxAt(beat) : beatsToSeconds(dur, this._bpm) }
  /** Segmente für die Auswertung von `from` bis `to`: mit Tempokarte eines je Folgetakt (dort ist die Zeitachse linear), sonst eines. */
  private segmentsFor(from: number, to: number): RunSegment[] {
    const pass = this.pass
    if (!this.map) return [{ ctxStart: this.ctxAt(from), beatStart: from, beatEnd: to, bpm: this._bpm, pass }]
    const out: RunSegment[] = []
    for (let k = Math.floor(from / this.bpb + 1e-9); k * this.bpb < to - 1e-9; k++) {
      const b0 = Math.max(from, k * this.bpb)
      const b1 = Math.min(to, (k + 1) * this.bpb)
      if (b1 <= b0 + 1e-9) continue
      const c0 = this.ctxAt(b0)
      out.push({ ctxStart: c0, beatStart: b0, beatEnd: b1, bpm: (60 * (b1 - b0)) / (this.ctxAt(b1) - c0), pass })
    }
    return out
  }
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
    if (this.recPlan) { this.stopRec(); this.scheduleRec(beat) } // passt der Plan nicht zum neuen Tempo, kommt er per setRecording + resumeRec
    if (counting) { // noch im Einzählen: Segmente des Durchlaufs neu verankern
      this.segments = this.segments.filter((s) => s.pass !== this.pass)
      this.segments.push(...this.segmentsFor(this.passStart, this.passEnd))
    } else {
      this.segments.push(...this.segmentsFor(beat, this.passEnd))
    }
  }

  /** Beendet die Segmente des laufenden Durchlaufs bei `beat`: spätere (je Takt vorab angelegte) entfallen, das laufende wird gekürzt. */
  private closeSegment(beat: number) {
    if (this.map) for (let l = this.segments[this.segments.length - 1]; l && l.pass === this.pass && l.beatStart >= beat - 1e-9; l = this.segments[this.segments.length - 1]) this.segments.pop()
    const s = this.segments[this.segments.length - 1]
    if (s && s.pass === this.pass) s.beatEnd = Math.min(s.beatEnd, Math.max(s.beatStart, beat))
  }

  // --- Start/Stop ---
  start(cfg: PlayConfig, bpm: number) {
    this.stop(false)
    void this.ctx.resume()
    this.cfg = cfg
    this._bpm = bpm
    this.passStart = cfg.k0 * this.bpb
    this.passEnd = (Math.min(cfg.k1, cfg.sequence.length - 1) + 1) * this.bpb
    this.pass = 0
    this.segments = []
    this.playing = true
    const t0 = this.ctx.currentTime + 0.12
    const ci = cfg.countIn ? countInEvents(this.passStart, this.bpb) : []
    this.countingIn = ci.length > 0
    const first = ci.length ? this.passStart - ci.length : this.passStart
    this.anchor = { ctx: t0, beat: first }
    this.events = [...ci, ...this.eventsFor(cfg.metronome)]
    this.idx = 0
    this.segments.push(...this.segmentsFor(this.passStart, this.passEnd))
    this.scheduleRec(this.passStart)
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
    this.stopRec()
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
    this.events = this.eventsFor(mode)
    this.idx = this.events.findIndex((e) => e.beat >= beat - 1e-6)
    if (this.idx < 0) this.idx = this.events.length
    // Töne, die gerade klingen, bleiben; ab jetzt neu geplante Töne ersetzen die abgebrochenen
  }

  private eventsFor(metronome: MetronomeMode): PlayEvent[] {
    const c = this.cfg
    const ev = buildSequenceEvents(this.voiceNotes, c.sequence, c.k0, c.k1, metronome, this.bpb)
    for (const n of c.piano ?? []) ev.push({ beat: n.beat, kind: 'piano', dur: n.dur, midis: n.midis, vel: n.vel })
    return c.piano?.length ? ev.sort((a, b) => a.beat - b.beat) : ev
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
        this.events = this.eventsFor(this.cfg.metronome)
        this.idx = 0
        this.scheduleRec(this.passStart)
        this.segments.push(...this.segmentsFor(this.passStart, this.passEnd))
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
    if (e.kind === 'piano') return this.pianoNote(e, when)
    const ch = this.channels.get(e.voice as string)
    if (!ch || e.midi === undefined) return
    const t = ch.timbre
    const dur = Math.max(0.05, this.secLen(e.beat, e.dur ?? 1) * 0.97)
    const end = when + dur
    const osc = this.ctx.createOscillator()
    osc.setPeriodicWave(ch.wave)
    osc.frequency.value = midiToHz(e.midi + this.pitchOffset)
    const env = this.ctx.createGain()
    const gap = e.k !== undefined && this.gapKs.has(e.k)
    const anySolo = [...this.channels.values()].some((c) => c.solo)
    const level = gap ? (anySolo ? (ch.solo ? ch.vol : 0) : ch.mute ? 0 : ch.vol) : 1
    const attack = Math.min(t.attack, dur / 3)
    const release = Math.min(t.release, dur / 3)
    env.gain.setValueAtTime(0, when)
    env.gain.linearRampToValueAtTime(t.trim * 0.5 * level, when + attack)
    env.gain.setValueAtTime(t.trim * 0.5 * level, Math.max(when + attack, end - release))
    env.gain.linearRampToValueAtTime(0, end)
    osc.connect(env).connect(gap ? this.gapBus : ch.gain)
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

  /** Klavierton: wenige Teiltöne, schneller Anschlag, abklingend (tiefe Töne klingen länger). */
  private pianoNote(e: PlayEvent, when: number) {
    const midis = e.midis ?? []
    if (!midis.length) return
    const dur = Math.max(0.1, this.secLen(e.beat, e.dur ?? 1))
    const peak = ((e.vel ?? 0.7) * 0.5) / Math.sqrt(midis.length)
    const oscs: OscillatorNode[] = []
    const gains: GainNode[] = []
    for (const m of midis) {
      const f = midiToHz(m)
      const decay = Math.min(dur + 0.15, 0.9 + Math.max(0, (72 - m) / 36) * 2.2)
      const env = this.ctx.createGain()
      env.gain.setValueAtTime(0, when)
      env.gain.linearRampToValueAtTime(peak, when + 0.006)
      env.gain.setTargetAtTime(0.0001, when + 0.006, decay / 4)
      const end = when + Math.max(decay, 0.2)
      env.connect(this.pianoBus)
      for (const [mult, amp] of [[1, 1], [2, 0.35], [3, 0.12]] as const) {
        const o = this.ctx.createOscillator()
        o.type = 'sine'
        o.frequency.value = f * mult
        const g = this.ctx.createGain()
        g.gain.value = amp
        o.connect(g).connect(env)
        o.start(when)
        o.stop(end + 0.2)
        oscs.push(o)
      }
      gains.push(env)
    }
    this.scheduled.push({ at: when, stop: (w) => { for (const g of gains) { try { g.gain.cancelScheduledValues(w); g.gain.setTargetAtTime(0.0001, w, 0.02) } catch { /* egal */ } } for (const o of oscs) { try { o.stop(w + 0.1) } catch { /* egal */ } } } })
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
    this.synthBus.disconnect()
    this.recGain.disconnect()
    this.gapBus.disconnect()
    this.pianoBus.disconnect()
  }
}
