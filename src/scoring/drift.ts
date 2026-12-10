// Drift-Erkennung: Singt Jonathan gerade eine fremde Stimme? Reine Funktionen, keine Zeit-/Audio-Abhängigkeit.
//
// Pro gesungener Note wird die (oktavgefaltete) Tonklasse mit allen Stimmen verglichen:
//   own        – passt zur eigenen Stimme, zu keiner anderen
//   voice:X    – passt (±50 Cent) zu genau einer fremden Stimme, nicht zur eigenen
//   ambiguous  – passt zu eigener UND fremder Stimme oder zu mehreren fremden Stimmen mit gleicher Tonklasse (nicht eindeutig, wird nicht gezählt)
//   wrong      – passt zu keiner Stimme
//   silent     – nichts (klar) gesungen
// Über ein gleitendes Fenster (Standard 8 Viertel = 2 Takte 4/4) wird gezählt; Drift zu Stimme V liegt vor, wenn V im Fenster
// mindestens `minNotes` Treffer hat, mindestens `ratio`-mal so viele wie die eigene Stimme, und die aktuelle Note nicht zur eigenen Stimme passt.
import { foldSemitones } from './score'

export interface DriftObservation {
  index: number
  bar: number
  beat: number
  /** absoluter Start in Viertelnoten */
  startBeat: number
  dur: number
  /** gesungene Tonhöhe (MIDI, Median über die Note) oder null */
  sungMidi: number | null
  /** Töne der eigenen Stimme zu diesem Zeitpunkt */
  own: number[]
  /** Töne der anderen Stimmen zu diesem Zeitpunkt (Stimme → MIDI-Noten) */
  voices: Record<string, number[]>
}

export type Verdict =
  | { kind: 'own' | 'ambiguous' | 'wrong' | 'silent' }
  | { kind: 'voice'; voice: string }

export interface DriftOptions {
  windowBeats?: number
  minNotes?: number
  ratio?: number
  /** Toleranz in Halbtönen (Standard 0,5 = 50 Cent) */
  tolerance?: number
}

export interface DriftSegment {
  toVoice: string
  startIndex: number
  endIndex: number
  bar: number
  beat: number
  startBeat: number
  endBeat: number
  /** Anzahl Noten im Segment, die zur Zielstimme passten */
  notes: number
}

export interface DriftResult {
  verdicts: Verdict[]
  segments: DriftSegment[]
  /** Segment, das bei der letzten Note noch läuft (für die Live-Meldung) */
  active: DriftSegment | null
}

const matches = (sung: number, targets: number[], tol: number) => targets.some((t) => Math.abs(foldSemitones(sung - t)) <= tol)

export function classifyObservation(o: DriftObservation, tolerance = 0.5): Verdict {
  if (o.sungMidi === null) return { kind: 'silent' }
  const ownHit = matches(o.sungMidi, o.own, tolerance)
  const hitVoices = Object.keys(o.voices).filter((v) => matches(o.sungMidi as number, o.voices[v], tolerance))
  if (ownHit) return { kind: hitVoices.length ? 'ambiguous' : 'own' }
  if (hitVoices.length === 0) return { kind: 'wrong' }
  if (hitVoices.length === 1) return { kind: 'voice', voice: hitVoices[0] }
  return { kind: 'ambiguous' } // mehrere fremde Stimmen mit gleicher Tonklasse
}

export function detectDrift(obs: DriftObservation[], opts: DriftOptions = {}): DriftResult {
  const windowBeats = opts.windowBeats ?? 8
  const minNotes = opts.minNotes ?? 3
  const ratio = opts.ratio ?? 2
  const verdicts = obs.map((o) => classifyObservation(o, opts.tolerance))
  const segments: DriftSegment[] = []
  let cur: DriftSegment | null = null

  for (let i = 0; i < obs.length; i++) {
    let driftVoice: string | null = null
    if (verdicts[i].kind !== 'own') {
      const own = { n: 0 }
      const per = new Map<string, number[]>()
      for (let j = i; j >= 0 && obs[j].startBeat > obs[i].startBeat - windowBeats - 1e-9; j--) {
        const v = verdicts[j]
        if (v.kind === 'own') own.n++
        else if (v.kind === 'voice') per.set(v.voice, [...(per.get(v.voice) ?? []), j])
      }
      let best: [string, number[]] | null = null
      for (const [voice, idx] of per) if (!best || idx.length > best[1].length) best = [voice, idx]
      if (best && best[1].length >= minNotes && best[1].length >= ratio * own.n) {
        driftVoice = best[0]
        if (!cur || cur.toVoice !== driftVoice) {
          const first = best[1][best[1].length - 1] // ältester Treffer im Fenster
          cur = { toVoice: driftVoice, startIndex: first, endIndex: i, bar: obs[first].bar, beat: obs[first].beat, startBeat: obs[first].startBeat, endBeat: obs[i].startBeat + obs[i].dur, notes: best[1].length }
          segments.push(cur)
        } else {
          if (verdicts[i].kind === 'voice') { cur.endIndex = i; cur.endBeat = obs[i].startBeat + obs[i].dur }
          cur.notes = Math.max(cur.notes, best[1].length)
        }
      }
    }
    if (driftVoice === null) cur = null
  }
  return { verdicts, segments, active: (cur as DriftSegment | null) ?? null }
}

export const segmentBeats = (s: DriftSegment) => s.endBeat - s.startBeat
