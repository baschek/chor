import { describe, expect, it } from 'vitest'
import type { SongData } from '../src/data/types'
import { borrowLyrics, buildLayout } from '../src/notation/layout'
import { approxMeasure, barNeeds, computeGeometry } from '../src/notation/render'
import { Spacer, barPos, barRel, breakLines, linearBar, spaceBar, type BarSpace } from '../src/notation/spacing'
import { song as demo } from './helpers'

describe('spaceBar', () => {
  it('ohne Ansprüche bleibt der Takt linear', () => {
    const b = spaceBar(4, 50, [])
    expect(b.width).toBe(200)
    expect(barPos(b, 1)).toBeCloseTo(50)
    expect(barPos(b, 2.5)).toBeCloseTo(125)
  })
  it('schnelle Noten mit breiten Silben rücken auseinander, nichts schrumpft unter die Zeit', () => {
    const needs = [0, 0.25, 0.5, 0.75].map((rel) => ({ rel, to: rel + 0.25, px: 40 }))
    const b = spaceBar(4, 50, needs)
    for (let i = 1; i < 4; i++) expect(barPos(b, i * 0.25) - barPos(b, (i - 1) * 0.25)).toBeGreaterThanOrEqual(40 - 1e-9)
    expect(b.width).toBeGreaterThanOrEqual(200)
    // lange Noten behalten mindestens ihren zeitlichen Platz
    expect(barPos(b, 4) - barPos(b, 1)).toBeGreaterThanOrEqual(3 * 50 - 1e-9)
  })
  it('letzter Anspruch reicht bis zum Taktstrich inklusive Rand (tail)', () => {
    const b = spaceBar(2, 10, [{ rel: 1, to: 2, px: 60 }], 8)
    expect(b.width).toBeGreaterThanOrEqual(barPos(b, 1) + 68 - 1e-9)
  })
  it('ignoriert ungültige Ansprüche', () => {
    const b = spaceBar(4, 50, [{ rel: 5, to: 6, px: 999 }, { rel: 2, to: 2, px: 999 }, { rel: -1, to: 1, px: 999 }])
    expect(b.width).toBe(200)
  })
  it('barPos und barRel sind Umkehrungen (auch außerhalb des Takts)', () => {
    const b = spaceBar(4, 50, [{ rel: 0, to: 0.25, px: 70 }, { rel: 0.25, to: 0.5, px: 70 }, { rel: 2, to: 4, px: 300 }])
    for (const r of [-0.5, 0, 0.1, 0.25, 0.4, 1, 2, 3.3, 4, 4.5]) expect(barRel(b, barPos(b, r))).toBeCloseTo(r, 6)
    for (const x of [-20, 0, 30, 100, b.width, b.width + 40]) expect(barPos(b, barRel(b, x))).toBeCloseTo(x, 6)
  })
  it('barPos ist monoton', () => {
    const b = spaceBar(4, 30, [{ rel: 1, to: 1.25, px: 55 }, { rel: 1.25, to: 4, px: 20 }])
    let last = -Infinity
    for (let r = 0; r <= 4; r += 0.125) { const x = barPos(b, r); expect(x).toBeGreaterThanOrEqual(last); last = x }
  })
})

describe('Spacer', () => {
  const wide: BarSpace = spaceBar(4, 50, [{ rel: 0, to: 0.5, px: 90 }])
  const bars = new Map<number, BarSpace>([[1, wide], [2, linearBar(4, 50)]])
  const sp = new Spacer([1, 2, 1], 4, 50, bars)

  it('Takt-Offsets addieren die Breiten über die Spielfolge (wiederholter Takt zählt doppelt)', () => {
    expect(sp.offsets).toEqual([0, wide.width, wide.width + 200, 2 * wide.width + 200])
    expect(sp.width(0, 3)).toBeCloseTo(2 * wide.width + 200)
    expect(sp.width(1, 2)).toBe(200)
  })
  it('pos und beatAt sind Umkehrungen, auch vor dem Anfang und hinter dem Ende', () => {
    for (const v of [-2, 0, 0.2, 0.5, 3.9, 4, 5.25, 8, 11.5, 12, 14]) expect(sp.beatAt(sp.pos(v))).toBeCloseTo(v, 6)
    for (const x of [-30, 0, 45, 130, 400, sp.offsets[3], sp.offsets[3] + 80]) expect(sp.pos(sp.beatAt(x))).toBeCloseTo(x, 6)
  })
  it('pos ist monoton und stetig an den Taktgrenzen', () => {
    expect(sp.pos(4)).toBeCloseTo(wide.width)
    expect(sp.pos(8)).toBeCloseTo(wide.width + 200)
    let last = -Infinity
    for (let v = -1; v <= 13; v += 0.25) { const x = sp.pos(v); expect(x).toBeGreaterThan(last); last = x }
  })
  it('leere Folge fällt auf linear zurück', () => {
    const e = new Spacer([], 4, 50, new Map())
    expect(e.pos(3)).toBe(150)
    expect(e.beatAt(150)).toBe(3)
  })
})

describe('breakLines', () => {
  const bar = linearBar(4, 50) // 200 px
  const sp = new Spacer([1, 2, 3, 4, 5, 6, 7], 4, 50, new Map())
  it('packt so viele Takte wie passen und streckt auf die volle Breite', () => {
    const lines = breakLines(sp, 0, 6, 450)
    expect(lines.map((l) => [l.kFrom, l.kTo])).toEqual([[0, 2], [2, 4], [4, 6], [6, 7]])
    expect(lines[0].scale).toBeCloseTo(450 / 400)
  })
  it('deckt alle Takte lückenlos ab, mindestens einer je Zeile', () => {
    const lines = breakLines(sp, 1, 5, 120)
    expect(lines.map((l) => [l.kFrom, l.kTo])).toEqual([[1, 2], [2, 3], [3, 4], [4, 5], [5, 6]])
    expect(lines[0].scale).toBeCloseTo(0.6) // zu breiter Einzeltakt wird gestaucht
  })
  it('höchstens maxBars je Zeile', () => {
    const lines = breakLines(sp, 0, 6, 5000, 3)
    expect(lines.map((l) => l.kTo - l.kFrom)).toEqual([3, 3, 1])
  })
  it('letzte Zeile wird nicht stärker gestreckt als die davor', () => {
    const lines = breakLines(sp, 0, 4, 450)
    expect(lines[lines.length - 1].scale).toBeLessThanOrEqual(lines[lines.length - 2].scale + 1e-9)
    expect(lines[lines.length - 1].scale).toBeGreaterThanOrEqual(1)
  })
  it('breite Takte (Text) brechen früher um', () => {
    const wideBars = new Map([[1, wideBar()], [2, wideBar()], [3, wideBar()]])
    const s = new Spacer([1, 2, 3], 4, 50, wideBars)
    expect(breakLines(s, 0, 2, 850).map((l) => l.kTo - l.kFrom)).toEqual([2, 1])
    expect(bar.width).toBe(200)
  })
})
function wideBar(): BarSpace { return spaceBar(4, 50, [{ rel: 0, to: 2, px: 300 }]) }

// Mini-Lied (selbst geschrieben): Sopran mit Text, Alt im gleichen Rhythmus ohne Text, Tenor anders rhythmisiert.
const mini: SongData = {
  title: 'Mini', tempo_bpm: 100, bars: 2, time_signature: '4/4',
  voices: [{ id: 'S', name: 'Sopran', clef: 'treble' }, { id: 'A', name: 'Alt', clef: 'treble' }, { id: 'T', name: 'Tenor', clef: 'treble' }],
  notes: {
    S: [
      { bar: 1, beat: 0, dur: 0.5, midi: 72, lyric: 'Sil-', lyrics: ['Sil-'] }, { bar: 1, beat: 0.5, dur: 0.5, midi: 74, lyric: 'ben', lyrics: ['ben'] },
      { bar: 1, beat: 1, dur: 3, midi: 76, lyric: 'lang', lyrics: ['lang'] },
      { bar: 2, beat: 0, dur: 4, midi: 72, lyric: 'Ruh', lyrics: ['Ruh'] },
    ],
    A: [
      { bar: 1, beat: 0, dur: 0.5, midi: 64 }, { bar: 1, beat: 0.5, dur: 0.5, midi: 65 }, { bar: 1, beat: 1, dur: 3, midi: 67 },
      { bar: 2, beat: 0, dur: 4, midi: 60 },
    ],
    T: [{ bar: 1, beat: 0, dur: 2, midi: 55 }, { bar: 1, beat: 2, dur: 2, midi: 57 }, { bar: 2, beat: 0, dur: 4, midi: 52 }],
  },
}

describe('borrowLyrics', () => {
  const l = buildLayout(mini)
  const [s, a, t] = l.voices
  it('Stimme mit gleichem Rhythmus liest den Text der Textstimme mit', () => {
    expect(a.lyricItems).toHaveLength(0)
    expect(a.readLyricsByBar.get(1)?.map((x) => x.lyrics[0])).toEqual(['Sil-', 'ben', 'lang'])
    expect(a.readLyricsByBar.get(2)?.map((x) => x.lyrics[0])).toEqual(['Ruh'])
  })
  it('anders rhythmisierter Takt bekommt keinen Text, gleicher Takt schon', () => {
    expect(t.readLyricsByBar.has(1)).toBe(false)
    expect(t.readLyricsByBar.get(2)?.[0].lyrics[0]).toBe('Ruh')
  })
  it('Stimme mit eigenem Text behält ihn', () => {
    expect(s.readLyricsByBar).toBe(s.lyricsByBar)
  })
  it('ohne Textstimme passiert nichts', () => {
    const voices = buildLayout({ ...mini, notes: { S: mini.notes.A, A: mini.notes.A, T: mini.notes.T } }).voices
    borrowLyrics(voices)
    expect(voices.every((v) => v.readLyricsByBar.size === 0)).toBe(true)
  })
})

describe('barNeeds', () => {
  const l = buildLayout(mini)
  const geo = (lyricsAll: boolean) => computeGeometry(l, 'S', 900, { showOthers: true, lyricsAll, measure: approxMeasure })
  const rows = (lyricsAll: boolean) => geo(lyricsAll).rows

  it('liefert Ansprüche je Note und Silbe, alle innerhalb des Takts', () => {
    const needs = barNeeds(l, rows(false), 1, approxMeasure, false)
    expect(needs.length).toBeGreaterThan(0)
    for (const n of needs) { expect(n.rel).toBeGreaterThanOrEqual(0); expect(n.to).toBeGreaterThan(n.rel); expect(n.to).toBeLessThanOrEqual(4); expect(n.px).toBeGreaterThan(0) }
  })
  it('breite Silben auf kurzen Noten erzwingen mehr Platz als die Zeit allein', () => {
    const own = rows(false).find((r) => r.id === 'S')
    expect(own?.lyricPx).toBeGreaterThan(0)
    const lyric = barNeeds(l, rows(false), 1, () => 120, false).find((n) => n.rel === 0 && n.to === 0.5 && n.px >= 120)
    expect(lyric).toBeDefined()
    const b = spaceBar(4, 40, barNeeds(l, rows(false), 1, () => 120, false))
    expect(barPos(b, 0.5)).toBeGreaterThanOrEqual(120 - 1e-9)
  })
  it('Text bei allen Stimmen fügt Ansprüche der anderen Stimmen hinzu', () => {
    const without = barNeeds(l, rows(false), 1, () => 100, false).filter((n) => n.px >= 100).length
    const withAll = barNeeds(l, rows(true), 1, () => 100, true).filter((n) => n.px >= 100).length
    expect(withAll).toBeGreaterThan(without)
  })
  it('Stimmen ohne Text haben nur Notenansprüche (kleiner als eine Silbe)', () => {
    const needs = barNeeds(l, rows(false).filter((r) => r.id !== 'S'), 2, () => 500, false)
    expect(needs.every((n) => n.px < 500)).toBe(true)
  })
  it('Demo-Übung: Geometrie liefert für jeden Takt eine Breite, die die lineare nie unterschreitet', () => {
    const lay = buildLayout(demo)
    const g = computeGeometry(lay, 'B', 1200, { showOthers: true, measure: approxMeasure })
    for (let k = 0; k < demo.bars; k++) expect(g.space.width(k, k + 1)).toBeGreaterThanOrEqual(lay.bpb * g.ppb - 1e-6)
  })
})
