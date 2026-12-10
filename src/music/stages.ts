// Stufen 1–6 (Vertrag „Stages“): setzen Lautstärke und Stummschaltung je Stimme.
//  1 eigene Stimme laut, andere leise · 2 alle gleich · 3 eigene leise · 4 eigene aus ·
//  5 eigene aus, Melodiestimme +6 dB · 6 eigene aus, Melodie und nächste Stimme +6 dB.
// Pegel (linear 0..1, Regler): Grundpegel der anderen −6 dB (0,5), „+6 dB“ = 0 dB (1,0), „leise“ −12 dB (0,25), „sehr leise“ −15 dB (0,18).
import type { Stage, SongData } from '../data/types'
import { buildVoiceNotes, meanMidi } from './timeline'

export const dbToGain = (db: number) => 10 ** (db / 20)
export const BASE = dbToGain(-6)
export const LOUD = 1
export const QUIET = dbToGain(-12)
export const OWN_QUIET = dbToGain(-15)

export interface MixLevel { vol: number; mute: boolean }
export type Mix = Record<string, MixLevel>

export const STAGE_TEXT: Record<Stage, { title: string; text: string }> = {
  1: { title: 'Eigene Stimme laut', text: 'Deine Stimme führt, die anderen sind leise.' },
  2: { title: 'Alle gleich', text: 'Alle Stimmen gleich laut.' },
  3: { title: 'Eigene leise', text: 'Deine Stimme ist nur noch leise zu hören.' },
  4: { title: 'Eigene aus', text: 'Du singst allein, die anderen spielen.' },
  5: { title: 'Melodie +6 dB', text: 'Eigene Stimme aus, die Melodie ist lauter (Ablenker).' },
  6: { title: 'Melodie + Nachbar +6 dB', text: 'Eigene aus, Melodie und nächste Stimme lauter (stärkster Ablenker).' },
}

/** Nächste Stimme zur eigenen: kleinster Abstand der mittleren Tonhöhe, ohne die Melodiestimme. */
export function nearestVoice(song: SongData, own: string, exclude: string[] = []): string | null {
  const vn = buildVoiceNotes(song)
  const mine = meanMidi(vn[own] ?? [])
  if (mine === null) return null
  let best: { id: string; d: number } | null = null
  for (const v of song.voices) {
    if (v.id === own || exclude.includes(v.id)) continue
    const m = meanMidi(vn[v.id] ?? [])
    if (m === null) continue
    const d = Math.abs(m - mine)
    if (!best || d < best.d) best = { id: v.id, d }
  }
  return best?.id ?? null
}

/** Melodiestimme: Flag im Lied, sonst gemerkte Wahl, sonst unbekannt (null → einmal fragen). */
export function melodyVoiceId(song: SongData, remembered?: string | null): string | null {
  const flagged = song.voices.find((v) => v.melody)
  if (flagged) return flagged.id
  if (remembered && song.voices.some((v) => v.id === remembered)) return remembered
  return null
}

export function stageMix(stage: Stage, song: SongData, own: string, melody: string | null): Mix {
  const mix: Mix = {}
  const ids = song.voices.map((v) => v.id)
  const set = (id: string, vol: number, mute = false) => { mix[id] = { vol, mute } }
  const near = stage === 6 ? nearestVoice(song, own, melody ? [melody] : []) : null
  for (const id of ids) {
    const isOwn = id === own
    switch (stage) {
      case 1: set(id, isOwn ? LOUD : QUIET); break
      case 2: set(id, dbToGain(-3)); break
      case 3: set(id, isOwn ? OWN_QUIET : BASE); break
      case 4: set(id, BASE, isOwn); break
      case 5: set(id, id === melody && !isOwn ? LOUD : BASE, isOwn); break
      case 6: set(id, (id === melody || id === near) && !isOwn ? LOUD : BASE, isOwn); break
    }
  }
  return mix
}
