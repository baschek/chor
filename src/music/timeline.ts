// Zeitachse eines Liedes: Takte/Schläge (Viertelnoten) → Sekunden, Tie-Zusammenfassung, Abschnitte.
// Alle Positionen sind „absolute Schläge“ in Viertelnoten ab Taktanfang von Takt 1 (Takt 1, Schlag 0 = 0).
import type { NoteData, SongData } from '../data/types'

export interface TNote {
  voice: string
  /** absoluter Start in Viertelnoten */
  start: number
  dur: number
  midi: number | null
  bar: number
  beat: number
  clap: boolean
  uncertain: boolean
}

export function parseTimeSignature(ts: string | undefined): { num: number; den: number } {
  const m = /^(\d{1,2})\/(2|4|8)$/.exec((ts ?? '4/4').trim())
  if (!m) return { num: 4, den: 4 }
  const num = Number(m[1])
  return num >= 1 && num <= 12 ? { num, den: Number(m[2]) } : { num: 4, den: 4 }
}
/** Länge eines Takts in Viertelnoten (6/8 = 3, 3/4 = 3, 4/4 = 4). */
export function beatsPerBar(ts: string | undefined): number {
  const { num, den } = parseTimeSignature(ts)
  return (num * 4) / den
}
export const barStartBeat = (song: Pick<SongData, 'time_signature'>, bar: number) => (bar - 1) * beatsPerBar(song.time_signature)
export const songLengthBeats = (song: Pick<SongData, 'time_signature' | 'bars'>) => song.bars * beatsPerBar(song.time_signature)
export const beatsToSeconds = (beats: number, bpm: number) => (beats * 60) / bpm
export const secondsToBeats = (sec: number, bpm: number) => (sec * bpm) / 60
/** Sekunden ab Liedanfang für Takt/Schlag bei gegebenem Tempo (Viertel pro Minute). */
export function barBeatToSeconds(song: Pick<SongData, 'time_signature'>, bar: number, beat: number, bpm: number): number {
  return beatsToSeconds(barStartBeat(song, bar) + beat, bpm)
}
/** Takt (1-basiert) und Schlag im Takt für eine absolute Position. */
export function beatToBarBeat(song: Pick<SongData, 'time_signature'>, absBeat: number): { bar: number; beat: number } {
  const bpb = beatsPerBar(song.time_signature)
  const bar = Math.floor(absBeat / bpb + 1e-9) + 1
  return { bar, beat: absBeat - (bar - 1) * bpb }
}

const EPS = 1e-6

/**
 * Fasst gebundene Noten zusammen: Eine Note mit `tie: true` wird mit der nächsten Note derselben Tonhöhe verbunden,
 * die genau an ihrem Ende beginnt (auch über den Taktstrich). Ohne passende Folgenote wird die Bindung ignoriert.
 */
export function mergeTies(voice: string, notes: NoteData[], bpb: number): TNote[] {
  const items = notes.map((n) => ({
    n, start: (n.bar - 1) * bpb + n.beat, dur: n.dur, used: false, tie: !!n.tie,
  }))
  items.sort((a, b) => a.start - b.start)
  const out: TNote[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.used) continue
    let dur = it.dur
    let tie = it.tie
    while (tie && it.n.midi !== null) {
      const end = it.start + dur
      const next = items.find((x, j) => j > i && !x.used && x.n.midi === it.n.midi && Math.abs(x.start - end) < EPS)
      if (!next) break
      next.used = true
      dur += next.dur
      tie = next.tie
    }
    out.push({
      voice, start: it.start, dur, midi: it.n.midi ?? null, bar: it.n.bar, beat: it.n.beat,
      clap: it.n.midi === null || it.n.kind === 'clap', uncertain: !!it.n.uncertain,
    })
  }
  return out
}

/** Alle Stimmen eines Liedes mit zusammengefassten Bindungen, je Stimme nach Startzeit sortiert. */
export function buildVoiceNotes(song: SongData): Record<string, TNote[]> {
  const bpb = beatsPerBar(song.time_signature)
  const res: Record<string, TNote[]> = {}
  for (const v of song.voices) res[v.id] = mergeTies(v.id, song.notes?.[v.id] ?? [], bpb)
  return res
}

/** Sounding pitches of one voice at an absolute beat (chord = several). */
export function soundingAt(notes: TNote[], beat: number): number[] {
  const res: number[] = []
  for (const n of notes) {
    if (n.midi === null) continue
    if (n.start - EPS <= beat && beat < n.start + n.dur - EPS) res.push(n.midi)
    else if (n.start > beat) break
  }
  return res
}

export interface SectionRange { mark: string; fromBar: number; toBar: number }
/** Abschnitte aus den Studierbuchstaben; der erste läuft ab Takt 1 (auch wenn A erst später steht, dann „Anfang“). */
export function sectionRanges(song: Pick<SongData, 'sections' | 'bars'>): SectionRange[] {
  const secs = [...(song.sections ?? [])].sort((a, b) => a.bar - b.bar)
  const out: SectionRange[] = []
  if (secs.length && secs[0].bar > 1) out.push({ mark: '–', fromBar: 1, toBar: secs[0].bar - 1 })
  secs.forEach((s, i) => {
    const next = secs[i + 1]
    out.push({ mark: s.mark, fromBar: s.bar, toBar: next ? next.bar - 1 : song.bars })
  })
  return out
}
export function sectionOfBar(song: Pick<SongData, 'sections' | 'bars'>, bar: number): string | null {
  const r = sectionRanges(song).find((s) => bar >= s.fromBar && bar <= s.toBar)
  return r ? r.mark : null
}

export function voiceRangeMidi(notes: TNote[]): { min: number; max: number } | null {
  const ms = notes.filter((n) => n.midi !== null).map((n) => n.midi as number)
  return ms.length ? { min: Math.min(...ms), max: Math.max(...ms) } : null
}
export function meanMidi(notes: TNote[]): number | null {
  const ms = notes.filter((n) => n.midi !== null).map((n) => n.midi as number)
  return ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null
}
export const midiToHz = (m: number) => 440 * 2 ** ((m - 69) / 12)
export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440)
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export const midiName = (m: number) => `${NAMES[((Math.round(m) % 12) + 12) % 12]}${Math.floor(Math.round(m) / 12) - 1}`
