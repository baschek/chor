// Spielfolge: aus den Wiederholungszeichen (`structure`) die Reihenfolge der gedruckten Takte berechnen
// (Wiederholungen, Volta-Klammern, D.S./D.C. al Coda/Fine), dazu die einstellbare Fassung je Lied (Takte weglassen, eigene Folge).
// Alles rein. Bei fehlenden oder unpaarigen Zeichen läuft das Lied an der Stelle linear weiter und es gibt eine Warnung.
import type { SongData, StructureMark } from '../data/types'
import { buildVoiceNotes, beatsPerBar } from './timeline'

export interface FlowResult { sequence: number[]; warnings: string[] }

const norm = (k: string) => k.toLowerCase().replace(/[_\s.]+/g, '-')
type Kind = 'repeat-start' | 'repeat-end' | 'volta' | 'segno' | 'coda' | 'to-coda' | 'fine' | 'ds' | 'dc' | 'other'
interface Mark { bar: number; kind: Kind; value?: string; dirMode?: 'coda' | 'fine' | null }

function classify(raw: StructureMark): Mark {
  const k = norm(String(raw.kind ?? ''))
  const bar = Math.round(raw.bar)
  const value = raw.value === undefined || raw.value === null ? undefined : String(raw.value)
  if (['repeat-start', 'repeat-begin', 'start-repeat', 'repeat-forward', 'begin-repeat'].includes(k)) return { bar, kind: 'repeat-start', value }
  if (['repeat-end', 'repeat-backward', 'end-repeat', 'repeat'].includes(k)) return { bar, kind: 'repeat-end', value }
  if (['volta', 'ending', 'volta-bracket'].includes(k)) return { bar, kind: 'volta', value }
  if (k === 'segno') return { bar, kind: 'segno' }
  if (k === 'to-coda' || k === 'tocoda' || k === 'al-coda') return { bar, kind: 'to-coda' }
  if (k === 'coda') return { bar, kind: 'coda' }
  if (k === 'fine') return { bar, kind: 'fine' }
  const m = /^(ds|dal-segno|dc|da-capo)(?:-al-(coda|fine))?$/.exec(k)
  if (m) return { bar, kind: m[1] === 'ds' || m[1] === 'dal-segno' ? 'ds' : 'dc', dirMode: (m[2] as 'coda' | 'fine' | undefined) ?? null }
  return { bar, kind: 'other', value }
}

const voltaNumbers = (v: string | undefined): number[] => {
  if (!v) return [1]
  const range = /^\s*(\d+)\s*[-–]\s*(\d+)/.exec(v)
  if (range) { const a = Number(range[1]); const b = Number(range[2]); return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i) }
  const nums = (v.match(/\d+/g) ?? []).map(Number)
  return nums.length ? nums : [1]
}

interface Pair { s: number; e: number; /** weitere Wiederholungsenden derselben Wiederholung (Klammern 2, 3 …) */ ends: number[]; implicit: boolean; times: number; voltas: { from: number; to: number; nums: number[] }[] }

export function linearSequence(bars: number): number[] { return Array.from({ length: Math.max(0, bars) }, (_, i) => i + 1) }

export function computePlaySequence(structure: StructureMark[] | undefined, bars: number): FlowResult {
  const linear = linearSequence(bars)
  const warnings: string[] = []
  if (!structure || !structure.length || bars < 1) return { sequence: linear, warnings }
  const marks: Mark[] = []
  for (const raw of structure) {
    const m = classify(raw)
    if (m.kind === 'other') continue
    if (!Number.isFinite(m.bar) || m.bar < 1 || m.bar > bars) { warnings.push(`Zeichen „${raw.kind}“ in Takt ${raw.bar} liegt außerhalb des Liedes und wird ignoriert.`); continue }
    marks.push(m)
  }
  const order: Record<Kind, number> = { 'repeat-start': 0, volta: 1, segno: 1, coda: 1, 'to-coda': 2, fine: 2, ds: 3, dc: 3, 'repeat-end': 4, other: 5 }
  marks.sort((a, b) => a.bar - b.bar || order[a.kind] - order[b.kind])

  // Wiederholungen paaren (Stapel für Verschachtelung; Ende ohne Anfang = ab Takt 1)
  const pairs: Pair[] = []
  const stack: number[] = []
  for (const m of marks) {
    if (m.kind === 'repeat-start') stack.push(m.bar)
    else if (m.kind === 'repeat-end') {
      const s = stack.length ? (stack.pop() as number) : 1
      const n = Number(m.value)
      pairs.push({ s, e: m.bar, ends: [m.bar], implicit: !stack.length && s === 1, times: Number.isFinite(n) && n >= 2 ? Math.round(n) : 2, voltas: [] })
    }
  }
  for (const s of stack) warnings.push(`Wiederholungsanfang in Takt ${s} hat kein Ende und wird ignoriert.`)
  pairs.sort((a, b) => a.e - b.e || b.s - a.s)

  // Volta-Klammern: reichen bis zum Wiederholungsende bzw. zur nächsten Grenze; die folgende Klammer schließt sich an
  const voltaMarks = marks.filter((m) => m.kind === 'volta')
  const boundaries = marks.filter((m) => ['volta', 'repeat-start', 'segno', 'coda'].includes(m.kind)).map((m) => m.bar)
  const ends = marks.filter((m) => m.kind === 'repeat-end').map((m) => m.bar)
  const voltas = voltaMarks.map((v) => {
    const nextB = Math.min(bars + 1, ...boundaries.filter((b) => b > v.bar))
    const e = ends.find((x) => x >= v.bar && x < nextB)
    return { from: v.bar, to: e !== undefined ? e : nextB - 1, nums: voltaNumbers(v.value) }
  })
  // Mehrere Klammern mit eigenem Wiederholungszeichen (1., 2., 3. Mal): gleiche Wiederholung
  for (let b = pairs.length - 1; b > 0; b--) {
    const a = pairs.slice(0, b).find((x) => x.s === pairs[b].s && voltas.some((v) => v.from > x.e && v.from <= pairs[b].e && v.to >= pairs[b].e))
    if (!a) continue
    a.ends.push(pairs[b].e)
    a.times = Math.max(a.times, pairs[b].times)
    pairs.splice(b, 1)
  }
  const used = new Set<number>()
  for (const p of pairs) {
    const first = voltas.findIndex((v, i) => !used.has(i) && v.from >= p.s && v.from <= p.e && v.to >= p.e)
    if (first < 0) continue
    let idx = first
    for (;;) {
      used.add(idx)
      p.voltas.push(voltas[idx])
      const nx = voltas.findIndex((v, i) => !used.has(i) && v.from === voltas[idx].to + 1)
      if (nx < 0) break
      idx = nx
    }
    p.times = Math.max(p.times, ...p.voltas.flatMap((v) => v.nums))
  }
  voltas.forEach((v, i) => { if (!used.has(i)) warnings.push(`Volta-Klammer in Takt ${v.from} gehört zu keiner Wiederholung und wird ignoriert.`) })

  const segno = marks.find((m) => m.kind === 'segno')?.bar
  const codas = marks.filter((m) => m.kind === 'coda').map((m) => m.bar)
  const toCoda = new Set(marks.filter((m) => m.kind === 'to-coda').map((m) => m.bar))
  const fines = new Set(marks.filter((m) => m.kind === 'fine').map((m) => m.bar))
  const directive = marks.find((m) => m.kind === 'ds' || m.kind === 'dc')
  let jumpTarget = 0
  let mode: 'coda' | 'fine' | null = null
  if (directive) {
    const isDs = directive.kind === 'ds'
    if (isDs && segno === undefined) warnings.push(`D.S. in Takt ${directive.bar} ohne Segno-Zeichen wird ignoriert.`)
    else {
      jumpTarget = isDs ? (segno as number) : 1
      mode = directive.dirMode ?? (fines.size ? 'fine' : toCoda.size ? 'coda' : null)
      if (mode === 'coda' && !toCoda.size) { warnings.push('„al Coda“ ohne „To Coda“-Zeichen: die Coda wird nicht angesprungen.'); mode = null }
      if (mode === 'coda' && !codas.length) { warnings.push('„To Coda“ ohne Coda-Zeichen: die Coda wird nicht angesprungen.'); mode = null }
      if (directive.dirMode === 'fine' && !fines.size) warnings.push('„al Fine“ ohne Fine-Zeichen: das Stück läuft bis zum Ende.')
    }
  } else if (toCoda.size) warnings.push('„To Coda“ ohne D.S./D.C.: wird ignoriert.')

  const endAt = new Map<number, number>()
  pairs.forEach((p, i) => p.ends.forEach((e) => endAt.set(e, i)))
  const passes = pairs.map(() => 0)
  const seq: number[] = []
  const limit = Math.max(2000, bars * 60)
  let i = 1
  let afterJump = false
  let steps = 0
  outer: while (i >= 1 && i <= bars) {
    if (++steps > limit) { warnings.push('Der Ablauf der Wiederholungszeichen ist nicht eindeutig, das Lied läuft linear.'); return { sequence: linear, warnings } }
    for (let pi = 0; pi < pairs.length; pi++) {
      for (const v of pairs[pi].voltas) {
        if (v.from !== i) continue
        const want = afterJump ? pairs[pi].times : passes[pi] + 1
        if (!v.nums.includes(want)) { i = v.to + 1; continue outer }
      }
    }
    seq.push(i)
    if (directive && !afterJump && jumpTarget && i === directive.bar) { afterJump = true; i = jumpTarget; continue }
    if (afterJump && mode === 'coda' && toCoda.has(i)) {
      const target = codas.find((c) => c > i) ?? codas[codas.length - 1]
      afterJump = true; mode = null; i = target; continue
    }
    if (afterJump && mode === 'fine' && fines.has(i)) break
    const pi = endAt.get(i)
    if (pi !== undefined && !afterJump && passes[pi] + 1 < pairs[pi].times) {
      passes[pi]++
      for (let q = 0; q < pairs.length; q++) if (q !== pi && pairs[q].s >= pairs[pi].s && pairs[q].e < pairs[pi].e) passes[q] = 0
      i = pairs[pi].s
      continue
    }
    i++
  }
  return { sequence: seq, warnings }
}

/** Liste von Takten und Bereichen: „10-30, 39-61“, „5“. Fehler bei Unlesbarem oder Takten außerhalb des Liedes. */
export function parseBarList(text: string, bars: number): { bars: number[]; error: string | null } {
  const out: number[] = []
  const t = text.trim()
  if (!t) return { bars: out, error: null }
  for (const part of t.split(/[,;]+/)) {
    const p = part.trim()
    if (!p) continue
    const m = /^(\d+)\s*(?:[-–—]\s*(\d+))?$/.exec(p)
    if (!m) return { bars: [], error: `„${p}“ ist keine Taktangabe (Beispiel: 10-30, 39-61).` }
    const a = Number(m[1])
    const b = m[2] === undefined ? a : Number(m[2])
    if (a < 1 || b < 1 || a > bars || b > bars) return { bars: [], error: `Takt ${a > bars || a < 1 ? a : b} gibt es nicht (das Lied hat ${bars} Takte).` }
    if (b < a) return { bars: [], error: `„${p}“: der Bereich läuft rückwärts.` }
    for (let x = a; x <= b; x++) out.push(x)
  }
  return { bars: out, error: null }
}

/** Einstellung der Fassung je Lied (lokal gespeichert). */
export interface FlowSetting {
  /** auto = berechnete Spielfolge (abzüglich weggelassener Takte), custom = eigene Folge */
  mode: 'auto' | 'custom'
  /** Takte, die weggelassen werden, z. B. „1-9“ */
  omit: string
  /** eigene Folge, z. B. „10-30, 39-61“ */
  custom: string
  /** Takte überspringen, in denen die eigene Stimme nur Pausen hat */
  skipRests: boolean
}
export const DEFAULT_FLOW: FlowSetting = { mode: 'auto', omit: '', custom: '', skipRests: false }

/** Takte, in denen die Stimme nichts klingen lässt (nur Pausen; auch ohne Haltebogen aus dem Vortakt). */
export function restBars(song: SongData, voiceId: string): Set<number> {
  const bpb = beatsPerBar(song.time_signature)
  const sounding = new Set<number>()
  for (const n of buildVoiceNotes(song)[voiceId] ?? []) {
    const b0 = Math.floor(n.start / bpb + 1e-9) + 1
    const b1 = Math.floor((n.start + n.dur - 1e-6) / bpb) + 1
    for (let b = b0; b <= b1; b++) sounding.add(b)
  }
  const out = new Set<number>()
  for (let b = 1; b <= song.bars; b++) if (!sounding.has(b)) out.add(b)
  return out
}

export interface ResolvedFlow { sequence: number[]; warnings: string[]; auto: number[] }

/** Spielfolge der Fassung: berechnete Folge bzw. eigene Folge, abzüglich weggelassener Takte und optional der Pausentakte der eigenen Stimme. */
export function resolveFlow(song: SongData, setting: FlowSetting, voiceId: string): ResolvedFlow {
  const base = computePlaySequence(song.structure, song.bars)
  const warnings = [...base.warnings]
  let seq = base.sequence
  if (setting.mode === 'custom') {
    const c = parseBarList(setting.custom, song.bars)
    if (c.error) warnings.push(`Eigene Folge: ${c.error} Es gilt die berechnete Spielfolge.`)
    else if (!c.bars.length) warnings.push('Eigene Folge ist leer. Es gilt die berechnete Spielfolge.')
    else seq = c.bars
  } else {
    const o = parseBarList(setting.omit, song.bars)
    if (o.error) warnings.push(`Weglassen: ${o.error}`)
    else if (o.bars.length) { const skip = new Set(o.bars); seq = seq.filter((b) => !skip.has(b)) }
  }
  if (setting.skipRests) {
    const rest = restBars(song, voiceId)
    const kept = seq.filter((b) => !rest.has(b))
    if (kept.length) seq = kept
  }
  if (!seq.length) { warnings.push('Die Fassung enthält keine Takte, es gilt die berechnete Spielfolge.'); seq = base.sequence }
  return { sequence: seq, warnings, auto: base.sequence }
}

/** Zum Takt in der Folge: wievielte Wiederholung dieses Takts (1-basiert) und wie oft er insgesamt vorkommt. */
export function passInfo(seq: number[]): { time: number; times: number }[] {
  const total = new Map<number, number>()
  for (const b of seq) total.set(b, (total.get(b) ?? 0) + 1)
  const seen = new Map<number, number>()
  return seq.map((b) => { const t = (seen.get(b) ?? 0) + 1; seen.set(b, t); return { time: t, times: total.get(b) as number } })
}

/** Index-Bereich [k0, k1] der Folge für den Bereich gedruckter Takte [fromBar, toBar]: vom ersten Vorkommen des Anfangs bis zum letzten Vorkommen des Endes. */
export function sliceFor(seq: number[], fromBar: number, toBar: number): { k0: number; k1: number } | null {
  const k0 = seq.findIndex((b) => b >= fromBar && b <= toBar)
  if (k0 < 0) return null
  let k1 = k0
  for (let k = seq.length - 1; k >= k0; k--) if (seq[k] >= fromBar && seq[k] <= toBar) { k1 = k; break }
  return { k0, k1 }
}

/** Sprungstellen: Indizes k, an denen die Folge nicht mit dem nächsten gedruckten Takt weitergeht (Wiederholung, Sprung). */
export const isJump = (seq: number[], k: number) => k + 1 < seq.length && seq[k + 1] !== seq[k] + 1

export function describeFlow(seq: number[]): string {
  const parts: string[] = []
  let a = seq[0]
  let b = seq[0]
  for (let k = 1; k <= seq.length; k++) {
    if (k < seq.length && seq[k] === b + 1) { b = seq[k]; continue }
    if (a !== undefined) parts.push(a === b ? `${a}` : `${a}–${b}`)
    a = seq[k]; b = seq[k]
  }
  return parts.join(', ')
}
