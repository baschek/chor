// Tonhöhen-Rohdaten → bereinigte Folge: Bereichs- und Klarheitsfilter, Median-Glättung.
import { hzToMidi, midiToHz } from '../music/timeline'

export interface PitchFrame { t: number; hz: number; clarity: number }
export interface VoicedFrame { t: number; midi: number }

export interface FrameFilter { minHz: number; maxHz: number; minClarity: number }

/** Übliche Singbereiche (Hz) je Stimme inkl. Luft für Oktavfehler; Bass 70–350 Hz wie im Pflichtenheft. */
const RANGES: Record<string, [number, number]> = {
  B: [70, 350], T: [100, 520], A: [150, 800], M: [150, 800], S: [200, 1200],
}
export function rangeForVoice(voiceId: string, ownMidiRange?: { min: number; max: number } | null): { minHz: number; maxHz: number } {
  const known = RANGES[voiceId.toUpperCase()]
  if (known) return { minHz: known[0], maxHz: known[1] }
  if (ownMidiRange) return { minHz: midiToHz(ownMidiRange.min - 14), maxHz: midiToHz(ownMidiRange.max + 14) }
  return { minHz: 70, maxHz: 1200 }
}

export function filterFrames(frames: PitchFrame[], f: FrameFilter): VoicedFrame[] {
  const out: VoicedFrame[] = []
  for (const fr of frames) {
    if (!Number.isFinite(fr.hz) || fr.hz < f.minHz || fr.hz > f.maxHz || fr.clarity < f.minClarity) continue
    out.push({ t: fr.t, midi: hzToMidi(fr.hz) })
  }
  return out
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Zentrierte Median-Glättung über `size` Frames, nur Nachbarn näher als `maxGap` Sekunden (Pausen trennen). Entfernt Oktavsprünge einzelner Frames. */
export function medianSmooth(frames: VoicedFrame[], size = 5, maxGap = 0.12): VoicedFrame[] {
  const h = size >> 1
  return frames.map((f, i) => {
    const w: number[] = []
    for (let j = i; j >= 0 && i - j <= h && Math.abs(frames[j].t - f.t) <= maxGap * (i - j); j--) w.push(frames[j].midi)
    for (let j = i + 1; j < frames.length && j - i <= h && Math.abs(frames[j].t - f.t) <= maxGap * (j - i); j++) w.push(frames[j].midi)
    return { t: f.t, midi: median(w) }
  })
}

/** Zeit des Fenstermittelpunkts im Takt des Spielers (AudioContext-Zeit), nach Abzug der Latenzen. */
export function frameTime(p: { now: number; windowSamples: number; sampleRate: number; inputLatency: number; outputLatency: number; userOffset: number }): number {
  return p.now - p.windowSamples / 2 / p.sampleRate - p.inputLatency - p.outputLatency - p.userOffset
}

/** Latenz-Messung: Klickzeiten (AudioContext) und gemessene Pegel (RMS) → mittlere Verzögerung bis zum ersten Pegelanstieg. */
export function estimateLatency(clickTimes: number[], levels: { t: number; rms: number }[], opts: { threshold?: number; maxDelay?: number } = {}): number | null {
  const th = opts.threshold ?? 0.02
  const maxDelay = opts.maxDelay ?? 0.5
  const delays: number[] = []
  for (const c of clickTimes) {
    const hit = levels.find((l) => l.t >= c - 0.005 && l.t <= c + maxDelay && l.rms >= th)
    if (hit) delays.push(hit.t - c)
  }
  return delays.length >= Math.ceil(clickTimes.length / 2) ? median(delays) : null
}
