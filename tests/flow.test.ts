import { describe, expect, it } from 'vitest'
import type { SongData, StructureMark } from '../src/data/types'
import { computePlaySequence, describeFlow, isJump, linearSequence, parseBarList, passInfo, resolveFlow, restBars, sliceFor, DEFAULT_FLOW } from '../src/music/flow'
import { demoSong } from '../src/data/demo'

const S = (...m: [number, string, string?][]): StructureMark[] => m.map(([bar, kind, value]) => ({ bar, kind, ...(value ? { value } : {}) }))
const seq = (structure: StructureMark[] | undefined, bars: number) => computePlaySequence(structure, bars)

describe('Spielfolge', () => {
  it('ohne Zeichen linear', () => {
    expect(seq(undefined, 4)).toEqual({ sequence: [1, 2, 3, 4], warnings: [] })
    expect(seq(S([4, 'final-bar'], [2, 'text', 'Rit.']), 4).sequence).toEqual([1, 2, 3, 4])
    expect(linearSequence(0)).toEqual([])
  })
  it('einfache Wiederholung', () => {
    expect(seq(S([3, 'repeat-start'], [6, 'repeat-end']), 8).sequence).toEqual([1, 2, 3, 4, 5, 6, 3, 4, 5, 6, 7, 8])
  })
  it('Wiederholung ohne repeat-start läuft ab dem Anfang', () => {
    const r = seq(S([4, 'repeat-end']), 6)
    expect(r.sequence).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 5, 6])
    expect(r.warnings).toEqual([])
  })
  it('Wiederholung mit Anzahl', () => {
    expect(seq(S([2, 'repeat-start'], [3, 'repeat-end', '3']), 4).sequence).toEqual([1, 2, 3, 2, 3, 2, 3, 4])
  })
  it('Volta: 1. Klammer beim ersten, 2. beim zweiten Durchgang', () => {
    const r = seq(S([1, 'repeat-start'], [4, 'volta', '1'], [4, 'repeat-end'], [5, 'volta', '2']), 6)
    expect(r.sequence).toEqual([1, 2, 3, 4, 1, 2, 3, 5, 6])
    expect(r.warnings).toEqual([])
  })
  it('Volta über mehrere Takte', () => {
    const r = seq(S([1, 'repeat-start'], [3, 'volta', '1'], [4, 'repeat-end'], [5, 'volta', '2'], [7, 'segno']), 8)
    expect(r.sequence).toEqual([1, 2, 3, 4, 1, 2, 5, 6, 7, 8])
  })
  it('Volta mit Zahlen wie „1.“ und „1,2“', () => {
    const r = seq(S([1, 'repeat-start'], [3, 'volta', '1.'], [3, 'repeat-end'], [4, 'volta', '2.']), 5)
    expect(r.sequence).toEqual([1, 2, 3, 1, 2, 4, 5])
    const r2 = seq(S([1, 'repeat-start'], [3, 'volta', '1,2'], [3, 'repeat-end'], [4, 'volta', '3']), 5)
    expect(r2.sequence).toEqual([1, 2, 3, 1, 2, 3, 1, 2, 4, 5])
  })
  it('dreimal mit drei Klammern', () => {
    const r = seq(S([1, 'repeat-start'], [2, 'volta', '1'], [2, 'repeat-end'], [3, 'volta', '2'], [3, 'repeat-end'], [4, 'volta', '3']), 5)
    expect(r.sequence).toEqual([1, 2, 1, 3, 1, 4, 5])
  })
  it('verschachtelte Wiederholungen setzen die innere zurück', () => {
    const r = seq(S([1, 'repeat-start'], [3, 'repeat-start'], [4, 'repeat-end'], [6, 'repeat-end']), 7)
    expect(r.sequence).toEqual([1, 2, 3, 4, 3, 4, 5, 6, 1, 2, 3, 4, 3, 4, 5, 6, 7])
  })
  it('D.S. al Coda', () => {
    const r = seq(S([2, 'segno'], [5, 'to-coda'], [7, 'ds-al-coda'], [8, 'coda']), 9)
    expect(r.sequence).toEqual([1, 2, 3, 4, 5, 6, 7, 2, 3, 4, 5, 8, 9])
  })
  it('D.C. al Fine', () => {
    expect(seq(S([4, 'fine'], [6, 'dc-al-fine']), 6).sequence).toEqual([1, 2, 3, 4, 5, 6, 1, 2, 3, 4])
    expect(seq(S([4, 'fine'], [6, 'dc']), 6).sequence).toEqual([1, 2, 3, 4, 5, 6, 1, 2, 3, 4])
  })
  it('D.S. al Fine mit Namensvarianten', () => {
    expect(seq(S([2, 'segno'], [3, 'fine'], [5, 'ds_al_fine']), 5).sequence).toEqual([1, 2, 3, 4, 5, 2, 3])
  })
  it('Wiederholungen werden nach D.S. nicht noch einmal gespielt', () => {
    const r = seq(S([1, 'repeat-start'], [2, 'repeat-end'], [1, 'segno'], [4, 'ds']), 4)
    expect(r.sequence).toEqual([1, 2, 1, 2, 3, 4, 1, 2, 3, 4])
  })
  it('Wiederholung mit Volta zusammen mit D.C.', () => {
    const r = seq(S([1, 'repeat-start'], [2, 'volta', '1'], [2, 'repeat-end'], [3, 'volta', '2'], [4, 'dc']), 4)
    expect(r.sequence).toEqual([1, 2, 1, 3, 4, 1, 3, 4])
  })
  it('unpaarige Zeichen: linear mit Warnung', () => {
    const a = seq(S([2, 'repeat-start']), 4)
    expect(a.sequence).toEqual([1, 2, 3, 4])
    expect(a.warnings[0]).toContain('Takt 2')
    const b = seq(S([3, 'volta', '1']), 4)
    expect(b.sequence).toEqual([1, 2, 3, 4])
    expect(b.warnings[0]).toContain('Volta')
    const c = seq(S([3, 'ds']), 4)
    expect(c.sequence).toEqual([1, 2, 3, 4])
    expect(c.warnings[0]).toContain('Segno')
    const d = seq(S([2, 'to-coda']), 4)
    expect(d.sequence).toEqual([1, 2, 3, 4])
    expect(d.warnings.length).toBe(1)
    const e = seq(S([9, 'repeat-end']), 4)
    expect(e.sequence).toEqual([1, 2, 3, 4])
    expect(e.warnings[0]).toContain('außerhalb')
    const f = seq(S([2, 'ds-al-coda'], [1, 'segno']), 4)
    expect(f.warnings[0]).toContain('Coda')
  })
  it('endet immer (auch bei Unsinn)', () => {
    const r = seq(S([1, 'repeat-start'], [2, 'repeat-end', '99999'], [1, 'segno'], [2, 'ds']), 3)
    expect(r.sequence.length).toBeGreaterThan(0)
    expect(r.sequence.length).toBeLessThan(5000)
  })
  it('Demo-Lied: Wiederholung mit 1. und 2. Klammer', () => {
    const r = seq(demoSong.structure, demoSong.bars)
    expect(r.warnings).toEqual([])
    expect(r.sequence.slice(8, 16)).toEqual([9, 10, 11, 12, 9, 10, 11, 13])
    expect(r.sequence[r.sequence.length - 1]).toBe(16)
    expect(describeFlow(r.sequence)).toBe('1–12, 9–11, 13–16')
  })
})

describe('Taktlisten und Fassung', () => {
  it('liest Bereiche', () => {
    expect(parseBarList('10-12, 15', 20)).toEqual({ bars: [10, 11, 12, 15], error: null })
    expect(parseBarList('', 20)).toEqual({ bars: [], error: null })
    expect(parseBarList('3 – 4;6', 8).bars).toEqual([3, 4, 6])
    expect(parseBarList('x', 20).error).toContain('keine Taktangabe')
    expect(parseBarList('5-3', 20).error).toContain('rückwärts')
    expect(parseBarList('21', 20).error).toContain('21')
    expect(parseBarList('0-2', 20).error).not.toBeNull()
  })
  const song = (extra: Partial<SongData> = {}): SongData => ({ ...demoSong, ...extra })
  it('Standard = berechnete Spielfolge', () => {
    const r = resolveFlow(song(), DEFAULT_FLOW, 'B')
    expect(r.sequence).toEqual(r.auto)
  })
  it('Takte weglassen', () => {
    const r = resolveFlow(song({ structure: undefined }), { ...DEFAULT_FLOW, omit: '1-9' }, 'B')
    expect(r.sequence).toEqual([10, 11, 12, 13, 14, 15, 16])
    const r2 = resolveFlow(song(), { ...DEFAULT_FLOW, omit: '9-11' }, 'B')
    expect(r2.sequence).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16])
  })
  it('eigene Folge', () => {
    const r = resolveFlow(song(), { ...DEFAULT_FLOW, mode: 'custom', custom: '10-12, 3-4, 10' }, 'B')
    expect(r.sequence).toEqual([10, 11, 12, 3, 4, 10])
    const bad = resolveFlow(song(), { ...DEFAULT_FLOW, mode: 'custom', custom: '99' }, 'B')
    expect(bad.sequence).toEqual(bad.auto)
    expect(bad.warnings.some((w) => w.includes('Eigene Folge'))).toBe(true)
  })
  it('Pausentakte der eigenen Stimme überspringen', () => {
    const s = song({ structure: undefined, notes: { ...demoSong.notes, B: demoSong.notes.B.filter((n) => n.bar >= 5 && n.bar !== 9) } })
    expect(restBars(s, 'B')).toEqual(new Set([1, 2, 3, 4, 9]))
    const r = resolveFlow(s, { ...DEFAULT_FLOW, skipRests: true }, 'B')
    expect(r.sequence).toEqual([5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16])
    expect(resolveFlow(s, DEFAULT_FLOW, 'B').sequence).toHaveLength(16)
  })
  it('ein Haltebogen in den Folgetakt ist keine Pause', () => {
    const s = song({ structure: undefined, bars: 3, notes: { B: [{ bar: 1, beat: 0, dur: 6, midi: 48 }] }, voices: [{ id: 'B', name: 'Bass' }] })
    expect(restBars(s, 'B')).toEqual(new Set([3]))
  })
  it('Passnummer und Teilbereich', () => {
    const q = [1, 2, 3, 2, 3, 4]
    expect(passInfo(q).map((p) => `${p.time}/${p.times}`)).toEqual(['1/1', '1/2', '1/2', '2/2', '2/2', '1/1'])
    expect(sliceFor(q, 2, 3)).toEqual({ k0: 1, k1: 4 })
    expect(sliceFor(q, 4, 4)).toEqual({ k0: 5, k1: 5 })
    expect(sliceFor(q, 9, 10)).toBeNull()
    expect(sliceFor([10, 11, 12], 1, 11)).toEqual({ k0: 0, k1: 1 })
    expect(isJump(q, 2)).toBe(true)
    expect(isJump(q, 0)).toBe(false)
    expect(isJump(q, 5)).toBe(false)
  })
})
