import { describe, expect, it } from 'vitest'
import { analyzeRun, buildSession } from '../src/scoring/analyze'
import { autoState, toleranceFor, toleranceInfo, type ToleranceSetting } from '../src/scoring/tolerance'
import { buildVoiceNotes } from '../src/music/timeline'
import { singFrames, song, wholeSegment } from './helpers'

interface S { song_id: string; started_at: string; notes_scored?: number; hit?: number; tolerance_cents?: number }
let n = 0
/** Sitzung mit `pct` Prozent Treffern bei 40 Noten, jede später als die vorige. */
const sess = (pct: number, o: Partial<S> = {}): S => {
  n++
  return { song_id: 'a', started_at: `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`, notes_scored: 40, hit: Math.round((40 * pct) / 100), ...o }
}
const run = (k: number, pct: number, o: Partial<S> = {}) => Array.from({ length: k }, () => sess(pct, o))

describe('Toleranz nach Trefferquote', () => {
  it('ohne Sitzungen ±50', () => {
    expect(toleranceFor([], 'a')).toBe(50)
  })
  it('3 Sitzungen in Folge ≥ 70 % steigen auf ±35', () => {
    n = 0
    expect(toleranceFor(run(2, 80), 'a')).toBe(50)
    expect(toleranceFor(run(3, 70), 'a')).toBe(35)
  })
  it('keine Stufe bei Lücke in der Folge', () => {
    n = 0
    const l = [sess(80), sess(80), sess(60), sess(80), sess(80)]
    expect(toleranceFor(l, 'a')).toBe(50)
    expect(toleranceInfo(l, 'a').streak).toBe(2)
  })
  it('Sitzungen mit weniger als 20 Noten zählen nicht (und unterbrechen nicht)', () => {
    n = 0
    expect(toleranceFor([sess(100), sess(100), sess(100, { notes_scored: 19, hit: 19 })], 'a')).toBe(50)
    n = 0
    expect(toleranceFor([sess(100), sess(100, { notes_scored: 10, hit: 0 }), sess(100), sess(100)], 'a')).toBe(35)
    n = 0
    expect(toleranceFor(run(3, 100, { notes_scored: 20, hit: 20 }), 'a')).toBe(35)
  })
  it('35 → 25 braucht 85 %, nur Sitzungen mit Stufe 35 zählen', () => {
    n = 0
    const up = run(3, 75)
    const at35 = (k: number, pct: number) => run(k, pct, { tolerance_cents: 35 })
    expect(toleranceFor([...up, ...at35(2, 90)], 'a')).toBe(35)
    n = 0
    const l = [...run(3, 75), ...run(2, 90, { tolerance_cents: 35 }), ...run(1, 90, { tolerance_cents: 35 })]
    expect(toleranceFor(l, 'a')).toBe(25)
    n = 0
    expect(toleranceFor([...run(3, 75), ...run(3, 80, { tolerance_cents: 35 })], 'a')).toBe(35)
    n = 0
    // mit alter Stufe gespielte Sitzungen nach dem Aufstieg zählen nicht
    expect(toleranceFor([...run(3, 75), ...run(5, 99, { tolerance_cents: 50 })], 'a')).toBe(35)
  })
  it('engste Stufe bleibt', () => {
    n = 0
    const l = [...run(3, 75), ...run(3, 90, { tolerance_cents: 35 }), ...run(5, 100, { tolerance_cents: 25 })]
    expect(toleranceFor(l, 'a')).toBe(25)
    expect(toleranceInfo(l, 'a').next).toBeNull()
  })
  it('alte Sitzungen ohne Feld gelten als 50', () => {
    n = 0
    const l = run(3, 80) // kein tolerance_cents
    expect(l.every((s) => s.tolerance_cents === undefined)).toBe(true)
    expect(toleranceFor(l, 'a')).toBe(35)
  })
  it('andere Lieder zählen nicht', () => {
    n = 0
    expect(toleranceFor(run(3, 100, { song_id: 'b' }), 'a')).toBe(50)
  })
  it('Zeitstempel beim Zurücksetzen: nur spätere Sitzungen zählen', () => {
    n = 0
    const l = run(3, 90)
    const set: ToleranceSetting = { mode: 'auto', resetAt: l[2].started_at }
    expect(toleranceFor(l, 'a', set)).toBe(50)
    const more = [...l, ...run(3, 90)]
    expect(toleranceFor(more, 'a', set)).toBe(35)
    expect(autoState(l, 'a', l[1].started_at)).toEqual({ level: 50, streak: 1 })
  })
  it('manuelle Stufe überstimmt die Automatik', () => {
    n = 0
    expect(toleranceFor(run(3, 100), 'a', { mode: 25 })).toBe(25)
    expect(toleranceFor([], 'a', { mode: 35 })).toBe(35)
    expect(toleranceFor(run(3, 100), 'a', { mode: 'auto' })).toBe(35)
  })
  it('Fortschrittsinfo', () => {
    n = 0
    const info = toleranceInfo(run(2, 80), 'a')
    expect(info).toMatchObject({ cents: 50, auto: true, next: 35, streak: 2, required: 3, need: 0.7 })
    expect(info.text).toBe('±50 Cent · 2 von 3 Sitzungen ≥ 70 %')
    expect(toleranceInfo([], 'a', { mode: 35 })).toMatchObject({ cents: 35, auto: false, text: 'fest ±35 Cent' })
    n = 0
    expect(toleranceInfo(run(3, 80), 'a').text).toBe('±35 Cent · 0 von 3 Sitzungen ≥ 85 %')
  })
})

describe('Sitzung speichert Toleranz und knapp daneben', () => {
  it('near und tolerance_cents im Sitzungsdokument, near zählt nicht als Treffer', () => {
    const seg = wholeSegment()
    const midis = buildVoiceNotes(song).B.filter((x) => x.midi !== null).map((x) => x.midi as number)
    const fr2 = singFrames(seg, 'B', (_b, i) => midis[i], { detuneCents: 40 })
    const a = analyzeRun(song, 'B', [seg], fr2, { toleranceCents: 35 })
    expect(a.notes.every((x) => x.score.status === 'near')).toBe(true)
    const s = buildSession(song, { song_id: 'x', voice: 'B', started_at: '2026-12-10T10:00:00.000Z', duration_s: 40, tolerance_cents: 35 }, [seg], a)
    expect(s).toMatchObject({ hit: 0, near: a.notes.length, octave: 0, wrong: 0, missed: 0, tolerance_cents: 35 })
    const a50 = analyzeRun(song, 'B', [seg], fr2)
    expect(buildSession(song, { song_id: 'x', voice: 'B', started_at: '2026-12-10T10:00:00.000Z', duration_s: 40 }, [seg], a50)).toMatchObject({ hit: a50.notes.length, near: 0 })
    expect(buildSession(song, { song_id: 'x', voice: 'B', started_at: '2026-12-10T10:00:00.000Z', duration_s: 40 }, [seg], a50).tolerance_cents).toBeUndefined()
  })
})
