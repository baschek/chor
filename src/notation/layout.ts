// Notenlayout (rein, ohne Zeichnen): Noten, Pausen, Haltebögen und Vorzeichen je Stimme aus dem Lied-Modell.
// Zeit ist linear: x = Schlag · Pixel pro Schlag. Das Band läuft deshalb gleichmäßig am Lesekopf vorbei.
import type { NoteData, SongData } from '../data/types'
import { beatsPerBar, buildVoiceNotes, parseTimeSignature, type TNote } from '../music/timeline'
import { clefInfo, detectFifths, keyAlterations, octaveShift, parseKey, staffPosition, writtenMidi, type ClefInfo } from './pitch'

const EPS = 1e-6

export type NoteValue = 'whole' | 'half' | 'quarter' | 'eighth' | 'sixteenth'
export interface Piece { value: NoteValue; dots: 0 | 1; beats: number }

/** Darstellbare Notenwerte in Viertelnoten, absteigend (punktierte zuerst vor dem einfachen Wert). */
const PIECES: Piece[] = [
  { value: 'whole', dots: 0, beats: 4 },
  { value: 'half', dots: 1, beats: 3 },
  { value: 'half', dots: 0, beats: 2 },
  { value: 'quarter', dots: 1, beats: 1.5 },
  { value: 'quarter', dots: 0, beats: 1 },
  { value: 'eighth', dots: 1, beats: 0.75 },
  { value: 'eighth', dots: 0, beats: 0.5 },
  { value: 'sixteenth', dots: 0, beats: 0.25 },
]

/** Notenwert zu einer exakten Dauer (Viertelnoten) oder null, wenn es keinen einzelnen Wert gibt. */
export function pieceFor(beats: number): Piece | null {
  return PIECES.find((p) => Math.abs(p.beats - beats) < EPS) ?? null
}

/** Zerlegt eine Dauer in darstellbare Werte (für Bindebögen); Reste unter einer Sechzehntel entfallen. */
export function durationPieces(beats: number): Piece[] {
  const out: Piece[] = []
  let rest = beats
  while (rest > 0.25 - EPS) {
    const p = PIECES.find((x) => x.beats <= rest + EPS) as Piece
    out.push(p)
    rest -= p.beats
  }
  return out
}

/** Pausen für eine Lücke [from, to) innerhalb eines Takts (ohne Punktierung, am Schlag ausgerichtet). */
export function restPieces(from: number, to: number, barStart: number): { start: number; piece: Piece }[] {
  const out: { start: number; piece: Piece }[] = []
  const simple = PIECES.filter((p) => p.dots === 0)
  let t = from
  while (t < to - 0.25 + EPS) {
    const rel = t - barStart
    const p = simple.find((x) => x.beats <= to - t + EPS && Math.abs(rel / x.beats - Math.round(rel / x.beats)) < EPS) ?? simple[simple.length - 1]
    out.push({ start: t, piece: p })
    t += p.beats
  }
  return out
}

export interface NoteItem {
  type: 'note'
  voice: string
  /** absoluter Beginn in Viertelnoten ab Takt 1 */
  start: number
  /** Dauer dieses Stücks */
  dur: number
  piece: Piece
  bar: number
  /** klingende MIDI-Höhe (null = Klatschen) */
  midi: number | null
  written: number | null
  /** Notenlinien-Position (0 = unterste Linie) */
  pos: number
  accidental: -1 | 0 | 1 | null
  stemUp: boolean
  /** Bindebogen zum nächsten Stück derselben Tonhöhe */
  tieNext: boolean
  /** Schlüssel in den Ergebnissen der Auswertung (`start|midi` der zusammengefassten Note) */
  scoreKey: string | null
  uncertain: boolean
  fermata: boolean
  clap: boolean
  /** Silben aller Strophen am Notenbeginn (Vertrag v2), nur am ersten Stück einer Note */
  lyrics?: string[]
}
/** Eine Silbenstelle: Notenbeginn der Stimme mit Text (Akkorde zählen einmal). */
export interface LyricItem { start: number; dur: number; bar: number; lyrics: string[] }
export interface RestItem { type: 'rest'; voice: string; start: number; dur: number; piece: Piece; bar: number; wholeBar: boolean }

export interface VoiceLayout {
  id: string
  name: string
  clef: ClefInfo
  /** Oktavverschiebung Schrift/Klang (Tenor im Violinschlüssel mit 8: −1) */
  shift: number
  notes: NoteItem[]
  rests: RestItem[]
  /** dieselben Elemente nach Takt gruppiert (für die Anzeige in Spielfolge) */
  notesByBar: Map<number, NoteItem[]>
  restsByBar: Map<number, RestItem[]>
  /** Silbenstellen nach Beginn sortiert (leer ohne Liedtext) */
  lyricItems: LyricItem[]
  lyricsByBar: Map<number, LyricItem[]>
  /** Text zum Mitlesen: eigener Text, sonst je Takt der Text einer Stimme mit genau demselben Rhythmus (sonst leer) */
  readLyricsByBar: Map<number, LyricItem[]>
  /** Notenbeginne je Takt (ohne Haltebogen-Fortsetzungen), Schläge ab Liedanfang */
  onsetsByBar: Map<number, number[]>
}
export interface SongLayout {
  bpb: number
  bars: number
  fifths: number
  timeNum: number
  timeDen: number
  voices: VoiceLayout[]
}

const keyOf = (start: number, midi: number | null) => `${start}|${midi}`

/** Tonart: Feld im Lied, sonst aus allen Tonhöhen abgeleitet (nach Dauer gewichtet). */
export function songFifths(song: SongData): number {
  const given = parseKey(song as Record<string, unknown>)
  if (given !== null) return given
  const ms: { midi: number; weight: number }[] = []
  for (const v of song.voices) {
    for (const n of song.notes?.[v.id] ?? []) {
      if (n.midi === null || n.kind === 'clap') continue
      ms.push({ midi: writtenMidi(n.midi, v), weight: Math.max(0.25, n.dur) })
    }
  }
  return detectFifths(ms)
}

export function buildLayout(song: SongData): SongLayout {
  const bpb = beatsPerBar(song.time_signature)
  const { num, den } = parseTimeSignature(song.time_signature)
  const fifths = songFifths(song)
  const keyAlt = keyAlterations(fifths)
  const merged = buildVoiceNotes(song)
  const voices: VoiceLayout[] = song.voices.map((v) => {
    const clef = clefInfo(v.clef)
    const raw: NoteData[] = [...(song.notes?.[v.id] ?? [])].sort((a, b) => (a.bar - 1) * bpb + a.beat - ((b.bar - 1) * bpb + b.beat))
    const mergedNotes: TNote[] = merged[v.id] ?? []
    const scoreKeyFor = (start: number, midi: number | null): string | null => {
      if (midi === null) return null
      const m = mergedNotes.find((t) => t.midi === midi && t.start - EPS <= start && start < t.start + t.dur - EPS)
      return m ? keyOf(m.start, m.midi) : null
    }
    // Stücke bilden: an Taktgrenzen und Notenwerten teilen
    const pieces: NoteItem[] = []
    raw.forEach((n, ri) => {
      const start0 = (n.bar - 1) * bpb + n.beat
      const clap = n.midi === null || n.kind === 'clap'
      const written = n.midi === null ? null : writtenMidi(n.midi, v)
      const sp = written === null ? null : staffPosition(written, fifths, clef)
      const next = raw.slice(ri + 1).find((x) => x.midi === n.midi && Math.abs((x.bar - 1) * bpb + x.beat - (start0 + n.dur)) < EPS)
      const tied = !!n.tie && !!next
      let t = start0
      const end = start0 + n.dur
      const segs: { start: number; dur: number }[] = []
      while (t < end - EPS) {
        const barEnd = (Math.floor(t / bpb + EPS) + 1) * bpb
        const segEnd = Math.min(end, barEnd)
        segs.push({ start: t, dur: segEnd - t })
        t = segEnd
      }
      const subs: { start: number; dur: number; piece: Piece }[] = []
      for (const s of segs) {
        let at = s.start
        for (const p of durationPieces(s.dur)) { subs.push({ start: at, dur: p.beats, piece: p }); at += p.beats }
      }
      const verses = n.lyrics && n.lyrics.length ? n.lyrics : n.lyric ? [n.lyric] : undefined
      subs.forEach((s, i) => {
        pieces.push({
          type: 'note', voice: v.id, start: s.start, dur: s.dur, piece: s.piece, bar: Math.floor(s.start / bpb + EPS) + 1,
          midi: n.midi, written, pos: sp ? sp.pos : 4, accidental: null,
          stemUp: sp ? sp.pos < 4 : false,
          tieNext: i < subs.length - 1 || tied, scoreKey: scoreKeyFor(start0, n.midi), uncertain: !!n.uncertain, fermata: !!n.fermata && i === 0, clap,
          ...(i === 0 && verses && !clap ? { lyrics: verses } : {}),
        })
      })
    })
    // Vorzeichen: je Takt gelten Zufallszeichen bis zum Taktstrich
    let barNo = -1
    let state = new Map<number, number>()
    for (const it of pieces) {
      if (it.written === null) continue
      if (it.bar !== barNo) { barNo = it.bar; state = new Map() }
      const sp = staffPosition(it.written, fifths, clef).spelled
      const stepKey = sp.octave * 7 + sp.letter
      const cur = state.get(stepKey) ?? keyAlt[sp.letter]
      if (sp.alter !== cur) { it.accidental = sp.alter; state.set(stepKey, sp.alter) }
    }
    // Pausen in den Lücken jedes Takts
    const rests: RestItem[] = []
    for (let bar = 1; bar <= song.bars; bar++) {
      const b0 = (bar - 1) * bpb
      const b1 = bar * bpb
      const inBar = pieces.filter((p) => p.start < b1 - EPS && p.start + p.dur > b0 + EPS).sort((a, b) => a.start - b.start)
      let t = b0
      for (const p of inBar) {
        if (p.start > t + EPS) addRests(t, p.start)
        t = Math.max(t, p.start + p.dur)
      }
      if (t < b1 - EPS) addRests(t, b1)
      function addRests(from: number, to: number) {
        if (Math.abs(from - b0) < EPS && Math.abs(to - b1) < EPS) {
          rests.push({ type: 'rest', voice: v.id, start: b0, dur: bpb, piece: { value: 'whole', dots: 0, beats: bpb }, bar, wholeBar: true })
          return
        }
        for (const r of restPieces(from, to, b0)) rests.push({ type: 'rest', voice: v.id, start: r.start, dur: r.piece.beats, piece: r.piece, bar, wholeBar: false })
      }
    }
    const notesByBar = new Map<number, NoteItem[]>()
    for (const n of pieces) { const l = notesByBar.get(n.bar); if (l) l.push(n); else notesByBar.set(n.bar, [n]) }
    const restsByBar = new Map<number, RestItem[]>()
    for (const r of rests) { const l = restsByBar.get(r.bar); if (l) l.push(r); else restsByBar.set(r.bar, [r]) }
    const lyricItems: LyricItem[] = []
    const seenStart = new Set<number>()
    for (const p of [...pieces].sort((a, b) => a.start - b.start)) {
      if (!p.lyrics || seenStart.has(p.start)) continue
      seenStart.add(p.start)
      lyricItems.push({ start: p.start, dur: p.dur, bar: p.bar, lyrics: p.lyrics })
    }
    const lyricsByBar = new Map<number, LyricItem[]>()
    for (const l of lyricItems) { const x = lyricsByBar.get(l.bar); if (x) x.push(l); else lyricsByBar.set(l.bar, [l]) }
    const onsetsByBar = new Map<number, number[]>()
    raw.forEach((n, ri) => {
      const prev = ri > 0 ? raw[ri - 1] : null
      const start = (n.bar - 1) * bpb + n.beat
      const cont = !!prev && !!prev.tie && prev.midi === n.midi && Math.abs((prev.bar - 1) * bpb + prev.beat + prev.dur - start) < EPS
      if (cont) return
      const l = onsetsByBar.get(n.bar); if (l) l.push(start); else onsetsByBar.set(n.bar, [start])
    })
    return { id: v.id, name: v.name, clef, shift: octaveShift(v), notes: pieces, rests, notesByBar, restsByBar, lyricItems, lyricsByBar, readLyricsByBar: lyricsByBar, onsetsByBar }
  })
  borrowLyrics(voices)
  return { bpb, bars: song.bars, fifths, timeNum: num, timeDen: den, voices }
}

const sameStarts = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < EPS)

/**
 * Text zum Mitlesen für Stimmen ohne eigenen Text: je Takt der Text der ersten Stimme mit Text, deren Notenbeginne genau
 * gleich sind (gleicher Rhythmus, z. B. Männer = Sopran eine Oktave tiefer). Anders rhythmisierte Takte bleiben ohne Text.
 */
export function borrowLyrics(voices: VoiceLayout[]) {
  const donors = voices.filter((v) => v.lyricItems.length)
  for (const v of voices) {
    if (v.lyricItems.length || !donors.length) continue
    const m = new Map<number, LyricItem[]>()
    for (const [bar, starts] of v.onsetsByBar) {
      const mine = [...starts].sort((a, b) => a - b)
      for (const d of donors) {
        const items = d.lyricsByBar.get(bar)
        const theirs = [...(d.onsetsByBar.get(bar) ?? [])].sort((a, b) => a - b)
        if (items?.length && sameStarts(mine, theirs)) { m.set(bar, items); break }
      }
    }
    v.readLyricsByBar = m
  }
}

const cache = new WeakMap<SongData, SongLayout>()
export function layoutFor(song: SongData): SongLayout {
  let l = cache.get(song)
  if (!l) { l = buildLayout(song); cache.set(song, l) }
  return l
}

/** Erster Index mit `items[i].start >= beat` (Elemente nach Beginn sortiert). */
export function lowerBound(items: { start: number }[], beat: number): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) { const m = (lo + hi) >> 1; if (items[m].start < beat) lo = m + 1; else hi = m }
  return lo
}
/** Elemente, die sich mit [from, to) überlappen (Stücke sind nicht länger als ein Takt, daher genügt ein Vorlauf von `maxDur`). */
export function visibleItems<T extends { start: number; dur: number }>(items: T[], from: number, to: number, maxDur = 4): T[] {
  const out: T[] = []
  for (let i = lowerBound(items, from - maxDur); i < items.length && items[i].start < to; i++) {
    if (items[i].start + items[i].dur > from) out.push(items[i])
  }
  return out
}

/** x-Position (Pixel) eines Schlags. */
export const beatX = (beat: number, startBeat: number, anchorX: number, ppb: number) => anchorX + (beat - startBeat) * ppb
/** x-Position des Taktanfangs (Takt 1 = 0 Schläge). */
export const barX = (bar: number, bpb: number, startBeat: number, anchorX: number, ppb: number) => beatX((bar - 1) * bpb, startBeat, anchorX, ppb)
/** Schlag zu einer x-Position. */
export const xToBeat = (x: number, startBeat: number, anchorX: number, ppb: number) => startBeat + (x - anchorX) / ppb

/** Folgetakte, die im Fenster [fromBeat, toBeat) (Folge-Schläge) sichtbar sind: Index k, gedruckter Takt und Verschiebung gegenüber der gedruckten Zeit. */
export function visibleBars(seq: number[], bpb: number, fromBeat: number, toBeat: number): { k: number; bar: number; shift: number }[] {
  const out: { k: number; bar: number; shift: number }[] = []
  const k0 = Math.max(0, Math.floor(fromBeat / bpb))
  const k1 = Math.min(seq.length - 1, Math.ceil(toBeat / bpb))
  for (let k = k0; k <= k1; k++) out.push({ k, bar: seq[k], shift: (k - (seq[k] - 1)) * bpb })
  return out
}
/** Schlüssel der Bewertung einer Note im Folgetakt k (für gebundene Folgestücke wird auf den Takt des Notenbeginns zurückgerechnet). */
export function resultKey(k: number, bar: number, scoreKey: string, bpb: number): string {
  const start = Number(scoreKey.split('|')[0])
  const noteBar = Math.floor(start / bpb + EPS) + 1
  return `${k - (bar - noteBar)}|${scoreKey}`
}
