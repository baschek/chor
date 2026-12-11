// Klavier-Begleitung aus den Akkordsymbolen eines Liedes (wenn es keine Aufnahme gibt). Rein: Spielfolge + Akkorde → Ereignisse.
import type { SongData } from '../data/types'
import { parseChord, pianoPattern, type Chord } from './chords'

export interface PianoNote { beat: number; dur: number; midis: number[]; vel: number }

/** Akkord, der am Anfang des gedruckten Takts `bar` gilt: der letzte Akkord davor (in Notenreihenfolge). */
function chordBefore(song: SongData, bar: number): string | null {
  let best: { bar: number; beat: number; symbol: string } | null = null
  for (const c of song.chords ?? []) {
    if (c.bar > bar || (c.bar === bar && c.beat > 0)) continue
    if (!best || c.bar > best.bar || (c.bar === best.bar && c.beat >= best.beat)) best = c
  }
  return best?.symbol ?? null
}

/**
 * Klaviertöne für die Folgetakte k0…k1 (virtuelle Zeit: Folgetakt k beginnt bei k · bpb). Wechselt der Akkord im Takt,
 * endet der alte dort; ohne neues Symbol gilt der letzte Akkord weiter (auch über Sprünge in der Folge).
 */
export function buildPianoEvents(song: SongData, seq: number[], k0: number, k1: number, bpb: number): PianoNote[] {
  const out: PianoNote[] = []
  const byBar = new Map<number, { beat: number; symbol: string }[]>()
  for (const c of song.chords ?? []) { const l = byBar.get(c.bar); if (l) l.push(c); else byBar.set(c.bar, [c]) }
  for (const l of byBar.values()) l.sort((a, b) => a.beat - b.beat)
  let current: string | null = null
  for (let k = k0; k <= k1 && k < seq.length; k++) {
    const bar = seq[k]
    if (k === k0 || seq[k - 1] + 1 !== bar) current = chordBefore(song, bar)
    const here = (byBar.get(bar) ?? []).filter((c) => c.beat < bpb - 1e-6)
    const segs: { at: number; symbol: string | null }[] = []
    if (!here.length || here[0].beat > 1e-6) segs.push({ at: 0, symbol: current })
    for (const c of here) segs.push({ at: c.beat, symbol: c.symbol })
    segs.forEach((s, i) => {
      const end = i + 1 < segs.length ? segs[i + 1].at : bpb
      current = s.symbol
      const chord: Chord | null = s.symbol ? parseChord(s.symbol) : null
      if (!chord) return
      for (const e of pianoPattern(chord, k * bpb + s.at, k * bpb + end)) out.push(e)
    })
  }
  return out.sort((a, b) => a.beat - b.beat)
}
