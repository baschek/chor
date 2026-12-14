import { describe, expect, it } from 'vitest'
import type { SongData } from '../src/data/types'
import { borrowLyrics, buildLayout } from '../src/notation/layout'
import { parseSyllable, placeSyllables, type SylItem } from '../src/notation/lyrics'
import { approxMeasure, computeGeometry, noteNeeds, xAt, type DrawState } from '../src/notation/render'
import { breakLines, lineLayout, requiredPpb, solvePpb } from '../src/notation/spacing'
import { song as demo } from './helpers'

describe('Dichte (ppb)', () => {
  it('requiredPpb: engste Stelle bestimmt, ungültige Ansprüche zählen nicht', () => {
    expect(requiredPpb([])).toBe(0)
    expect(requiredPpb([{ rel: 0, to: 1, px: 40 }, { rel: 1, to: 1.25, px: 30 }, { rel: 2, to: 2, px: 999 }])).toBeCloseTo(120)
  })
  it('solvePpb: kleinster passender Wert, gedeckelt', () => {
    expect(solvePpb(10, 100, (p) => p >= 37)).toBeCloseTo(37, 1)
    expect(solvePpb(10, 100, (p) => p >= 5)).toBe(10)
    expect(solvePpb(10, 100, () => false)).toBe(100)
  })
  it('lineLayout: Takte je Zeile aus Breite, mindestens einer, Zeile füllt die Breite genau', () => {
    const a = lineLayout(1600, 4, 100) // 400 px je Takt
    expect(a.bars).toBe(4)
    expect(a.ppb).toBeCloseTo(100)
    const b = lineLayout(1600, 4, 130) // 520 px je Takt → drei, dann auf 1600/12 angehoben
    expect(b.bars).toBe(3)
    expect(b.ppb).toBeCloseTo(1600 / 12)
    const c = lineLayout(300, 4, 500) // zu eng: trotzdem ein Takt
    expect(c.bars).toBe(1)
    expect(c.ppb).toBeCloseTo(75)
  })
  it('breakLines: gleich lange Zeilen, nur die letzte kürzer und nicht gestreckt', () => {
    const lines = breakLines(2, 10, 4)
    expect(lines.map((l) => [l.kFrom, l.kTo])).toEqual([[2, 6], [6, 10], [10, 11]])
    expect(breakLines(0, 2, 0).map((l) => l.kTo - l.kFrom)).toEqual([1, 1, 1])
  })
})

describe('placeSyllables', () => {
  const measure = (t: string, px: number) => t.length * px * 0.5
  const item = (anchor: number, text: string, chain = 0): SylItem => ({ anchor, left: anchor - 4, span: 20, syl: parseSyllable(text)!, chain })
  const place = (items: SylItem[], px = 20) => placeSyllables(items, px, measure)

  it('genug Platz: jede Silbe mittig unter ihrer Note, volle Schrift, ohne Überlappung', () => {
    const { placed, ok } = place([item(50, 'ab'), item(150, 'cde'), item(250, 'f')])
    expect(ok).toBe(true)
    placed.forEach((p, i) => { expect(p.shift).toBeCloseTo(0); expect(p.px).toBe(20); expect(p.x + p.w / 2).toBeCloseTo([50, 150, 250][i]) })
  })
  it('Platzmangel: Silben rücken zur Seite, Reihenfolge bleibt, Mindestabstand 0,3 em, Verschiebung begrenzt, Schrift bleibt', () => {
    // fünf Silben à 30 px, Noten nur 28 px auseinander: braucht etwas Verschiebung
    const items = [0, 1, 2, 3, 4].map((i) => item(100 + i * 28, 'abc'))
    const { placed, ok } = place(items)
    expect(ok).toBe(true)
    for (let i = 1; i < placed.length; i++) expect(placed[i].x - (placed[i - 1].x + placed[i - 1].w)).toBeGreaterThanOrEqual(0.3 * 20 - 1e-6)
    expect(placed.every((p) => Math.abs(p.shift) <= 1.5 * p.px + 1e-6)).toBe(true)
    expect(placed.some((p) => Math.abs(p.shift) > 1)).toBe(true)
    expect(placed.every((p) => p.px === 20)).toBe(true)
    // symmetrisch um die Mitte
    expect(placed[0].shift).toBeLessThan(0)
    expect(placed[4].shift).toBeGreaterThan(0)
  })
  it('mehr Platzmangel: nur der enge Abschnitt wird kleiner, nie unter 70 %', () => {
    const tight = [0, 1, 2, 3, 4, 5].map((i) => item(100 + i * 14, 'abcd'))
    const far = [item(600, 'xy'), item(700, 'zz')]
    const { placed } = place([...tight, ...far])
    expect(placed.slice(0, 6).every((p) => p.px < 20 && p.px >= 14 - 1e-9)).toBe(true)
    expect(placed.slice(6).every((p) => p.px === 20)).toBe(true)
  })
  it('aussichtslos: Schrift bei 70 %, Silben dürfen minimal überlappen, Verschiebung bleibt begrenzt', () => {
    const items = Array.from({ length: 12 }, (_, i) => item(100 + i * 5, 'abcdef'))
    const { placed, ok } = place(items)
    expect(ok).toBe(false)
    expect(placed.every((p) => Math.abs(p.px - 14) < 1e-9 && Math.abs(p.shift) <= 1.5 * 14 + 1e-6)).toBe(true)
    for (let i = 1; i < placed.length; i++) expect(placed[i].x).toBeGreaterThanOrEqual(placed[i - 1].x - 1e-6) // Reihenfolge bleibt
  })
  it('Ketten sind unabhängig, Melisma hat keinen Text und bleibt an der Note', () => {
    const { placed } = place([item(100, 'abcd', 0), item(110, 'abcd', 1), { anchor: 120, left: 116, span: 30, syl: parseSyllable('_')!, chain: 1 }])
    expect(placed[0].shift).toBeCloseTo(0)
    expect(placed[1].shift).toBeCloseTo(0)
    expect(placed[2].x).toBe(116)
  })
  it('Bindestrich-Silben lassen mehr Abstand (Platz für den Strich)', () => {
    const a = place([item(100, 'ab'), item(120, 'cd')]).placed
    const b = place([item(100, 'ab-'), item(120, 'cd')]).placed
    expect(b[1].x - (b[0].x + b[0].w)).toBeGreaterThan(a[1].x - (a[0].x + a[0].w) - 1e-9)
  })
})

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

// Dichter Text (selbst geschrieben): acht Achtel mit langen Wörtern, dann ein ruhiger Takt, dann wieder dicht.
const words = ['Sil', 'ben-', 'lauf', 'schnell-', 'ste', 'Zun-', 'gen-', 'brecher']
const dense: SongData = {
  title: 'Dicht', tempo_bpm: 80, bars: 4, time_signature: '4/4',
  voices: [{ id: 'S', name: 'Sopran', clef: 'treble' }, { id: 'B', name: 'Bass', clef: 'bass' }],
  notes: {
    S: [1, 2, 3, 4].flatMap((bar) => (bar === 2 || bar === 4
      ? [0, 1, 2, 3].map((b) => ({ bar, beat: b, dur: 1, midi: 70 + b }))
      : [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ bar, beat: i * 0.5, dur: 0.5, midi: 70 + i })))),
    B: [1, 2, 3, 4].flatMap((bar) => (bar === 2 || bar === 4
      ? ['la', 'le', 'li', 'lo'].map((t, b) => ({ bar, beat: b, dur: 1, midi: 48 + b, lyric: t, lyrics: [t] }))
      : words.map((t, i) => ({ bar, beat: i * 0.5, dur: 0.5, midi: 48 + (i % 5), lyric: t, lyrics: [t] })))),
  },
}
const quarters = [1, 2, 3, 4].flatMap((bar) => [0, 1, 2, 3].map((b) => ({ bar, beat: b, dur: 1, midi: 48 + b, lyric: 'la', lyrics: ['la'] })))
const sparse: SongData = { ...dense, title: 'Locker', notes: { S: quarters.map(({ lyric: _l, lyrics: _s, ...n }) => n), B: quarters } }

describe('lineare Zeit und Dichte', () => {
  const dl = buildLayout(dense)
  const sl = buildLayout(sparse)
  const wide = (t: string, px: number) => t.length * px * 0.8 // breite Schrift, damit der Text die Dichte bestimmt
  const opts = { showOthers: true, measure: wide, measureKey: 'wide' }
  const st = (geo: ReturnType<typeof computeGeometry>, startBeat: number): Pick<DrawState, 'geo' | 'startBeat' | 'anchorX'> => ({ geo, startBeat, anchorX: 200 })

  it('x ist linear im Schlag: gleiche Takte gleich breit, gleiche Schritte gleich lang, unabhängig vom Startpunkt und vom Text', () => {
    for (const lay of [dl, sl]) {
      const g = computeGeometry(lay, 'B', 1400, opts)
      const w = (k: number, from: number) => xAt(st(g, from), (k + 1) * 4) - xAt(st(g, from), k * 4)
      for (let k = 0; k < 4; k++) expect(w(k, 0)).toBeCloseTo(4 * g.ppb, 9)
      for (const b of [0, 1.3, 5]) expect(xAt(st(g, b), b + 1) - xAt(st(g, b), b)).toBeCloseTo(g.ppb, 9)
      expect(xAt(st(g, 3), 3)).toBe(200)
      // Rückrechnung: Schlag aus Pixel
      const beatAt = (x: number, from: number) => from + (x - 200) / g.ppb
      expect(beatAt(xAt(st(g, 2), 7.25), 2)).toBeCloseTo(7.25, 9)
    }
  })
  it('Laufband: dichter Text hebt ppb über den Grundwert, lockerer nicht', () => {
    const d = computeGeometry(dl, 'B', 1400, opts)
    const s = computeGeometry(sl, 'B', 1400, opts)
    expect(d.ppb).toBeGreaterThan(s.ppb)
    expect(d.need.comfy).toBeGreaterThan(d.need.notes)
    expect(s.ppb).toBeCloseTo(Math.max(34, Math.min(84, (1400 - s.leftW) / (4 * 4.6))))
    const narrow = computeGeometry(dl, 'B', 390, opts) // Handy: das Band scrollt, die Dichte folgt dem Text statt Silben zu stauchen
    expect(narrow.ppb).toBeCloseTo(narrow.need.comfy)
  })
  it('Dichte ohne Text: bestimmt nur durch die Noten, nie unter dem Grundwert', () => {
    const none = computeGeometry(dl, 'S', 1400, opts)
    expect(none.need.comfy).toBe(none.need.notes)
    expect(none.need.notes).toBeGreaterThan(0)
  })
  it('Zeilenansicht: alle Zeilen gleich viele Takte, Zeile füllt die Breite, locker = Grundwert (vier Takte), dicht = weniger Takte', () => {
    const s = computeGeometry(sl, 'B', 1900, { ...opts, line: true })
    expect(s.lineBars).toBe(4)
    const d = computeGeometry(dl, 'B', 1900, { ...opts, line: true })
    expect(d.lineBars).toBeLessThan(4)
    expect(d.lineBars).toBeGreaterThanOrEqual(1)
    for (const g of [s, d]) {
      expect(g.leftW + g.lineBars * 4 * g.ppb).toBeCloseTo(1900 - 12, 6)
      expect(g.ppb).toBeGreaterThanOrEqual(g.need.comfy - 1e-6)
    }
  })
  it('Zeilenansicht: wächst mit dichtem Text bis höchstens ein Takt je Zeile, dann „passt nicht“ (Laufband-Fallback)', () => {
    const wide = computeGeometry(dl, 'B', 1900, { ...opts, line: true })
    expect(wide.fits).toBe(true)
    const phone = computeGeometry(dl, 'B', 390, { ...opts, line: true })
    expect(phone.lineBars).toBe(1)
    expect(phone.fits).toBe(false)
    expect(phone.ppb * 4).toBeCloseTo(390 - phone.leftW - 12, 6)
  })
  it('statisch: Grundwert füllt die Breite, dichter Text hebt ppb darüber (Fläche wird breiter)', () => {
    const s = computeGeometry(sl, 'B', 1400, { ...opts, fitBars: 4, range: { k0: 0, k1: 3 } })
    expect(s.leftW + s.barPad + 24 + 4 * 4 * s.ppb).toBeLessThanOrEqual(1400 + 1e-6)
    const d = computeGeometry(dl, 'B', 1400, { ...opts, fitBars: 4, range: { k0: 0, k1: 3 } })
    expect(d.ppb).toBeGreaterThan(s.ppb)
    expect(d.ppb).toBeGreaterThanOrEqual(d.need.min - 1e-6)
  })
  it('nur der sichtbare Ausschnitt zählt: ein ruhiger Takt allein braucht weniger als das dichte Lied', () => {
    const calm = computeGeometry(dl, 'B', 1400, { ...opts, fitBars: 1, range: { k0: 1, k1: 1 }, measureKey: 'calm' })
    const busy = computeGeometry(dl, 'B', 1400, { ...opts, fitBars: 1, range: { k0: 0, k1: 0 }, measureKey: 'busy' })
    expect(calm.need.comfy).toBeLessThan(busy.need.comfy)
  })
  it('Silben: bei der gewählten Dichte (Zeile, Ausschnitt) überlappen sie nicht, Reihenfolge bleibt, Verschiebung begrenzt', () => {
    const g = computeGeometry(dl, 'B', 1900, { ...opts, line: true, range: { k0: 0, k1: 3 } })
    const row = g.rows.find((r) => r.own)!
    const byK = g.lyrics.get('B')!
    const all = [0, 1, 2, 3].flatMap((k) => (byK.get(k) ?? []).map((p) => ({ ...p, line: Math.floor(k / g.lineBars) }))).filter((p) => !p.syl.melisma)
    expect(all).toHaveLength(2 * 8 + 2 * 4) // Takt 1 und 3: acht, Takt 2 und 4: vier
    for (let i = 1; i < all.length; i++) {
      if (all[i].line !== all[i - 1].line) continue // neue Zeile: neue Kette
      expect(all[i].x).toBeGreaterThanOrEqual(all[i - 1].x + all[i - 1].w - 1e-6)
    }
    expect(all.every((p) => Math.abs(p.shift) <= 1.5 * p.px + 1e-6 && p.px >= 0.7 * row.lyricPx - 1e-6)).toBe(true)
  })
  it('Text bei allen Stimmen: die mitlesende Stimme bekommt eigene, kleinere Silben', () => {
    const g = computeGeometry(dl, 'S', 1900, { ...opts, lyricsAll: true, measureKey: 'all' })
    expect(g.lyrics.get('B')?.size).toBeGreaterThan(0)
    expect(g.rows.find((r) => r.id === 'B')!.lyricPx).toBeGreaterThan(0)
    const off = computeGeometry(dl, 'S', 1900, { ...opts, lyricsAll: false, measureKey: 'off' })
    expect(off.lyrics.size).toBe(0)
  })
  it('Cursorgeschwindigkeit: gleiche Zeit, gleiche Strecke – in jedem Takt, auch mit Text', () => {
    const g = computeGeometry(dl, 'B', 1400, opts)
    const dt = 0.37 // Schläge je Messintervall
    const deltas = [0, 4, 8, 12, 1.1].map((b) => xAt(st(g, 0), b + dt) - xAt(st(g, 0), b))
    for (const d of deltas) expect(d).toBeCloseTo(dt * g.ppb, 9)
  })
})

describe('noteNeeds', () => {
  const l = buildLayout(mini)
  const rows = computeGeometry(l, 'S', 900, { showOthers: true, measure: approxMeasure }).rows
  it('liefert Ansprüche je Note, alle innerhalb des Takts', () => {
    const needs = noteNeeds(l, rows, 1)
    expect(needs.length).toBeGreaterThan(0)
    for (const n of needs) { expect(n.rel).toBeGreaterThanOrEqual(0); expect(n.to).toBeGreaterThan(n.rel); expect(n.to).toBeLessThanOrEqual(4); expect(n.px).toBeGreaterThan(0) }
  })
  it('Demo-Übung: ppb nie unter dem, was die Noten allein brauchen', () => {
    const lay = buildLayout(demo)
    const g = computeGeometry(lay, 'B', 1200, { showOthers: true, measure: approxMeasure })
    expect(g.ppb).toBeGreaterThanOrEqual(g.need.notes - 1e-6)
  })
})
