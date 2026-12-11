// Akkordsymbole → Töne: Parser (Am, F/G, Bb(sus4), Eb/G, Cm7, F(add9), Bb11 …) und Klavier-Satz (Bass tief, Akkord in der Mitte).
// Rein und getestet. Kein Lied, nur Zeichenketten.

export interface Chord {
  /** Grundton als Tonklasse 0–11 (C = 0) */
  root: number
  /** Basston als Tonklasse (Slash-Akkord), sonst null */
  bass: number | null
  /** Halbtöne über dem Grundton (aufsteigend, ohne Doppelte; Nonen/Undezimen über 12) */
  intervals: number[]
}

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const pcOf = (letter: string, acc: string): number => (((LETTER[letter] + (acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0)) % 12) + 12) % 12

/** `null` für Unlesbares oder „N.C.“ (kein Akkord). */
export function parseChord(symbol: string): Chord | null {
  let s = symbol.trim().replace(/\s+/g, '')
  if (!s || /^(N\.?C\.?|%|-)$/i.test(s)) return null
  const m = /^([A-G])([#b♯♭]?)(.*)$/.exec(s)
  if (!m) return null
  const root = pcOf(m[1], m[2])
  s = m[3]
  let bass: number | null = null
  const sl = /\/([A-G])([#b♯♭]?)$/.exec(s)
  if (sl) { bass = pcOf(sl[1], sl[2]); s = s.slice(0, sl.index) }
  s = s.replace(/[()]/g, '')

  let third = 4
  let fifth = 7
  let seventh: number | null = null
  let majSeventh = false
  let dim = false
  const extra = new Set<number>()
  let power = false
  // Art am Anfang
  if (/^(maj|Maj|MAJ|M(?!i)|Δ)/.test(s)) { majSeventh = true; s = s.replace(/^(maj|Maj|MAJ|M|Δ)/, '') }
  else if (/^(dim|°|o(?!\d))/.test(s)) { dim = true; third = 3; fifth = 6; s = s.replace(/^(dim|°|o)/, '') }
  else if (/^(aug|\+)/.test(s)) { fifth = 8; s = s.replace(/^(aug|\+)/, '') }
  else if (/^(min|mi|m|−|-)/.test(s)) { third = 3; s = s.replace(/^(min|mi|m|−|-)/, '') }
  let ext = 0
  while (s.length) {
    let t: RegExpExecArray | null
    if ((t = /^sus(2|4)?/.exec(s))) { third = t[1] === '2' ? 2 : 5 }
    else if ((t = /^add(2|4|6|9|11|13)/.exec(s))) { extra.add(({ 2: 14, 4: 17, 6: 9, 9: 14, 11: 17, 13: 21 } as Record<string, number>)[t[1]]) }
    else if ((t = /^(maj|M|Δ)(\d*)/.exec(s))) { majSeventh = true; if (t[2]) ext = Math.max(ext, Number(t[2])) }
    else if ((t = /^([#b♯♭])(5|9|11|13)/.exec(s))) {
      const up = t[1] === '#' || t[1] === '♯'
      if (t[2] === '5') fifth = up ? 8 : 6
      else extra.add(({ 9: up ? 15 : 13, 11: up ? 18 : 17, 13: up ? 21 : 20 } as Record<string, number>)[t[2]])
    }
    else if ((t = /^dim/.exec(s))) { dim = true; third = 3; fifth = 6 }
    else if ((t = /^(\d+)/.exec(s))) { ext = Math.max(ext, Number(t[1])) }
    else t = [s[0]] as unknown as RegExpExecArray // unbekanntes Zeichen überspringen
    s = s.slice(t[0].length)
  }
  if (ext === 5) power = true
  if (ext >= 7 || majSeventh) seventh = majSeventh ? 11 : dim && ext === 7 ? 9 : 10
  if (ext === 6) extra.add(9)
  if (ext >= 9) extra.add(14)
  if (ext >= 11) extra.add(17)
  if (ext >= 13) extra.add(21)
  const set = new Set<number>([0, power ? 7 : fifth])
  if (!power) set.add(third)
  if (seventh !== null) set.add(seventh)
  for (const e of extra) set.add(e)
  return { root, bass, intervals: [...set].sort((a, b) => a - b) }
}

/** Tiefster Ton mit Tonklasse `pc` im Bereich [lo, lo + 12). */
const lowest = (pc: number, lo: number) => lo + ((((pc - lo) % 12) + 12) % 12)

export interface Voicing {
  /** Basston (MIDI), tief */
  bass: number
  /** Akkordtöne in der Mitte (MIDI, aufsteigend) */
  chord: number[]
}
export const BASS_LOW = 36 // C2 … B2
export const CHORD_LOW = 55 // ab G3
export const CHORD_CENTER = 63

/** Klaviersatz: Bass im Bereich C2–B2, Akkord eng gelegt um D♯4 (Umkehrung mit der kleinsten Entfernung zur Mitte). */
export function voice(chord: Chord): Voicing {
  const bass = lowest(chord.bass ?? chord.root, BASS_LOW)
  const pcs = [...new Set(chord.intervals.map((i) => (chord.root + i) % 12))]
  let best: number[] = []
  let bestScore = Infinity
  for (let r = 0; r < pcs.length; r++) {
    const order = [...pcs.slice(r), ...pcs.slice(0, r)]
    const stack: number[] = []
    let prev = CHORD_LOW - 1
    for (const pc of order) { const n = lowest(pc, prev + 1); stack.push(n); prev = n }
    const mean = stack.reduce((a, b) => a + b, 0) / stack.length
    const score = Math.abs(mean - CHORD_CENTER) + (stack[stack.length - 1] > 76 ? 20 : 0)
    if (score < bestScore) { bestScore = score; best = stack }
  }
  return { bass, chord: best }
}

export interface PianoEvent { beat: number; dur: number; midis: number[]; vel: number }

/**
 * Ruhiges Muster für einen Akkord von `from` bis `to` (Viertelschläge): Bass und Akkord zusammen am Anfang, danach der Akkord
 * leiser alle zwei Schläge. Der Bass klingt über die ganze Dauer, der Klavierklang klingt von selbst ab.
 */
export function pianoPattern(chord: Chord, from: number, to: number): PianoEvent[] {
  const v = voice(chord)
  const len = to - from
  if (len <= 0.01) return []
  const out: PianoEvent[] = [{ beat: from, dur: len, midis: [v.bass], vel: 0.85 }, { beat: from, dur: Math.min(2, len), midis: v.chord, vel: 0.6 }]
  for (let o = 2; o < len - 0.01; o += 2) out.push({ beat: from + o, dur: Math.min(2, len - o), midis: v.chord, vel: 0.42 })
  return out
}
