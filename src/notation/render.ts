// Zeichnet das Notenband (Canvas 2D) aus einem SongLayout. SMuFL-Glyphen aus Bravura, Linien und Flächen selbst.
// Die Zeit ist linear: x = anchorX + (Schlag − startBeat) · ppb, eine Dichte ppb für alles (siehe spacing.ts). Silben rücken bei Platzmangel
// unter ihren Noten zur Seite oder werden kleiner (siehe lyrics.ts), Noten bleiben, wo die Zeit sie hinsetzt.
// Gezeichnet wird nur, was im Fenster liegt.
import type { SongData } from '../data/types'
import { resultKey, visibleBars, type LyricItem, type NoteItem, type RestItem, type SongLayout, type VoiceLayout } from './layout'
import { passInfo } from '../music/flow'
import { FONT, G, glyph, timeSigDigits, W } from './smufl'
import { keyAlterations, keySigPosition } from './pitch'
import { placeSyllables, syllableForPass, type SylItem, type SylPlaced } from './lyrics'
import { lineLayout, requiredPpb, solvePpb, type Need } from './spacing'

export interface Palette {
  bg: string; ink: string; grey: string; line: string; faint: string; hit: string; near: string; octave: string; drift: string; tint: string
}
export function readPalette(el: HTMLElement): Palette {
  const s = getComputedStyle(el)
  const g = (n: string, d: string) => s.getPropertyValue(n).trim() || d
  return {
    bg: g('--bg', '#F3F3EF'), ink: g('--ink', '#101010'), grey: g('--grey', '#66665F'), line: g('--line', '#CFCFC6'), faint: g('--faint', '#C2C2BA'),
    hit: g('--hit', '#1F4FE0'), near: g('--near', '#00A8A0'), octave: g('--oct', '#F5C400'), drift: g('--drift', '#FF5A1F'), tint: g('--tint', 'rgba(16,16,16,0.05)'),
  }
}

export type ResultStatus = 'hit' | 'near' | 'octave' | 'wrong' | 'missed'
export interface ResultMark { status: ResultStatus; sungMidi: number | null }

export interface Row {
  id: string; own: boolean; sp: number; top: number; height: number; staffTop: number; staffBottom: number; markY: number; layout: VoiceLayout
  /** Schriftgröße des Liedtexts (0 = keiner) und Grundlinie */
  lyricPx: number; lyricBase: number
}
export interface Geometry {
  width: number; height: number; leftW: number; header: number; compact: boolean; spOwn: number; spOther: number; barPad: number
  /** Pixel je Schlag, für das ganze Lied gleich */
  ppb: number
  rows: Row[]
  /** Silben je Zeile und Folgetakt (x in Pixeln ab Schlag 0, also x = ppb · Schlag) */
  lyrics: Map<string, Map<number, SylPlaced[]>>
  /** Dichte, die die engsten Stellen brauchen: bei 80 % Schrift (Planung) und bei 70 % (äußerstes Maß) */
  need: { notes: number; comfy: number; min: number }
  /** Zeilenansicht: Takte je Zeile (0 sonst) */
  lineBars: number
  /** die engsten Stellen passen auch bei 70 % Schrift in ppb */
  fits: boolean
}

/** Textbreite in Pixeln (im Canvas `measureText`); ohne Canvas eine Näherung. */
export type Measure = (text: string, px: number, own: boolean) => number
export const approxMeasure: Measure = (t, px) => t.length * px * 0.56

export interface GeometryOpts {
  showOthers: boolean
  /** feste Taktzahl im Fenster (statische Ansicht) */
  fitBars?: number
  ownHeightScale?: number
  /** Spielfolge (gedruckte Takte); ohne Angabe Takt 1 … n */
  seq?: number[]
  /** Liedtext auch unter den anderen Stimmen (zum Mitlesen) */
  lyricsAll?: boolean
  /** andere Stimmen klein und eng (Zeilenansicht) */
  tight?: boolean
  /** Linienabstand der eigenen Stimme überschreiben (zum Einpassen in die Höhe) */
  spOwn?: number
  measure?: Measure
  /** ändert sich, wenn die Schriften geladen sind (Breiten neu messen); gehört zu `measure` und gehört in den Zwischenspeicher-Schlüssel */
  measureKey?: string
  /** Zeilenansicht: Takte je Zeile ergeben sich aus der Breite (mindestens einer) */
  line?: boolean
  /** Übungsbereich (Folge-Indizes, einschließlich): nur dort zählen die engen Stellen; sonst das ganze Lied bzw. in der statischen Ansicht das Fenster */
  range?: { k0: number; k1: number }
}

export const LYRIC_OWN = (compact: boolean) => (compact ? 19 : 25)
export const LYRIC_OTHER = (compact: boolean) => (compact ? 11 : 13)
const lyricFont = (px: number, own: boolean) => `${own ? 600 : 500} ${px}px 'Archivo Variable', 'Helvetica Neue', Arial, sans-serif`
export const canvasMeasure = (ctx: CanvasRenderingContext2D): Measure => (t, px, own) => { ctx.font = lyricFont(px, own); return ctx.measureText(t).width }

/** Text, der unter einer Zeile steht: eigene Stimme ihr Text, andere nur mit `lyricsAll` (eigener oder übernommener Text). */
export function rowLyrics(v: VoiceLayout, own: boolean, lyricsAll: boolean): Map<number, LyricItem[]> | null {
  if (own) return v.lyricItems.length ? v.lyricsByBar : null
  if (!lyricsAll || !v.readLyricsByBar.size) return null
  return v.readLyricsByBar
}

export function computeGeometry(layout: SongLayout, ownId: string, width: number, o: GeometryOpts): Geometry {
  const compact = width < 760
  const spOwn = o.spOwn ?? (compact ? 10 : 14)
  const spOther = o.tight ? (compact ? 3.6 : 4.4) : compact ? 4 : 5.5
  const barPad = Math.round(spOwn * 1.4)
  const sigs = Math.abs(layout.fifths)
  const leftW = Math.round((compact ? 56 : 72) + (3.2 + 1.05 * sigs + 2.4) * spOwn)
  const header = compact ? 38 : 44
  const rows: Row[] = []
  let y = header
  for (const v of layout.voices) {
    const own = v.id === ownId
    if (!own && !o.showOthers) continue
    const sp = own ? spOwn : spOther
    const top = y
    const pad = own ? 2.4 * sp : (o.tight ? 1.9 : 3.2) * sp
    const staffTop = top + pad
    const staffBottom = staffTop + 4 * sp
    const lyr = rowLyrics(v, own, !!o.lyricsAll)
    const lyricPx = lyr ? (own ? LYRIC_OWN(compact) : LYRIC_OTHER(compact)) : 0
    const markY = staffBottom + 1.6 * sp
    const height = (own ? pad + 4 * sp + 2.2 * sp + 22 : pad * 2 + 4 * sp) + (lyricPx ? lyricPx + (own ? 10 : 4) : 0)
    const lyricBase = own ? markY + Math.max(8, 0.85 * sp) + 8 + lyricPx * 0.8 : staffBottom + pad * 0.6 + lyricPx * 0.9
    rows.push({ id: v.id, own, sp, top, height, staffTop, staffBottom, markY, layout: v, lyricPx, lyricBase })
    y += height
  }
  const bpb = layout.bpb
  const seq = o.seq ?? Array.from({ length: layout.bars }, (_, i) => i + 1)
  const kA = Math.max(0, o.range?.k0 ?? 0)
  const kB = Math.min(seq.length - 1, o.range?.k1 ?? seq.length - 1)
  const measure = o.measure ?? approxMeasure
  const rowsKey = `${ownId}|${o.showOthers}|${o.lyricsAll}|${o.tight}|${spOwn}|${compact}|${o.measureKey ?? ''}`
  const need = densityFor(layout, rows, seq, kA, kB, !!o.lyricsAll, measure, `${rowsKey}|${seq.join(',')}|${kA}|${kB}`)
  let ppb: number
  let lineBars = 0
  if (o.line) {
    // Zeilenansicht: Grundwert wie früher (etwa vier Takte je Zeile), angehoben auf das, was die engen Stellen brauchen, gedeckelt durch die Breite (ein Takt)
    const avail = width - leftW - 12
    const L = lineLayout(avail, bpb, Math.max(avail / (lineBarsFor(width) * bpb), need.comfy))
    ppb = L.ppb; lineBars = L.bars
  } else if (o.fitBars) {
    // feste Taktzahl im Fenster (statische Ansicht): so breit wie es passt, mindestens so dicht, dass der Text bei der kleinsten Schrift (70 %) noch Platz hat;
    // braucht er mehr als die Breite, wird die Fläche breiter und scrollt
    ppb = Math.max(14, (width - leftW - barPad - 24) / (o.fitBars * bpb), need.min)
  } else {
    // Laufband: Grundwert wie früher, angehoben bis zu den engen Stellen (das Band scrollt, die Breite deckelt hier nicht)
    const base = Math.max(34, Math.min(84, (width - leftW) / (bpb * 4.6)))
    ppb = Math.max(base, need.comfy)
  }
  const breaks = o.line ? { k0: kA, n: lineBars } : null
  const lyrics = lyricsFor(layout, rows, seq, ppb, !!o.lyricsAll, measure, breaks, `${rowsKey}|${seq.join(',')}|${Math.round(ppb * 1000)}|${breaks ? `${breaks.k0}/${breaks.n}` : ''}`)
  return { width, height: Math.ceil(y + 6), leftW, header, compact, spOwn, spOther, barPad, ppb, rows, lyrics, need, lineBars, fits: need.min <= ppb * 1.02 }
}

const ACC_W = (a: number) => (a > 0 ? W.accidentalSharp : a < 0 ? W.accidentalFlat : W.accidentalNatural)

/** Mindestplatz einer Note bis zur nächsten derselben Stimme: Kopf, Punkt, Fähnchen, kleine Lücke und das Vorzeichen der nächsten Note. */
function noteNeed(n: NoteItem, sp: number, nextAcc: number | null): number {
  const flag = n.piece.value === 'eighth' || n.piece.value === 'sixteenth'
  const w = (n.piece.value === 'whole' ? W.noteheadWhole : W.noteheadBlack) + (n.piece.dots ? 0.8 : 0) + (flag && n.stemUp ? 0.9 : 0) + 0.7
  return (w + (nextAcc !== null ? ACC_W(nextAcc) + 0.35 : 0)) * sp
}

/** Ansprüche der Noten und Pausen eines gedruckten Takts aus allen sichtbaren Zeilen (Silben: siehe `rowSyllables`). */
export function noteNeeds(layout: SongLayout, rows: Row[], bar: number): Need[] {
  const bpb = layout.bpb
  const b0 = (bar - 1) * bpb
  const out: Need[] = []
  for (const row of rows) {
    const v = row.layout
    const accPx = (acc: number | null | undefined) => (acc !== null && acc !== undefined ? (ACC_W(acc) + 0.35) * row.sp : 0)
    type Ev = { rel: number; acc: number | null; base: number }
    const evs: Ev[] = [
      ...(v.notesByBar.get(bar) ?? []).map((n) => ({ rel: n.start - b0, acc: n.accidental, base: noteNeed(n, row.sp, null) })),
      ...(v.restsByBar.get(bar) ?? []).filter((r) => !r.wholeBar).map((r) => ({ rel: r.start - b0, acc: null, base: 1.5 * row.sp })),
    ].sort((a, b) => a.rel - b.rel)
    evs.forEach((e, i) => { const next = evs[i + 1]; out.push({ rel: e.rel, to: next ? next.rel : bpb, px: e.base + accPx(next?.acc) }) })
  }
  return out
}

/** Silben einer Zeile über die Folgetakte kFrom … kTo, in Pixeln ab Schlag 0 (x = ppb · Schlag). Eine Kette je Notenzeile; `breaks` trennt die Ketten an den Zeilenanfängen. */
export function rowSyllables(layout: SongLayout, row: Row, seq: number[], kFrom: number, kTo: number, ppb: number, lyricsAll: boolean, breaks: { k0: number; n: number } | null): { items: SylItem[]; ks: number[] } {
  const bpb = layout.bpb
  const lyr = rowLyrics(row.layout, row.own, lyricsAll)
  const items: SylItem[] = []
  const ks: number[] = []
  if (!lyr) return { items, ks }
  const info = passInfo(seq)
  for (let k = Math.max(0, kFrom); k <= Math.min(seq.length - 1, kTo); k++) {
    const bar = seq[k]
    const shift = (k - (bar - 1)) * bpb
    for (const l of [...(lyr.get(bar) ?? [])].sort((a, b) => a.start - b.start)) {
      const syl = syllableForPass(l.lyrics, info[k]?.time ?? 1)
      if (!syl) continue
      const left = (l.start + shift) * ppb
      items.push({ anchor: left + 0.55 * row.sp, left, span: l.dur * ppb, syl, chain: breaks ? Math.floor((k - breaks.k0) / breaks.n) : 0 })
      ks.push(k)
    }
  }
  return { items, ks }
}

type Cache<T> = WeakMap<SongLayout, Map<string, T>>
function cached<T>(c: Cache<T>, layout: SongLayout, key: string, make: () => T): T {
  let m = c.get(layout)
  if (!m) { m = new Map(); c.set(layout, m) }
  const hit = m.get(key)
  if (hit) return hit
  const v = make()
  if (m.size > 16) m.clear()
  m.set(key, v)
  return v
}

const SYL_PLAN = 0.8 // Planungsstufe: bei so verkleinerter Schrift sollen die engen Stellen passen, damit nach unten (70 %) noch Reserve bleibt
const SYL_FLOOR = 0.7
const MAX_PPB = 1200
const densityCache: Cache<{ notes: number; comfy: number; min: number }> = new WeakMap()

/** Dichte (Pixel je Schlag), die Noten allein und Noten mit Silben (bei 80 % bzw. 70 % Schrift) in den Folgetakten kA … kB brauchen. */
function densityFor(layout: SongLayout, rows: Row[], seq: number[], kA: number, kB: number, lyricsAll: boolean, measure: Measure, key: string) {
  return cached(densityCache, layout, key, () => {
    const needs: Need[] = []
    for (const bar of new Set(seq.slice(kA, kB + 1))) needs.push(...noteNeeds(layout, rows, bar))
    const notes = requiredPpb(needs)
    const textRows = rows.filter((r) => r.lyricPx > 0)
    const level = (lv: number) => {
      if (!textRows.length) return notes
      return solvePpb(notes, Math.max(notes, MAX_PPB), (ppb) => textRows.every((r) => {
        const { items } = rowSyllables(layout, r, seq, kA, kB, ppb, lyricsAll, null)
        return placeSyllables(items, r.lyricPx, (t, px) => measure(t, px, r.own), { levels: [lv] }).ok
      }))
    }
    const comfy = level(SYL_PLAN)
    return { notes, comfy, min: Math.min(comfy, level(SYL_FLOOR)) }
  })
}

const lyricCache: Cache<Map<string, Map<number, SylPlaced[]>>> = new WeakMap()

function lyricsFor(layout: SongLayout, rows: Row[], seq: number[], ppb: number, lyricsAll: boolean, measure: Measure, breaks: { k0: number; n: number } | null, key: string) {
  return cached(lyricCache, layout, key, () => {
    const out = new Map<string, Map<number, SylPlaced[]>>()
    for (const r of rows) {
      if (!r.lyricPx) continue
      const { items, ks } = rowSyllables(layout, r, seq, 0, seq.length - 1, ppb, lyricsAll, breaks)
      const { placed } = placeSyllables(items, r.lyricPx, (t, px) => measure(t, px, r.own))
      const byK = new Map<number, SylPlaced[]>()
      placed.forEach((p, i) => { const l = byK.get(ks[i]); if (l) l.push(p); else byK.set(ks[i], [p]) })
      out.set(r.id, byK)
    }
    return out
  })
}

export interface DrawState {
  geo: Geometry
  pal: Palette
  layout: SongLayout
  song: SongData
  /** Spielfolge: gedruckte Takte in Spielreihenfolge; die Zeit des Bandes läuft in Folgetakten */
  seq: number[]
  startBeat: number
  anchorX: number
  showLesekopf: boolean
  /** Bereich (Folge-Schläge), außerhalb dunkler */
  range?: { from: number; to: number }
  results?: Map<string, ResultMark>
  drifts?: { beat: number; label: string }[]
  /** Hervorhebung (Liedprüfung): Takte [from, to] einer Stimme */
  mark?: { fromBeat: number; toBeat: number; voice: string; label?: string }
  sung?: { beat: number; midi: number; /** Stift absetzen (Lücke > 150 ms) */ brk?: boolean }[]
  /** Zeilenansicht: Position des Cursors (Folge-Schlag); das Band steht, nichts wird abgedunkelt */
  cursorBeat?: number
  countIn?: string | null
  hatch?: CanvasPattern | null
  /** Zahl der Wiederholung für Beschriftung */
  pageLabel?: string
}

/** x-Position eines Folge-Schlags. */
export const xAt = (st: Pick<DrawState, 'geo' | 'startBeat' | 'anchorX'>, beat: number) => st.anchorX + (beat - st.startBeat) * st.geo.ppb

export function makeHatch(ctx: CanvasRenderingContext2D, pal: Palette): CanvasPattern | null {
  const c = document.createElement('canvas')
  c.width = 8; c.height = 8
  const g = c.getContext('2d')
  if (!g) return null
  g.fillStyle = pal.drift; g.fillRect(0, 0, 8, 8)
  g.strokeStyle = pal.ink; g.lineWidth = 2.2
  g.beginPath(); g.moveTo(-2, 10); g.lineTo(10, -2); g.moveTo(-2, 2); g.lineTo(2, -2); g.moveTo(6, 10); g.lineTo(10, 6); g.stroke()
  return ctx.createPattern(c, 'repeat')
}

const font = (sp: number) => `${4 * sp}px ${FONT}, serif`
const SANS = "'Archivo Variable', 'Helvetica Neue', Arial, sans-serif"
const MONO = "'Martian Mono', ui-monospace, monospace"

function staffLines(ctx: CanvasRenderingContext2D, row: Row, x0: number, x1: number, color: string) {
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(0.8, W.staffLine * row.sp)
  ctx.beginPath()
  for (let i = 0; i < 5; i++) { const y = Math.round(row.staffBottom - i * row.sp) + 0.5; ctx.moveTo(x0, y); ctx.lineTo(x1, y) }
  ctx.stroke()
}

/** Schlüssel, Vorzeichen, Taktart einer Zeile (feste Spalte links). */
function drawClefArea(ctx: CanvasRenderingContext2D, st: DrawState, row: Row, x: number) {
  const { pal, layout } = st
  const sp = row.sp
  const color = row.own ? pal.ink : pal.grey
  ctx.fillStyle = color
  ctx.font = font(sp)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  const clef = row.layout.clef
  ctx.fillText(glyph(clef.glyph), x, row.staffBottom - clef.line * sp)
  x += 3.0 * sp
  // Vorzeichen der Tonart
  const f = layout.fifths
  if (f !== 0) {
    const alt = keyAlterations(f)
    for (let i = 0; i < Math.abs(f); i++) {
      const pos = keySigPosition(f, i, clef.id)
      const letter = (f > 0 ? [3, 0, 4, 1, 5, 2, 6] : [6, 2, 5, 1, 4, 0, 3])[i]
      ctx.fillText(glyph(alt[letter] > 0 ? G.accidentalSharp : G.accidentalFlat), x, row.staffBottom - (pos * sp) / 2)
      x += (f > 0 ? 1.0 : 0.9) * sp + 0.15 * sp
    }
    x += 0.6 * sp
  }
  // Taktart
  ctx.fillText(timeSigDigits(layout.timeNum), x, row.staffTop + 2 * sp)
  ctx.fillText(timeSigDigits(layout.timeDen), x, row.staffTop + 4 * sp)
}

function drawLedgers(ctx: CanvasRenderingContext2D, row: Row, x: number, w: number, pos: number) {
  const sp = row.sp
  ctx.lineWidth = Math.max(1, W.ledgerLine * sp)
  ctx.beginPath()
  const ext = 0.4 * sp
  for (let p = -2; p >= pos - 0.01; p -= 2) { const y = Math.round(row.staffBottom - (p * sp) / 2) + 0.5; ctx.moveTo(x - ext, y); ctx.lineTo(x + w + ext, y) }
  for (let p = 10; p <= pos + 0.01; p += 2) { const y = Math.round(row.staffBottom - (p * sp) / 2) + 0.5; ctx.moveTo(x - ext, y); ctx.lineTo(x + w + ext, y) }
  ctx.stroke()
}

const headW = (n: NoteItem) => (n.piece.value === 'whole' ? W.noteheadWhole : W.noteheadBlack)

function drawNote(ctx: CanvasRenderingContext2D, st: DrawState, row: Row, n: NoteItem, shift: number, color: string, outline: string | null) {
  const sp = row.sp
  const x = xAt(st, n.start + shift)
  const y = row.staffBottom - (n.pos * sp) / 2
  ctx.fillStyle = color
  ctx.strokeStyle = color
  ctx.font = font(sp)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  const hw = headW(n) * sp
  if (n.pos <= -2 || n.pos >= 10) drawLedgers(ctx, row, x, hw, n.pos)
  ctx.fillStyle = color
  const cp = n.clap ? G.noteheadXBlack : n.piece.value === 'whole' ? G.noteheadWhole : n.piece.value === 'half' ? G.noteheadHalf : G.noteheadBlack
  ctx.fillText(glyph(cp), x, y)
  if (outline) { ctx.strokeStyle = outline; ctx.lineWidth = 1; ctx.strokeText(glyph(cp), x, y) }
  if (n.accidental !== null) {
    const a = n.accidental > 0 ? G.accidentalSharp : n.accidental < 0 ? G.accidentalFlat : G.accidentalNatural
    const aw = n.accidental > 0 ? W.accidentalSharp : n.accidental < 0 ? W.accidentalFlat : W.accidentalNatural
    ctx.fillStyle = color
    ctx.fillText(glyph(a), x - (aw + 0.25) * sp, y)
  }
  if (n.piece.dots) {
    const dy = n.pos % 2 === 0 ? y - sp / 2 : y
    ctx.fillText(glyph(G.augmentationDot), x + hw + 0.3 * sp, dy)
  }
  if (n.piece.value !== 'whole') {
    const len = 3.5 * sp
    const sx = n.stemUp ? x + hw - (W.stem * sp) / 2 : x + (W.stem * sp) / 2
    // Hälse enden mindestens an der mittleren Linie
    const mid = row.staffBottom - 2 * sp
    let y2 = n.stemUp ? y - len : y + len
    if (n.stemUp && y2 > mid) y2 = mid
    if (!n.stemUp && y2 < mid) y2 = mid
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(1, W.stem * sp)
    ctx.beginPath(); ctx.moveTo(sx, y); ctx.lineTo(sx, y2); ctx.stroke()
    const flags = n.piece.value === 'eighth' ? 1 : n.piece.value === 'sixteenth' ? 2 : 0
    if (flags) {
      const cpf = flags === 1 ? (n.stemUp ? G.flag8thUp : G.flag8thDown) : n.stemUp ? G.flag16thUp : G.flag16thDown
      ctx.fillStyle = color
      ctx.fillText(glyph(cpf), sx - (W.stem * sp) / 2, y2)
    }
  }
  if (n.fermata) {
    ctx.fillStyle = color
    ctx.fillText(glyph(G.fermataAbove), x + hw / 2 - 0.6 * sp, row.staffTop - 0.8 * sp)
  }
}

function drawTie(ctx: CanvasRenderingContext2D, st: DrawState, row: Row, n: NoteItem, shift: number, color: string) {
  const sp = row.sp
  const x0 = xAt(st, n.start + shift) + headW(n) * sp * 0.7
  const x1 = xAt(st, n.start + shift + n.dur) + 0.35 * sp
  if (x1 - x0 < 3) return
  const y = row.staffBottom - (n.pos * sp) / 2
  const dir = n.stemUp ? 1 : -1 // Bogen auf der Seite gegenüber dem Hals
  const y0 = y + dir * 0.75 * sp
  const depth = Math.min(0.9 * sp, (x1 - x0) * 0.18) * dir
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1, 0.14 * sp)
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.bezierCurveTo(x0 + (x1 - x0) * 0.25, y0 + depth, x0 + (x1 - x0) * 0.75, y0 + depth, x1, y0)
  ctx.stroke()
}

function drawRest(ctx: CanvasRenderingContext2D, st: DrawState, row: Row, r: RestItem, shift: number, color: string) {
  const sp = row.sp
  let x = xAt(st, r.start + shift)
  ctx.fillStyle = color
  ctx.font = font(sp)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  let cp: number
  let y = row.staffBottom - 2 * sp
  if (r.wholeBar || r.piece.value === 'whole') { cp = G.restWhole; y = row.staffBottom - 3 * sp; if (r.wholeBar) x += (xAt(st, r.start + shift + r.dur) - x) / 2 - 0.85 * sp - st.geo.barPad / 2 }
  else if (r.piece.value === 'half') cp = G.restHalf
  else if (r.piece.value === 'quarter') cp = G.restQuarter
  else if (r.piece.value === 'eighth') cp = G.rest8th
  else cp = G.rest16th
  ctx.fillText(glyph(cp), x, y)
}

/** Position einer Tonhöhe auf der Linie (gleitend, für die gesungene Linie). */
function contY(row: Row, midi: number): number {
  const written = midi - 12 * row.layout.shift
  const step = ((written - 60) * 7) / 12 + 28
  return row.staffBottom - ((step - row.layout.clef.bottomStep) * row.sp) / 2
}

/** Liedtext unter einer Zeile: Silben an den vorberechneten Stellen (unter ihrer Note, bei Platzmangel zur Seite oder kleiner), Trennstriche nur wenn Platz ist, Melisma-Linien. */
function drawLyrics(ctx: CanvasRenderingContext2D, st: DrawState, row: Row, vbars: { k: number; bar: number; shift: number }[]) {
  const byK = st.geo.lyrics.get(row.id)
  if (!byK) return
  const dx = st.anchorX - st.startBeat * st.geo.ppb // absolute Pixel (ab Schlag 0) → Bildschirm
  const items: SylPlaced[] = []
  for (const vb of vbars) items.push(...(byK.get(vb.k) ?? []))
  if (!items.length) return
  const fontOf = (px: number) => `${row.own ? 600 : 500} ${px}px ${SANS}`
  const y = row.lyricBase
  const col = row.own ? st.pal.ink : st.pal.grey
  ctx.fillStyle = col
  ctx.strokeStyle = col
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.lineWidth = Math.max(1.5, row.lyricPx * 0.07)
  const ly = y - row.lyricPx * 0.12
  items.forEach((p, i) => {
    const next = items[i + 1]
    if (p.syl.melisma) {
      ctx.beginPath(); ctx.moveTo(p.left + dx, ly); ctx.lineTo(p.left + dx + Math.max(6, p.span - 2), ly); ctx.stroke()
      return
    }
    ctx.font = fontOf(p.px)
    ctx.fillText(p.syl.text, p.x + dx, y)
    const end = p.x + dx + p.w
    if (p.syl.hyphen && next && !next.syl.melisma && next.chain === p.chain) {
      const hw = ctx.measureText('-').width
      const gap = next.x + dx - end
      if (gap >= hw + 3) ctx.fillText('-', end + (gap - hw) / 2, y)
    }
    if (next?.syl.melisma && next.left - (p.left + p.span) < 6) { // Linie von der Silbe bis zu ihrem Notenende
      ctx.beginPath(); ctx.moveTo(end + 3, ly); ctx.lineTo(Math.max(end + 6, p.left + dx + p.span - 2), ly); ctx.stroke()
    }
  })
}

/** Bars je Zeile in der Zeilenansicht (etwa vier, auf schmalen Bildschirmen weniger). */
export const lineBarsFor = (width: number) => (width < 600 ? 3 : 4)

export function draw(ctx: CanvasRenderingContext2D, st: DrawState) {
  const { geo, pal, layout } = st
  const W_ = geo.width
  const H = geo.height
  const bpb = layout.bpb
  ctx.clearRect(0, 0, W_, H)
  ctx.fillStyle = pal.bg
  ctx.fillRect(0, 0, W_, H)
  const own = geo.rows.find((r) => r.own)
  if (own) { ctx.fillStyle = pal.tint; ctx.fillRect(0, own.top, W_, own.height) }

  const fromBeat = st.startBeat - (st.anchorX - geo.leftW) / geo.ppb - 1
  const toBeat = st.startBeat + (W_ - st.anchorX) / geo.ppb + 1
  const X = (b: number) => xAt(st, b)

  // ---- Inhalt rechts der festen Spalte ----
  ctx.save()
  ctx.beginPath(); ctx.rect(geo.leftW, 0, W_ - geo.leftW, H); ctx.clip()

  // Markierung der Liedprüfung
  if (st.mark) {
    const x0 = X(st.mark.fromBeat) - geo.barPad
    const x1 = X(st.mark.toBeat) - geo.barPad
    ctx.fillStyle = pal.drift
    ctx.globalAlpha = 0.18
    ctx.fillRect(x0, geo.header - 6, x1 - x0, H - geo.header + 6)
    ctx.globalAlpha = 1
    ctx.fillStyle = pal.drift
    ctx.fillRect(x0, geo.header - 8, x1 - x0, 3)
  }

  const vbars = visibleBars(st.seq, bpb, fromBeat, toBeat)
  const info = passInfo(st.seq)
  for (const row of geo.rows) {
    const mute = row.own ? pal.ink : pal.grey
    staffLines(ctx, row, geo.leftW, W_, row.own ? pal.ink : pal.faint)
    // Taktstriche (an Sprungstellen doppelt, damit man die Wiederholung sieht)
    ctx.strokeStyle = row.own ? pal.ink : pal.grey
    ctx.lineWidth = row.own ? 1.1 : 0.8
    ctx.beginPath()
    const lastK = vbars.length ? vbars[vbars.length - 1].k : -1
    for (const vb of vbars) {
      const x = Math.round(X(vb.k * bpb) - geo.barPad) + 0.5
      ctx.moveTo(x, row.staffTop); ctx.lineTo(x, row.staffBottom)
      if (vb.k > 0 && st.seq[vb.k - 1] + 1 !== vb.bar) { ctx.moveTo(x - 3, row.staffTop); ctx.lineTo(x - 3, row.staffBottom) }
    }
    if (lastK === st.seq.length - 1 || toBeat >= st.seq.length * bpb) {
      const x = Math.round(X(st.seq.length * bpb) - geo.barPad) + 0.5
      ctx.moveTo(x - 4, row.staffTop); ctx.lineTo(x - 4, row.staffBottom)
    }
    ctx.stroke()
    if (toBeat >= st.seq.length * bpb) { // Schlussstrich
      const x = Math.round(X(st.seq.length * bpb) - geo.barPad)
      ctx.fillStyle = mute
      ctx.fillRect(x - 1, row.staffTop, 3, row.staffBottom - row.staffTop)
    }
    for (const vb of vbars) {
      const notes = row.layout.notesByBar.get(vb.bar) ?? []
      // Ergebnisse unter/hinter den eigenen Noten
      if (row.own && st.results) {
        for (const n of notes) {
          if (n.midi === null || !n.scoreKey) continue
          const res = st.results.get(resultKey(vb.k, vb.bar, n.scoreKey, bpb))
          if (!res) continue
          const x0 = X(n.start + vb.shift)
          const w = Math.max(6, X(n.start + vb.shift + n.dur) - x0 - 3)
          const col = res.status === 'hit' ? pal.hit : res.status === 'near' ? pal.near : res.status === 'octave' ? pal.octave : res.status === 'wrong' ? pal.drift : pal.grey
          if (res.status !== 'missed') {
            ctx.globalAlpha = 0.2; ctx.fillStyle = col
            ctx.fillRect(x0 - 3, row.staffTop - 0.9 * row.sp, w + 3, 4 * row.sp + 1.8 * row.sp)
            ctx.globalAlpha = 1
          }
          const by = row.markY
          const bh = Math.max(8, 0.85 * row.sp)
          if (res.status === 'hit') { ctx.fillStyle = pal.hit; ctx.fillRect(x0, by, w, bh) }
          else if (res.status === 'near') {
            ctx.fillStyle = pal.near; ctx.fillRect(x0, by, w, bh)
            ctx.strokeStyle = pal.ink; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, by + 0.5, w - 1, bh - 1)
          } else if (res.status === 'octave') {
            ctx.fillStyle = pal.octave; ctx.fillRect(x0, by, w, bh)
            ctx.strokeStyle = pal.ink; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, by + 0.5, w - 1, bh - 1)
            if (w >= 16) { ctx.fillStyle = pal.ink; ctx.font = `600 ${Math.round(bh * 0.8)}px ${MONO}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; ctx.fillText('8', x0 + w / 2, by + bh / 2 + 0.5) }
          } else if (res.status === 'wrong') {
            ctx.fillStyle = st.hatch ?? pal.drift; ctx.fillRect(x0, by, w, bh)
            ctx.strokeStyle = pal.ink; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, by + 0.5, w - 1, bh - 1)
          } else {
            ctx.strokeStyle = pal.grey; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]); ctx.strokeRect(x0 + 0.75, by + 0.75, w - 1.5, bh - 1.5); ctx.setLineDash([])
          }
          if (res.status === 'wrong' && res.sungMidi !== null) { // gesungener Ton als Raute auf der Linie
            const sy = contY(row, res.sungMidi)
            const cx = x0 + 0.6 * row.sp
            ctx.fillStyle = pal.drift; ctx.strokeStyle = pal.ink; ctx.lineWidth = 1
            ctx.beginPath(); ctx.moveTo(cx, sy - 4); ctx.lineTo(cx + 4, sy); ctx.lineTo(cx, sy + 4); ctx.lineTo(cx - 4, sy); ctx.closePath(); ctx.fill(); ctx.stroke()
          }
        }
      }
      for (const r of row.layout.restsByBar.get(vb.bar) ?? []) drawRest(ctx, st, row, r, vb.shift, mute)
      for (const n of notes) {
        let color = mute
        let outline: string | null = null
        const res = row.own && n.scoreKey ? st.results?.get(resultKey(vb.k, vb.bar, n.scoreKey, bpb)) : undefined
        if (res) {
          color = res.status === 'hit' ? pal.hit : res.status === 'near' ? pal.near : res.status === 'octave' ? pal.octave : res.status === 'wrong' ? pal.drift : pal.grey
          if (res.status === 'near' || res.status === 'octave' || res.status === 'wrong') outline = pal.ink
        }
        drawNote(ctx, st, row, n, vb.shift, color, outline)
        if (n.tieNext) drawTie(ctx, st, row, n, vb.shift, color)
        if (n.uncertain && row.own) {
          ctx.fillStyle = pal.drift; ctx.font = `700 ${Math.round(row.sp * 1.1)}px ${SANS}`; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
          ctx.fillText('?', X(n.start + vb.shift) + 1.4 * row.sp, row.staffTop - 0.6 * row.sp)
        }
      }
    }
    if (row.lyricPx) drawLyrics(ctx, st, row, vbars)
  }

  // Kopf: Taktzahlen (bei Wiederholung mit Durchgang), Studierbuchstaben, Akkorde
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  for (const vb of vbars) {
    const x = X(vb.k * bpb) - geo.barPad + 5
    const sec = st.song.sections?.find((s) => s.bar === vb.bar)
    let tx = x
    ctx.font = `500 ${geo.compact ? 11 : 12}px ${MONO}`
    ctx.fillStyle = pal.grey
    if (sec) {
      ctx.font = `700 ${geo.compact ? 11 : 13}px ${SANS}`
      const tw = ctx.measureText(sec.mark).width + 8
      ctx.fillStyle = pal.ink; ctx.fillRect(x, 4, tw, 17)
      ctx.fillStyle = pal.bg; ctx.fillText(sec.mark, x + 4, 17)
      tx = x + tw + 5
      ctx.font = `500 ${geo.compact ? 11 : 12}px ${MONO}`; ctx.fillStyle = pal.grey
    }
    const pi = info[vb.k]
    ctx.fillText(pi && pi.times > 1 ? `${vb.bar} · ${pi.time}.` : String(vb.bar), tx, 17)
    ctx.font = `600 ${geo.compact ? 12 : 13}px ${SANS}`
    ctx.fillStyle = pal.ink
    for (const c of st.song.chords ?? []) {
      if (c.bar !== vb.bar) continue
      ctx.fillText(c.symbol, X((vb.bar - 1) * bpb + c.beat + vb.shift) + (c.beat === 0 ? -geo.barPad + 5 : 0), geo.header - 8)
    }
  }

  // gesungene Linie
  if (own && st.sung && st.sung.length) {
    ctx.strokeStyle = pal.ink; ctx.lineWidth = 2; ctx.lineJoin = 'round'
    ctx.beginPath()
    let pen = false
    let prev = -1
    for (const p of st.sung) {
      const x = X(p.beat)
      if (x < geo.leftW - 4 || x > W_ + 4) { pen = false; continue }
      const y = contY(own, p.midi)
      if (!pen || p.brk || p.beat - prev > 0.5) ctx.moveTo(x, y); else ctx.lineTo(x, y)
      pen = true; prev = p.beat
    }
    ctx.stroke()
  }

  // Abdriften: Name der Stimme an der Note
  if (own && st.drifts) {
    for (const d of st.drifts) {
      const x = X(d.beat)
      ctx.font = `700 ${geo.compact ? 12 : 14}px ${SANS}`
      const tw = ctx.measureText(d.label).width + 12
      const y = own.staffTop - 1.9 * own.sp - 18
      ctx.fillStyle = pal.drift; ctx.fillRect(x, y, tw, 20)
      ctx.fillStyle = '#101010'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(d.label, x + 6, y + 10.5)
      ctx.textBaseline = 'alphabetic'
    }
  }

  // außerhalb des Übungsbereichs abdunkeln
  if (st.range) {
    ctx.fillStyle = pal.bg
    ctx.globalAlpha = 0.62
    const a = X(st.range.from) - geo.barPad
    const b = X(st.range.to) - geo.barPad
    if (a > geo.leftW) ctx.fillRect(geo.leftW, geo.header - 4, a - geo.leftW, H)
    if (b < W_) ctx.fillRect(b, geo.header - 4, W_ - b, H)
    ctx.globalAlpha = 1
  }
  // Zukunft rechts vom Lesekopf etwas blasser
  if (st.showLesekopf) {
    ctx.fillStyle = pal.bg
    ctx.globalAlpha = 0.5
    ctx.fillRect(st.anchorX, geo.header - 4, W_ - st.anchorX, H)
    ctx.globalAlpha = 1
  }
  if (st.cursorBeat !== undefined) { // Zeilenansicht: Cursor läuft durch die stehende Zeile
    const x = X(st.cursorBeat)
    if (x >= geo.leftW && x <= W_) {
      ctx.fillStyle = pal.ink
      ctx.fillRect(Math.round(x) - 2, geo.header - 6, 4, H - geo.header + 6)
    }
    if (st.countIn && own) {
      ctx.fillStyle = pal.ink; ctx.font = `600 ${geo.compact ? 18 : 26}px ${SANS}`; ctx.textAlign = 'left'
      ctx.fillText(st.countIn, geo.leftW + geo.barPad + 14, own.staffTop + 2.4 * own.sp)
    }
  }
  ctx.restore()

  // ---- feste Spalte ----
  ctx.fillStyle = pal.bg
  ctx.fillRect(0, 0, geo.leftW, H)
  if (own) { ctx.fillStyle = pal.tint; ctx.fillRect(0, own.top, geo.leftW, own.height) }
  for (const row of geo.rows) {
    const x = geo.compact ? 56 : 72
    staffLines(ctx, row, x - 6, geo.leftW, row.own ? pal.ink : pal.faint)
    ctx.fillStyle = row.own ? pal.ink : pal.grey
    ctx.strokeStyle = row.own ? pal.ink : pal.grey
    ctx.lineWidth = 1
    ctx.beginPath(); const lx = Math.round(x - 6) + 0.5; ctx.moveTo(lx, row.staffTop); ctx.lineTo(lx, row.staffBottom); ctx.stroke()
    drawClefArea(ctx, st, row, x)
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
    ctx.font = row.own ? `700 ${geo.compact ? 14 : 17}px ${SANS}` : `500 ${geo.compact ? 11 : 12}px ${SANS}`
    ctx.fillText(row.layout.name, 12, row.staffTop + 2 * row.sp, x - 18)
    ctx.textBaseline = 'alphabetic'
  }
  if (own) { ctx.fillStyle = pal.ink; ctx.fillRect(0, own.top, 6, own.height) }

  // ---- Lesekopf ----
  if (st.showLesekopf) {
    ctx.fillStyle = pal.ink
    ctx.fillRect(st.anchorX - 2, 26, 4, H - 26)
    ctx.font = `700 13px ${SANS}`
    const label = 'Jetzt'
    const tw = ctx.measureText(label).width + 16
    ctx.fillRect(st.anchorX - tw / 2, 2, tw, 22)
    ctx.fillStyle = pal.bg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText(label, st.anchorX, 13.5)
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
    if (st.countIn && own) {
      ctx.fillStyle = pal.ink; ctx.font = `600 ${geo.compact ? 18 : 26}px ${SANS}`
      ctx.fillText(st.countIn, st.anchorX + 14, own.staffTop + 2.4 * own.sp)
    }
  }
}
