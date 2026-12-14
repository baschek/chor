import { describe, expect, it } from 'vitest'
import type { SongData } from '../src/data/types'
import { barX, beatX, buildLayout, durationPieces, lowerBound, pieceFor, restPieces, songFifths, visibleItems, xToBeat } from '../src/notation/layout'
import { clefInfo, detectFifths, keyAlterations, keySigPosition, parseKey, spell, staffPosition, writtenMidi } from '../src/notation/pitch'
import { computeGeometry } from '../src/notation/render'
import { G, glyph } from '../src/notation/smufl'
import { song as demo } from './helpers'

const mini = (notes: SongData['notes'], extra: Partial<SongData> = {}): SongData => ({
  title: 't', tempo_bpm: 100, bars: 2, voices: [{ id: 'S', name: 'Sopran', clef: 'treble' }], notes, ...extra,
})

describe('Takt und Schlag zu x-Position', () => {
  it('ist linear in der Zeit', () => {
    expect(beatX(0, 0, 100, 75)).toBe(100)
    expect(beatX(2, 0, 100, 75)).toBe(250)
    expect(barX(3, 4, 0, 100, 75)).toBe(100 + 8 * 75)
    // Das Band wandert: gleicher Schlag, anderer Startschlag
    expect(beatX(8, 6, 600, 50)).toBe(700)
  })
  it('xToBeat kehrt beatX um', () => {
    expect(xToBeat(beatX(5.5, 3, 200, 60), 3, 200, 60)).toBeCloseTo(5.5)
  })
  it('3/4 hat Takte à 3 Viertel', () => {
    const l = buildLayout(mini({ S: [{ bar: 2, beat: 0, dur: 3, midi: 67 }] }, { time_signature: '3/4' }))
    expect(l.bpb).toBe(3)
    expect(l.voices[0].notes[0].start).toBe(3)
  })
})

describe('Notenwert und Glyph', () => {
  it('ordnet Dauern Notenwerten zu', () => {
    expect(pieceFor(4)).toMatchObject({ value: 'whole', dots: 0 })
    expect(pieceFor(3)).toMatchObject({ value: 'half', dots: 1 })
    expect(pieceFor(1.5)).toMatchObject({ value: 'quarter', dots: 1 })
    expect(pieceFor(0.5)).toMatchObject({ value: 'eighth', dots: 0 })
    expect(pieceFor(0.25)).toMatchObject({ value: 'sixteenth' })
    expect(pieceFor(2.5)).toBeNull()
  })
  it('zerlegt ungewöhnliche Dauern in gebundene Stücke', () => {
    expect(durationPieces(5).map((p) => p.beats)).toEqual([4, 1])
    expect(durationPieces(2.75).map((p) => p.beats)).toEqual([2, 0.75])
    expect(durationPieces(1).map((p) => p.beats)).toEqual([1])
  })
  it('SMuFL-Codepunkte liegen im privaten Bereich', () => {
    expect(glyph(G.noteheadBlack).codePointAt(0)).toBe(0xe0a4)
    expect(G.gClef).toBe(0xe050)
    expect(G.fClef).toBe(0xe062)
    expect(G.gClef8vb).toBe(0xe052)
  })
})

describe('Schreibweise und Vorzeichen', () => {
  it('C-Dur: leitereigene Töne ohne, erhöhte mit Vorzeichen', () => {
    expect(spell(60, 0)).toEqual({ letter: 0, alter: 0, octave: 4 })
    expect(spell(61, 0)).toEqual({ letter: 0, alter: 1, octave: 4 })
    expect(spell(59, 0)).toEqual({ letter: 6, alter: 0, octave: 3 })
  })
  it('G-Dur: Fis ist leitereigen, F braucht ein Auflösungszeichen', () => {
    expect(spell(66, 1)).toEqual({ letter: 3, alter: 1, octave: 4 })
    expect(spell(65, 1)).toEqual({ letter: 3, alter: 0, octave: 4 })
  })
  it('B-Tonarten schreiben mit Bs', () => {
    expect(spell(70, -2)).toEqual({ letter: 6, alter: -1, octave: 4 })
    expect(spell(63, -2)).toEqual({ letter: 2, alter: -1, octave: 4 })
    expect(keyAlterations(-2)[6]).toBe(-1)
    expect(keyAlterations(-2)[2]).toBe(-1)
    expect(keyAlterations(2).filter((a) => a === 1)).toHaveLength(2)
  })
  it('leitet die Tonart aus den Tonhöhen ab', () => {
    expect(songFifths(demo)).toBe(0)
    expect(detectFifths([{ midi: 66 }, { midi: 62 }, { midi: 67 }, { midi: 69 }, { midi: 71 }])).toBe(1)
    expect(detectFifths([{ midi: 70 }, { midi: 63 }, { midi: 65 }, { midi: 67 }])).toBe(-2)
    expect(detectFifths([])).toBe(0)
  })
  it('liest eine angegebene Tonart', () => {
    expect(parseKey({ key_fifths: 3 })).toBe(3)
    expect(parseKey({ key: 'Bb' })).toBe(-2)
    expect(parseKey({ key: 'Am' })).toBe(0)
    expect(parseKey({ key: 'F# minor' })).toBe(3)
    expect(parseKey({ title: 'x' })).toBeNull()
    expect(songFifths(mini({ S: [{ bar: 1, beat: 0, dur: 4, midi: 61 }] }, { key: 'D' } as Partial<SongData>))).toBe(2)
  })
  it('zeigt Zufallszeichen einmal je Takt und löst auf', () => {
    const l = buildLayout(mini({ S: [
      { bar: 1, beat: 0, dur: 1, midi: 65 }, { bar: 1, beat: 1, dur: 1, midi: 66 }, { bar: 1, beat: 2, dur: 1, midi: 66 }, { bar: 1, beat: 3, dur: 1, midi: 65 },
      { bar: 2, beat: 0, dur: 4, midi: 66 },
    ] }, { key: 'C' } as Partial<SongData>))
    const acc = l.voices[0].notes.map((n) => n.accidental)
    expect(acc).toEqual([null, 1, null, 0, 1])
  })
  it('Tonart im Vorzeichen: kein Zeichen für leitereigene Töne', () => {
    const l = buildLayout(mini({ S: [{ bar: 1, beat: 0, dur: 4, midi: 66 }] }, { key: 'G' } as Partial<SongData>))
    expect(l.fifths).toBe(1)
    expect(l.voices[0].notes[0].accidental).toBeNull()
  })
  it('Vorzeichen im Schlüssel sitzen an den üblichen Stellen', () => {
    expect(keySigPosition(1, 0, 'treble')).toBe(8) // Fis auf der obersten Linie
    expect(keySigPosition(-1, 0, 'treble')).toBe(4) // B auf der mittleren Linie
    expect(keySigPosition(1, 0, 'bass')).toBe(6) // Fis auf der vierten Linie
  })
})

describe('Schlüssel und geschriebene Höhe', () => {
  it('Tenor im Violinschlüssel mit 8 wird eine Oktave höher notiert', () => {
    const tenor = demo.voices.find((v) => v.id === 'T')!
    expect(writtenMidi(64, tenor)).toBe(76)
    expect(writtenMidi(48, { clef: 'bass', octave_shift: 0 })).toBe(48)
    expect(writtenMidi(64, { clef: 'treble_8' })).toBe(76)
    const pos = staffPosition(76, 0, clefInfo('treble_8')).pos
    expect(pos).toBe(7) // E5: oberer Zwischenraum
  })
  it('Linienpositionen im Bass- und Violinschlüssel', () => {
    expect(staffPosition(67, 0, clefInfo('treble')).pos).toBe(2) // G4: zweite Linie
    expect(staffPosition(64, 0, clefInfo('treble')).pos).toBe(0) // E4 unterste Linie
    expect(staffPosition(43, 0, clefInfo('bass')).pos).toBe(0) // G2 unterste Linie
    expect(staffPosition(48, 0, clefInfo('bass')).pos).toBe(3)
    expect(staffPosition(60, 0, clefInfo('treble')).pos).toBe(-2) // C4: Hilfslinie darunter
  })
})

describe('Layout des Demo-Liedes', () => {
  const l = buildLayout(demo)
  const bass = l.voices.find((v) => v.id === 'B')!
  it('hat alle Stimmen und Takte', () => {
    expect(l.voices.map((v) => v.id)).toEqual(['S', 'A', 'T', 'B'])
    expect(l.bars).toBe(16)
    expect(bass.clef.id).toBe('bass')
  })
  it('zeichnet den Haltebogen von der Achtel auf die folgende Viertel', () => {
    const bar1 = bass.notes.filter((n) => n.bar === 1)
    expect(bar1.map((n) => n.start)).toEqual([0, 1.5, 2, 3])
    expect(bar1.map((n) => n.tieNext)).toEqual([false, true, false, false])
    expect(bar1[1].scoreKey).toBe(bar1[2].scoreKey) // zusammengefasste Note für die Bewertung
    expect(bar1[0].scoreKey).not.toBe(bar1[1].scoreKey)
  })
  it('hat keine Pausen im vollen Demo-Satz', () => {
    expect(l.voices.every((v) => v.rests.length === 0)).toBe(true)
  })
  it('Tenor steht geschrieben eine Oktave höher', () => {
    const t = l.voices.find((v) => v.id === 'T')!
    expect(t.notes[0].midi).toBe(64)
    expect(t.notes[0].written).toBe(76)
  })
})

describe('Pausen und Taktgrenzen', () => {
  it('füllt Lücken mit Pausen, leere Takte mit Ganztaktpause', () => {
    const l = buildLayout(mini({ S: [{ bar: 1, beat: 0, dur: 1, midi: 67 }] }))
    const r = l.voices[0].rests
    expect(r.filter((x) => x.bar === 1).map((x) => [x.start, x.dur])).toEqual([[1, 1], [2, 2]])
    expect(r.filter((x) => x.bar === 2)).toHaveLength(1)
    expect(r.find((x) => x.bar === 2)!.wholeBar).toBe(true)
  })
  it('restPieces richtet am Schlag aus', () => {
    expect(restPieces(1, 4, 0).map((r) => r.piece.beats)).toEqual([1, 2])
    expect(restPieces(0, 3, 0).map((r) => r.piece.beats)).toEqual([2, 1])
    expect(restPieces(0.5, 1, 0).map((r) => r.piece.beats)).toEqual([0.5])
  })
  it('teilt Noten über den Taktstrich und bindet die Teile', () => {
    const l = buildLayout(mini({ S: [{ bar: 1, beat: 2, dur: 6, midi: 67 }] }))
    const n = l.voices[0].notes
    expect(n.map((x) => [x.bar, x.start, x.dur, x.tieNext])).toEqual([[1, 2, 2, true], [2, 4, 4, false]])
  })
  it('Klatschen wird als Kreuzkopf ohne Tonhöhe angelegt', () => {
    const l = buildLayout(mini({ S: [{ bar: 1, beat: 0, dur: 1, midi: null, kind: 'clap' }] }))
    expect(l.voices[0].notes[0].clap).toBe(true)
    expect(l.voices[0].notes[0].scoreKey).toBeNull()
  })
})

describe('Sichtbare Takte', () => {
  const l = buildLayout(demo)
  const items = l.voices[3].notes
  it('lowerBound findet den ersten Eintrag ab einem Schlag', () => {
    expect(lowerBound(items, 0)).toBe(0)
    expect(items[lowerBound(items, 4)].start).toBe(4)
    expect(lowerBound(items, 1e9)).toBe(items.length)
  })
  it('liefert nur Noten im Fenster', () => {
    const v = visibleItems(items, 8, 16)
    expect(v.length).toBeGreaterThan(0)
    expect(v.length).toBeLessThan(items.length / 3)
    expect(v.every((n) => n.start < 16 && n.start + n.dur > 8)).toBe(true)
  })
})

describe('Geometrie', () => {
  const l = buildLayout(demo)
  it('Laptop: eigene Stimme größer, alle Stimmen sichtbar', () => {
    const g = computeGeometry(l, 'B', 1440, { showOthers: true })
    expect(g.rows).toHaveLength(4)
    const own = g.rows.find((r) => r.own)!
    expect(own.sp).toBeGreaterThan(g.rows.find((r) => !r.own)!.sp * 2)
    expect(g.compact).toBe(false)
    expect(g.height).toBeLessThan(420)
    expect(g.ppb * l.bpb * 4).toBeLessThan(g.width)
  })
  it('schmal: kompakte Maße, ohne andere Stimmen nur eine Zeile', () => {
    const g = computeGeometry(l, 'B', 390, { showOthers: false })
    expect(g.compact).toBe(true)
    expect(g.rows).toHaveLength(1)
    expect(g.leftW).toBeLessThan(150)
  })
  it('feste Taktzahl füllt die Breite', () => {
    const g = computeGeometry(l, 'S', 1200, { showOthers: true, fitBars: 6 }) // Sopran ohne Text: nur die Noten bestimmen die Dichte
    expect(g.leftW + g.barPad + 6 * 4 * g.ppb).toBeLessThanOrEqual(1200)
  })
})
