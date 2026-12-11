// Tonhöhen-Rohdaten → bereinigte Folge: Bereichs- und Klarheitsfilter, Median-Glättung.
import { hzToMidi, midiToHz } from '../music/timeline'

export interface PitchFrame { t: number; hz: number; clarity: number }
export interface VoicedFrame { t: number; midi: number }

/** `holdClarity`: einmal erkannt, bleibt ein Ton auch bei etwas geringerer Klarheit erhalten (Hysterese; Standard 0,8 · minClarity). */
export interface FrameFilter { minHz: number; maxHz: number; minClarity: number; holdClarity?: number }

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
  const hold = f.holdClarity ?? f.minClarity * 0.8
  let on = false
  for (const fr of frames) {
    const inRange = Number.isFinite(fr.hz) && fr.hz >= f.minHz && fr.hz <= f.maxHz
    if (!inRange || fr.clarity < (on ? hold : f.minClarity)) { on = false; continue }
    on = true
    out.push({ t: fr.t, midi: hzToMidi(fr.hz) })
  }
  return out
}

/**
 * Oktavfehler korrigieren (tiefe Stimmen: der Detektor springt gern eine Oktave nach oben oder unten): Weicht ein Frame um etwa
 * eine Oktave vom laufenden Median der letzten Töne ab, wird er zurückgesetzt. Hält die Abweichung `adopt` Frames in Folge an, ist es ein echter
 * Sprung und die Oktave gilt ab dort (die zurückgehaltenen Frames bleiben bei der neuen Lage).
 */
export function fixOctaves(frames: VoicedFrame[], opts: { window?: number; adopt?: number; maxGap?: number } = {}): VoicedFrame[] {
  const win = opts.window ?? 9
  const adopt = opts.adopt ?? 5
  const maxGap = opts.maxGap ?? 0.3
  const out: VoicedFrame[] = []
  const recent: number[] = []
  let pending: VoicedFrame[] = []
  let lastT = -Infinity
  for (const f of frames) {
    if (f.t - lastT > maxGap) { recent.length = 0; pending = [] }
    lastT = f.t
    const ref = recent.length >= 3 ? median(recent) : null
    const shift = ref === null ? 0 : Math.round((f.midi - ref) / 12)
    const off = ref !== null && shift !== 0 && Math.abs(f.midi - ref - 12 * shift) <= 1.5 && Math.abs(shift) === 1
    if (!off) {
      pending = []
      out.push(f)
      recent.push(f.midi); if (recent.length > win) recent.shift()
      continue
    }
    pending.push(f)
    if (pending.length >= adopt) { // echter Sprung: neue Lage übernehmen
      for (const q of pending) { out.push(q); recent.push(q.midi); if (recent.length > win) recent.shift() }
      pending = []
    } else {
      out.push({ t: f.t, midi: f.midi - 12 * shift })
    }
  }
  return out
}

/**
 * Anzeige-Linie: Lücken bis `maxGap` Sekunden werden überbrückt, die Punkte liegen in gleichen Zeitabständen (`step`), und zwischen
 * den Messpunkten wird zeitproportional interpoliert (keine Treppen). Größere Lücken bleiben offen (`brk` = Stift absetzen).
 */
export function resampleLine(frames: VoicedFrame[], step = 1 / 60, maxGap = 0.15): (VoicedFrame & { brk?: boolean })[] {
  const out: (VoicedFrame & { brk?: boolean })[] = []
  for (let i = 0; i < frames.length; i++) {
    const a = frames[i]
    if (i === 0) { out.push({ ...a, brk: true }); continue }
    const prev = frames[i - 1]
    const gap = a.t - prev.t
    if (gap > maxGap) { out.push({ ...a, brk: true }); continue }
    const n = Math.floor(gap / step)
    for (let j = 1; j < n; j++) out.push({ t: prev.t + j * step, midi: prev.midi + ((a.midi - prev.midi) * (j * step)) / gap })
    out.push({ ...a })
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
