// Gesungener Tonverlauf einer Sitzung für den Pi (Feld `trace`) sowie Startzeit und Takt je gespieltem Takt.
import type { TraceData } from '../data/types'
import type { RunSegment } from './analyze'
import type { VoicedFrame } from './pitch-track'

export const MAX_TRACE_VALUES = 15000

/** Frames → regelmäßiger Verlauf (Viertelton-gerundet, `null` = stimmlos). Zeiten in Sekunden ab `origin` (AudioContext-Zeit des Starts). */
export function buildTrace(frames: VoicedFrame[], origin: number, endT: number, opts: { dt?: number; maxGap?: number } = {}): TraceData | null {
  if (!frames.length) return null
  const maxGap = opts.maxGap ?? 0.06
  const total = Math.max(0, endT - origin)
  const dt = Math.max(opts.dt ?? 0.02, Math.ceil((total / MAX_TRACE_VALUES) * 1000) / 1000)
  const t0 = Math.max(0, frames[0].t - origin)
  const n = Math.min(MAX_TRACE_VALUES, Math.floor((Math.min(total, frames[frames.length - 1].t - origin) - t0) / dt) + 1)
  if (n < 1) return null
  const midi: (number | null)[] = []
  let j = 0
  for (let i = 0; i < n; i++) {
    const t = origin + t0 + i * dt
    while (j + 1 < frames.length && frames[j + 1].t <= t) j++
    const a = frames[j]
    const b = frames[j + 1]
    let v: number | null = null
    if (a && a.t <= t && t - a.t <= maxGap) {
      v = b && b.t - a.t <= maxGap * 2 && b.t > t ? a.midi + ((b.midi - a.midi) * (t - a.t)) / (b.t - a.t) : a.midi
    } else if (b && b.t > t && b.t - t <= maxGap) v = b.midi
    midi.push(v === null ? null : Math.round(v * 2) / 2)
  }
  while (midi.length && midi[midi.length - 1] === null) midi.pop()
  if (!midi.some((v) => v !== null)) return null
  return { dt: Math.round(dt * 1000) / 1000, t0: Math.round(t0 * 100) / 100, midi }
}

/** Startzeit (s ab `origin`) und gedruckter Takt je gespieltem Takt, über alle Segmente (Durchgänge, Tempowechsel). */
export function buildSeqTimes(segments: RunSegment[], seq: number[], bpb: number, origin: number, max = 1000): { seq_times: number[]; seq_bars: number[] } {
  const times: number[] = []
  const bars: number[] = []
  for (const s of segments) {
    const k0 = Math.floor(s.beatStart / bpb + 1e-9)
    const k1 = Math.ceil(s.beatEnd / bpb - 1e-9)
    for (let k = k0; k < k1; k++) {
      const beat = Math.max(s.beatStart, k * bpb)
      if (seq[k] === undefined || times.length >= max) continue
      const prevBar = bars[bars.length - 1]
      const t = s.ctxStart + ((beat - s.beatStart) * 60) / s.bpm - origin
      if (k === k0 && s.beatStart % bpb > 1e-6 && prevBar === seq[k]) continue // Teilsegment nach Tempowechsel mitten im Takt
      times.push(Math.round(t * 100) / 100)
      bars.push(seq[k])
    }
  }
  return { seq_times: times, seq_bars: bars }
}
