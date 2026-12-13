// Bewertung einer einzelnen Soll-Note gegen die gesungene Tonhöhe (rein, ohne Audio).
import type { VoicedFrame } from './pitch-track'
import { median } from './pitch-track'

export type NoteStatus = 'hit' | 'near' | 'octave' | 'wrong' | 'missed'

export interface NoteScore {
  status: NoteStatus
  /** Median der gesungenen Tonhöhe (MIDI, Kommazahl) oder null */
  sungMidi: number | null
  /** Abweichung zur Soll-Note in Cent (gesungen − Soll), null bei „verpasst“ */
  cents: number | null
  voicedFrames: number
}

export interface ScoreOptions {
  /** Toleranz in Cent für „richtig“ (Standard ±50, wird mit der Trefferquote enger, siehe tolerance.ts) */
  toleranceCents?: number
  /** Anschwingen am Notenanfang auslassen: min(headSec, headFrac · Dauer) */
  headSec?: number
  headFrac?: number
  /** Ausklingen am Ende auslassen (Sekunden, höchstens tailFrac · Dauer) */
  tailSec?: number
  tailFrac?: number
  /** mind. Anteil der erwarteten Frames, die klingend sein müssen */
  minVoicedRatio?: number
  /** Abstand der Frames in Sekunden (Ableseraten) */
  frameDt?: number
}

/** Abweichung auf die nächste Oktave gefaltet, in Halbtönen (−6..6). */
export function foldSemitones(d: number): number { return d - 12 * Math.round(d / 12) }
export const centsBetween = (sung: number, target: number) => (sung - target) * 100

/** Ab dieser Abweichung (ein Halbton) ist ein Ton „falsch“, davor „knapp daneben“. */
export const NEAR_LIMIT_CENTS = 100

export function classify(sung: number, target: number, toleranceCents = 50): 'hit' | 'near' | 'octave' | 'wrong' {
  const tol = toleranceCents / 100
  if (Math.abs(sung - target) <= tol) return 'hit'
  if (Math.abs(foldSemitones(sung - target)) <= tol) return 'octave'
  if (Math.abs(sung - target) < NEAR_LIMIT_CENTS / 100) return 'near'
  return 'wrong'
}

/**
 * Soll-Note von `startSec` bis `endSec` (Zeit des Spielers, bereits latenzkorrigierte Frames).
 * hit = richtige Tonklasse und Oktave innerhalb der Toleranz (Standard ±50 Cent); near = knapp daneben (Toleranz bis unter 100 Cent, gleiche Oktave); octave = richtige Tonklasse, andere Oktave;
 * wrong = anderer Ton; missed = Stille oder zu wenig klare Frames.
 */
export function scoreNote(target: number, startSec: number, endSec: number, frames: VoicedFrame[], o: ScoreOptions = {}): NoteScore {
  const dur = endSec - startSec
  const head = Math.min(o.headSec ?? 0.15, (o.headFrac ?? 0.3) * dur)
  const tail = Math.min(o.tailSec ?? 0.05, (o.tailFrac ?? 0.1) * dur)
  const from = startSec + head
  const to = endSec - tail
  const inside = frames.filter((f) => f.t >= from && f.t <= to)
  const expected = Math.max(1, (to - from) / (o.frameDt ?? 1 / 60))
  const need = Math.max(3, (o.minVoicedRatio ?? 0.3) * expected)
  if (inside.length < need) return { status: 'missed', sungMidi: null, cents: null, voicedFrames: inside.length }
  const sung = median(inside.map((f) => f.midi))
  return { status: classify(sung, target, o.toleranceCents), sungMidi: sung, cents: centsBetween(sung, target), voicedFrames: inside.length }
}
