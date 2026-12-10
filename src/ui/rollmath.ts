// Rechenhilfen der Notenansicht (rein, getestet): sichtbares Taktfenster und Tonhöhenachse.
import type { TNote } from '../music/timeline'

export const PAGE_BARS = 4

/** Sichtbare Takte [from, to]: kurze Bereiche ganz, lange seitenweise (Umblättern, wenn der Cursor die Seite verlässt). */
export function visibleBars(rangeFrom: number, rangeTo: number, cursorBar: number | null): { from: number; to: number } {
  const len = rangeTo - rangeFrom + 1
  if (len <= PAGE_BARS * 2) return { from: rangeFrom, to: rangeTo }
  const c = Math.min(rangeTo, Math.max(rangeFrom, cursorBar ?? rangeFrom))
  const page = Math.floor((c - rangeFrom) / PAGE_BARS)
  const from = rangeFrom + page * PAGE_BARS
  return { from, to: Math.min(rangeTo, from + PAGE_BARS - 1) }
}

/** Tonhöhenachse: alle sichtbaren Noten der eigenen (und optional anderer) Stimmen mit 2 Halbtönen Luft, mindestens eine Oktave. */
export function pitchAxis(groups: TNote[][], fromBeat: number, toBeat: number): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const g of groups) for (const n of g) {
    if (n.midi === null || n.start + n.dur <= fromBeat || n.start >= toBeat) continue
    min = Math.min(min, n.midi); max = Math.max(max, n.midi)
  }
  if (!Number.isFinite(min)) return { min: 40, max: 64 }
  min -= 2; max += 2
  while (max - min < 12) { min -= 1; max += 1 }
  return { min, max }
}
