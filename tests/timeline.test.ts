import { describe, expect, it } from 'vitest'
import type { NoteData } from '../src/data/types'
import {
  barBeatToSeconds, beatToBarBeat, beatsPerBar, beatsToSeconds, buildVoiceNotes, mergeTies, sectionOfBar, sectionRanges, soundingAt, songLengthBeats,
} from '../src/music/timeline'
import { song } from './helpers'

describe('Zeitachse', () => {
  it('Taktlänge in Viertelnoten', () => {
    expect(beatsPerBar('4/4')).toBe(4)
    expect(beatsPerBar('3/4')).toBe(3)
    expect(beatsPerBar('6/8')).toBe(3)
    expect(beatsPerBar('2/2')).toBe(4)
    expect(beatsPerBar(undefined)).toBe(4)
    expect(beatsPerBar('kaputt')).toBe(4)
  })
  it('Beats → Sekunden bei Tempo X', () => {
    expect(beatsToSeconds(4, 120)).toBeCloseTo(2)
    expect(beatsToSeconds(1, 60)).toBeCloseTo(1)
    expect(beatsToSeconds(1, 170)).toBeCloseTo(60 / 170)
  })
  it('Takt/Schlag → Sekunden', () => {
    expect(barBeatToSeconds({ time_signature: '4/4' }, 1, 0, 100)).toBe(0)
    expect(barBeatToSeconds({ time_signature: '4/4' }, 3, 1.5, 120)).toBeCloseTo((2 * 4 + 1.5) * 0.5)
    expect(barBeatToSeconds({ time_signature: '3/4' }, 5, 0, 90)).toBeCloseTo((4 * 3 * 60) / 90)
  })
  it('Position → Takt/Schlag', () => {
    expect(beatToBarBeat({ time_signature: '4/4' }, 0)).toEqual({ bar: 1, beat: 0 })
    expect(beatToBarBeat({ time_signature: '4/4' }, 9.5)).toEqual({ bar: 3, beat: 1.5 })
    expect(beatToBarBeat({ time_signature: '3/4' }, 3)).toEqual({ bar: 2, beat: 0 })
  })
  it('Liedlänge der Übung: 16 Takte = 64 Viertel = 38,4 s bei 100 bpm', () => {
    expect(songLengthBeats(song)).toBe(64)
    expect(beatsToSeconds(songLengthBeats(song), 100)).toBeCloseTo(38.4)
  })
  it('Abschnitte aus Studierbuchstaben', () => {
    const r = sectionRanges(song)
    expect(r.map((s) => [s.mark, s.fromBar, s.toBar])).toEqual([['A', 1, 4], ['B', 5, 8], ['C', 9, 12], ['D', 13, 16]])
    expect(sectionOfBar(song, 6)).toBe('B')
    expect(sectionRanges({ bars: 8, sections: [{ mark: 'A', bar: 3 }] })[0]).toEqual({ mark: '–', fromBar: 1, toBar: 2 })
  })
})

describe('Tie-Zusammenfassung', () => {
  const n = (bar: number, beat: number, dur: number, midi: number | null, extra: Partial<NoteData> = {}): NoteData => ({ bar, beat, dur, midi, ...extra })
  it('verbindet gebundene Noten gleicher Tonhöhe', () => {
    const r = mergeTies('B', [n(1, 0, 1.5, 48, { tie: true }), n(1, 1.5, 0.5, 48), n(1, 2, 2, 50)], 4)
    expect(r).toHaveLength(2)
    expect(r[0]).toMatchObject({ start: 0, dur: 2, midi: 48 })
    expect(r[1]).toMatchObject({ start: 2, dur: 2, midi: 50 })
  })
  it('verbindet über den Taktstrich und über mehrere Noten', () => {
    const r = mergeTies('B', [n(1, 3, 1, 43, { tie: true }), n(2, 0, 2, 43, { tie: true }), n(2, 2, 2, 43)], 4)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ start: 3, dur: 5, bar: 1, beat: 3 })
  })
  it('ignoriert eine Bindung ohne passende Folgenote', () => {
    const r = mergeTies('B', [n(1, 0, 1, 48, { tie: true }), n(1, 1, 1, 50)], 4)
    expect(r.map((x) => x.dur)).toEqual([1, 1])
  })
  it('Akkord in einer Stimme: Bindung folgt der Tonhöhe', () => {
    const r = mergeTies('T', [n(1, 0, 2, 60, { tie: true }), n(1, 0, 2, 64), n(1, 2, 2, 60), n(1, 2, 2, 67)], 4)
    expect(r).toHaveLength(3)
    expect(r.find((x) => x.midi === 60)!.dur).toBe(4)
  })
  it('Klatschen ist ein eigener Klick ohne Tonhöhe', () => {
    const r = mergeTies('B', [n(1, 0, 1, null, { kind: 'clap' })], 4)
    expect(r[0]).toMatchObject({ clap: true, midi: null })
  })
  it('Bass der Übung: synkopierter Grundton (Achtel gebunden an die folgende Viertel)', () => {
    const bass = buildVoiceNotes(song).B
    expect(bass.slice(0, 3).map((x) => [x.start, x.dur, x.midi])).toEqual([[0, 1.5, 48], [1.5, 1.5, 48], [3, 1, 55]])
    expect(soundingAt(bass, 1)).toEqual([48])
    expect(soundingAt(bass, 3.5)).toEqual([55])
  })
})
