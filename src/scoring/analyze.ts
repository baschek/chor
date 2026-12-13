// Verbindet Zeitachse, Tonhöhen-Frames, Bewertung und Drift-Erkennung für einen Durchlauf (rein, testbar).
import type { SongData, DriftEntry, PerBarEntry, SessionData } from '../data/types'
import { beatToBarBeat, beatsPerBar, beatsToSeconds, buildVoiceNotes, soundingAt, type TNote } from '../music/timeline'
import { detectDrift, type DriftObservation, type DriftOptions, type DriftResult, type DriftSegment } from './drift'
import type { VoicedFrame } from './pitch-track'
import { scoreNote, type NoteScore, type NoteStatus, type ScoreOptions } from './score'

/** Ein Stück Wiedergabe: ab `ctxStart` (AudioContext-Zeit) läuft der Liedschlag `beatStart` bis `beatEnd` bei `bpm`. */
export interface RunSegment {
  ctxStart: number
  beatStart: number
  beatEnd: number
  bpm: number
  /** Nummer des Durchlaufs (Schleife); Tempowechsel mitten im Durchlauf teilen ihn in mehrere Segmente */
  pass: number
}

/** Teilfolge der (nach Zeit sortierten) Frames mit from ≤ t ≤ to, per Binärsuche. */
export function sliceFrames(frames: VoicedFrame[], from: number, to: number): VoicedFrame[] {
  let lo = 0
  let hi = frames.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (frames[m].t < from) lo = m + 1; else hi = m }
  const start = lo
  hi = frames.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (frames[m].t <= to) lo = m + 1; else hi = m }
  return frames.slice(start, lo)
}

export const segCtx = (seg: RunSegment, beat: number) => seg.ctxStart + beatsToSeconds(beat - seg.beatStart, seg.bpm)
export const segBeat = (seg: RunSegment, ctx: number) => seg.beatStart + ((ctx - seg.ctxStart) * seg.bpm) / 60

export interface ScoredNote {
  note: TNote
  bar: number
  beat: number
  score: NoteScore
  segment: number
  /** Folgetakt (Index in der Spielfolge), in dem die Note beginnt, und Beginn in Folge-Schlägen */
  k: number
  vStart: number
}
export interface Analysis {
  notes: ScoredNote[]
  drift: DriftResult
  /** Drift-Beobachtungen in der Reihenfolge von `notes` (nur eigene Noten mit Tonhöhe) */
  observations: DriftObservation[]
}

/**
 * Bewertet alle Noten der eigenen Stimme, die in jedem Segment vollständig abgelaufen sind (Ende ≤ beatEnd).
 * Drift wird je Durchlauf (pass) getrennt erkannt.
 */
export function analyzeRun(song: SongData, own: string, segments: RunSegment[], frames: VoicedFrame[], so: ScoreOptions = {}, dopts: DriftOptions = {}, seq?: number[]): Analysis {
  const vn = buildVoiceNotes(song)
  const bpb = beatsPerBar(song.time_signature)
  const mine = (vn[own] ?? []).filter((n) => n.midi !== null && !n.clap)
  const byBar = new Map<number, TNote[]>()
  for (const n of mine) { const l = byBar.get(n.bar); if (l) l.push(n); else byBar.set(n.bar, [n]) }
  const barAt = (k: number): number | undefined => (seq ? seq[k] : k < song.bars ? k + 1 : undefined)
  const scored: ScoredNote[] = []
  const observations: DriftObservation[] = []
  const passes = new Map<number, { obs: DriftObservation[]; global: number[] }>()

  // Segmente je Takt (Tempokarte) oder je Tempowechsel: lückenlos aneinander anschließende Segmente eines Durchlaufs bilden eine Kette,
  // damit Noten über die Grenze hinweg bewertet werden (sie gehören zum Segment, in dem sie beginnen).
  const chainEnd = (si: number) => {
    let j = si
    while (j + 1 < segments.length && segments[j + 1].pass === segments[j].pass && Math.abs(segments[j + 1].beatStart - segments[j].beatEnd) < 1e-6) j++
    return j
  }
  const ctxIn = (si: number, last: number, beat: number) => {
    for (let j = si; j < last; j++) if (beat <= segments[j].beatEnd + 1e-6) return segCtx(segments[j], beat)
    return segCtx(segments[last], beat)
  }
  segments.forEach((seg, si) => {
    const last = chainEnd(si)
    const limit = segments[last].beatEnd
    const kFirst = Math.max(0, Math.floor(seg.beatStart / bpb + 1e-9))
    const kLast = Math.ceil(seg.beatEnd / bpb - 1e-9) - 1
    const kLimit = Math.ceil(limit / bpb - 1e-9) - 1
    for (let k = kFirst; k <= kLast; k++) {
      const bar = barAt(k)
      const list = bar === undefined ? undefined : byBar.get(bar)
      if (!list) continue
      let cont = 1
      while (k + cont <= kLimit && barAt(k + cont) === (bar as number) + cont) cont++
      const b0 = ((bar as number) - 1) * bpb
      for (const n of list) {
        const vStart = k * bpb + (n.start - b0)
        const vDur = Math.min(n.dur, b0 + cont * bpb - n.start)
        if (vStart < seg.beatStart - 1e-6 || vStart >= seg.beatEnd - 1e-6 || vStart + vDur > limit + 1e-6) continue
        const s = segCtx(seg, vStart)
        const e = ctxIn(si, last, vStart + vDur)
        const sc = scoreNote(n.midi as number, s, e, sliceFrames(frames, s, e), so)
        const mid = n.start + n.dur / 2
        const voices: Record<string, number[]> = {}
        for (const v of song.voices) if (v.id !== own) { const m = soundingAt(vn[v.id] ?? [], mid); if (m.length) voices[v.id] = m }
        const bb = { bar: n.bar, beat: n.beat }
        scored.push({ note: n, ...bb, score: sc, segment: si, k, vStart })
        const ob: DriftObservation = { index: 0, bar: n.bar, beat: n.beat, startBeat: vStart, dur: vDur, sungMidi: sc.sungMidi, own: [n.midi as number], voices }
        observations.push(ob)
        const p = passes.get(seg.pass) ?? { obs: [], global: [] }
        ob.index = p.obs.length
        p.obs.push(ob)
        p.global.push(observations.length - 1)
        passes.set(seg.pass, p)
      }
    }
  })
  const verdicts: DriftResult['verdicts'] = new Array(observations.length)
  const dsegs: DriftSegment[] = []
  let active: DriftSegment | null = null
  const lastPass = Math.max(-1, ...passes.keys())
  for (const [pass, p] of passes) {
    const r = detectDrift(p.obs, dopts)
    r.verdicts.forEach((v, i) => { verdicts[p.global[i]] = v })
    for (const d of r.segments) dsegs.push({ ...d, startIndex: p.global[d.startIndex], endIndex: p.global[d.endIndex] })
    if (pass === lastPass && r.active) active = { ...r.active, startIndex: p.global[r.active.startIndex], endIndex: p.global[r.active.endIndex] }
  }
  const merged: DriftResult = { verdicts, segments: dsegs, active }
  return { notes: scored, drift: merged, observations }
}

export interface SessionMeta {
  song_id: string
  voice: string
  started_at: string
  duration_s: number
  from_bar?: number
  to_bar?: number
  stage?: number
  feedback?: SessionData['feedback']
  device?: string
  /** Übungstempo (bpm); fehlt es, gilt das größte Segment-Tempo */
  tempo_bpm?: number
  /** Toleranz in Cent, mit der gewertet wurde */
  tolerance_cents?: number
}

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d
const MAX_DRIFT = 500

/** Fasst Segmente und Analyse zu einem `session`-Dokument nach Vertrag zusammen. */
export function buildSession(song: SongData, meta: SessionMeta, segments: RunSegment[], a: Analysis): SessionData {
  const count: Record<NoteStatus, number> = { hit: 0, near: 0, octave: 0, wrong: 0, missed: 0 }
  const bars = new Map<number, { n: number; hit: number; drifts: number }>()
  for (const s of a.notes) {
    count[s.score.status]++
    const b = bars.get(s.bar) ?? { n: 0, hit: 0, drifts: 0 }
    b.n++
    if (s.score.status === 'hit') b.hit++
    bars.set(s.bar, b)
  }
  const drift: DriftEntry[] = a.drift.segments.slice(0, MAX_DRIFT).map((d) => {
    const bpm = segments[a.notes[d.startIndex]?.segment ?? 0]?.bpm ?? segments[0]?.bpm ?? song.tempo_bpm
    return { bar: d.bar, beat: round(d.beat, 2), to_voice: d.toVoice, seconds: round(beatsToSeconds(d.endBeat - d.startBeat, bpm), 1) }
  })
  for (const d of a.drift.segments) for (let i = d.startIndex; i <= d.endIndex; i++) {
    const o = a.observations[i]
    const b = o && bars.get(o.bar)
    if (b && a.drift.verdicts[i]?.kind === 'voice') b.drifts++
  }
  const per_bar: PerBarEntry[] = [...bars.entries()].sort((x, y) => x[0] - y[0]).slice(0, 1000).map(([bar, b]) => ({ bar, hit_ratio: round(b.hit / b.n, 2), drifts: b.drifts }))
  const passes = new Set(segments.map((s) => s.pass)).size
  const data: SessionData = {
    song_id: meta.song_id, voice: meta.voice, started_at: meta.started_at, duration_s: Math.max(1, Math.round(meta.duration_s)),
    tempo_bpm: round(Math.max(1, meta.tempo_bpm ?? Math.max(...segments.map((s) => s.bpm))), 1),
    runs: passes, notes_scored: a.notes.length, hit: count.hit, near: count.near, octave: count.octave, wrong: count.wrong, missed: count.missed,
    drift, per_bar,
  }
  if (meta.from_bar !== undefined) data.from_bar = meta.from_bar
  if (meta.to_bar !== undefined) data.to_bar = meta.to_bar
  if (meta.stage !== undefined) data.stage = meta.stage
  if (meta.feedback) data.feedback = meta.feedback
  if (meta.device) data.device = meta.device
  if (meta.tolerance_cents !== undefined) data.tolerance_cents = meta.tolerance_cents
  return data
}

export interface Weakest { bar: number; hit_ratio: number; drifts: number }
/** Die schwächsten Takte (niedrigste Trefferquote, bei Gleichstand mehr Drift zuerst). */
export function weakestBars(perBar: PerBarEntry[], n = 3): Weakest[] {
  return [...perBar].filter((b) => b.hit_ratio < 1).sort((a, b) => a.hit_ratio - b.hit_ratio || b.drifts - a.drifts || a.bar - b.bar).slice(0, n)
}
export function hitRatio(s: Pick<SessionData, 'notes_scored' | 'hit'>): number | null {
  return s.notes_scored ? (s.hit ?? 0) / s.notes_scored : null
}
export { beatToBarBeat }
export type { DriftSegment }
