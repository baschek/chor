// Notenschrift-Rechnung (rein): Schreibweise einer Tonhöhe, Vorzeichen der Tonart, Notenschlüssel, geschriebene Höhe.
import type { VoiceDef } from '../data/types'

/** Stufen C D E F G A B = 0..6 */
export const LETTER_PC = [0, 2, 4, 5, 7, 9, 11]
export const LETTER_NAMES = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6] // F C G D A E B
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3] // B E A D G C F

export interface Spelled { letter: number; alter: -1 | 0 | 1; octave: number }

/** Vorzeichen der Tonart je Stufe (C..B): fifths > 0 Kreuze, < 0 Bs. */
export function keyAlterations(fifths: number): (-1 | 0 | 1)[] {
  const alt: (-1 | 0 | 1)[] = [0, 0, 0, 0, 0, 0, 0]
  const n = Math.max(-7, Math.min(7, Math.round(fifths)))
  if (n > 0) for (let i = 0; i < n; i++) alt[SHARP_ORDER[i]] = 1
  if (n < 0) for (let i = 0; i < -n; i++) alt[FLAT_ORDER[i]] = -1
  return alt
}

const mod12 = (n: number) => ((n % 12) + 12) % 12

/** Tonhöhenklassen der Dur-Tonleiter zur Tonart. */
export function scalePitchClasses(fifths: number): Set<number> {
  const alt = keyAlterations(fifths)
  return new Set(LETTER_PC.map((pc, i) => mod12(pc + alt[i])))
}

/** Schreibweise von `midi` in der Tonart `fifths`: leitereigene Töne ohne Vorzeichen, sonst die günstigste Alteration. */
export function spell(midi: number, fifths: number): Spelled {
  const m = Math.round(midi)
  const pc = mod12(m)
  const alt = keyAlterations(fifths)
  let best: { letter: number; alter: -1 | 0 | 1; cost: number } | null = null
  for (let letter = 0; letter < 7; letter++) {
    for (const a of [-1, 0, 1] as const) {
      if (mod12(LETTER_PC[letter] + a) !== pc) continue
      let cost = a === alt[letter] ? 0 : 1
      if (a !== 0) cost += fifths >= 0 ? (a < 0 ? 0.5 : 0) : (a > 0 ? 0.5 : 0)
      if ((letter === 2 && a === 1) || (letter === 6 && a === 1) || (letter === 3 && a === -1) || (letter === 0 && a === -1)) cost += 1.2 // E#, B#, Fb, Cb
      if (!best || cost < best.cost) best = { letter, alter: a, cost }
    }
  }
  const b = best as { letter: number; alter: -1 | 0 | 1 }
  // Oktave nach der Buchstaben-Stufe (H#/Cb verschieben die Oktavzählung)
  const natural = m - b.alter
  return { letter: b.letter, alter: b.alter, octave: Math.floor(natural / 12) - 1 }
}

/** Diatonische Stufenzahl (C0 = 0, C4 = 28, E4 = 30). */
export const stepOf = (s: Spelled) => s.octave * 7 + s.letter

/**
 * Tonart aus den Tonhöhen: die Vorzeichenzahl (−7…7), bei der die wenigsten Töne (nach Dauer gewichtet) außerhalb der
 * Dur-Tonleiter liegen; bei Gleichstand die mit den wenigsten Vorzeichen, dann Kreuze vor Bs.
 */
export function detectFifths(notes: { midi: number; weight?: number }[]): number {
  if (!notes.length) return 0
  let best = 0
  let bestOut = Infinity
  const order = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7]
  for (const f of order) {
    const sc = scalePitchClasses(f)
    let out = 0
    for (const n of notes) if (!sc.has(mod12(Math.round(n.midi)))) out += n.weight ?? 1
    if (out < bestOut - 1e-9) { bestOut = out; best = f }
  }
  return best
}

const MAJOR_FIFTHS: Record<string, number> = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7 }
const MINOR_FIFTHS: Record<string, number> = { A: 0, E: 1, B: 2, 'F#': 3, 'C#': 4, 'G#': 5, 'D#': 6, 'A#': 7, D: -1, G: -2, C: -3, F: -4, Bb: -5, Eb: -6, Ab: -7 }

/** Tonart aus einem optionalen Feld des Liedes (`key_fifths`: Zahl, `key`/`key_signature`: „G“, „Bb“, „Am“, „F# minor“ …) oder null. */
export function parseKey(song: Record<string, unknown>): number | null {
  for (const k of ['key_fifths', 'fifths']) {
    const v = song[k]
    if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 7) return Math.round(v)
  }
  for (const k of ['key', 'key_signature', 'tonart']) {
    const v = song[k]
    if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 7) return Math.round(v)
    if (typeof v !== 'string') continue
    const m = /^\s*([A-Ga-g])([#b♯♭]?)\s*(m|moll|minor|min|dur|major|maj)?\s*$/.exec(v)
    if (!m) continue
    const name = m[1].toUpperCase() + m[2].replace('♯', '#').replace('♭', 'b')
    const minor = m[3] === 'm' || m[3] === 'moll' || m[3] === 'minor' || m[3] === 'min' || (m[1] === m[1].toLowerCase() && !m[3])
    const f = (minor ? MINOR_FIFTHS : MAJOR_FIFTHS)[name]
    if (f !== undefined) return f
  }
  return null
}

export type ClefId = 'treble' | 'treble_8' | 'bass'
export interface ClefInfo { id: ClefId; glyph: number; /** Stufenzahl der untersten Linie */ bottomStep: number; /** Linie, auf der das Zeichen sitzt (0 = unterste, 4 = oberste) */ line: number }
export function clefInfo(clef: VoiceDef['clef'] | undefined): ClefInfo {
  if (clef === 'bass') return { id: 'bass', glyph: 0xe062, bottomStep: 2 * 7 + 4, line: 3 } // G2
  if (clef === 'treble_8') return { id: 'treble_8', glyph: 0xe052, bottomStep: 4 * 7 + 2, line: 1 } // E4 (geschrieben)
  return { id: 'treble', glyph: 0xe050, bottomStep: 4 * 7 + 2, line: 1 }
}

/** Oktavverschiebung zwischen Schrift und Klang: geschrieben = klingend − 12 · shift (Tenor im Violinschlüssel mit 8 darunter: −1). */
export function octaveShift(v: Pick<VoiceDef, 'clef' | 'octave_shift'>): number {
  if (typeof v.octave_shift === 'number' && Number.isFinite(v.octave_shift)) return Math.round(v.octave_shift)
  return v.clef === 'treble_8' ? -1 : 0
}
/** Geschriebene MIDI-Höhe (Tenor treble_8: klingend + 12). */
export const writtenMidi = (midi: number, v: Pick<VoiceDef, 'clef' | 'octave_shift'>) => midi - 12 * octaveShift(v)

/** Notenlinien-Position: 0 = unterste Linie, 1 = erster Zwischenraum, 8 = oberste Linie; negative Werte liegen darunter. */
export function staffPosition(written: number, fifths: number, clef: ClefInfo): { pos: number; spelled: Spelled } {
  const sp = spell(written, fifths)
  return { pos: stepOf(sp) - clef.bottomStep, spelled: sp }
}

const SHARP_STEPS_TREBLE = [38, 35, 39, 36, 33, 37, 34] // F5 C5 G5 D5 A4 E5 B4
const FLAT_STEPS_TREBLE = [34, 37, 33, 36, 32, 35, 31] // B4 E5 A4 D5 G4 C5 F4
/** Linienposition (0 = unterste Linie) des i-ten Vorzeichens der Tonart im Schlüssel. */
export function keySigPosition(fifths: number, index: number, clef: ClefId): number {
  const steps = fifths > 0 ? SHARP_STEPS_TREBLE : FLAT_STEPS_TREBLE
  const info = clefInfo(clef)
  const step = steps[index] - (clef === 'bass' ? 14 : 0)
  return step - info.bottomStep
}
