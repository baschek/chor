// SMuFL-Glyphen (Standard Music Font Layout) der Schrift Bravura (SIL OFL 1.1, Lizenz: public/licenses/Bravura-OFL.txt).
// Alle Maße in Notenlinien-Abständen („Spaces“); die Schriftgröße beträgt 4 Spaces.
export const G = {
  gClef: 0xe050,
  gClef8vb: 0xe052,
  fClef: 0xe062,
  noteheadWhole: 0xe0a2,
  noteheadHalf: 0xe0a3,
  noteheadBlack: 0xe0a4,
  noteheadXBlack: 0xe0a9,
  augmentationDot: 0xe1e7,
  accidentalFlat: 0xe260,
  accidentalNatural: 0xe261,
  accidentalSharp: 0xe262,
  flag8thUp: 0xe240,
  flag8thDown: 0xe241,
  flag16thUp: 0xe242,
  flag16thDown: 0xe243,
  restWhole: 0xe4e3,
  restHalf: 0xe4e4,
  restQuarter: 0xe4e5,
  rest8th: 0xe4e6,
  rest16th: 0xe4e7,
  fermataAbove: 0xe4c0,
  timeSig0: 0xe080,
} as const

export const glyph = (cp: number) => String.fromCodePoint(cp)
/** Ziffern einer Taktangabe als SMuFL-Zeichenkette. */
export const timeSigDigits = (n: number) => [...String(n)].map((d) => glyph(G.timeSig0 + Number(d))).join('')

/** Breiten in Spaces (aus den Bravura-Metadaten). */
export const W = {
  noteheadBlack: 1.18,
  noteheadHalf: 1.18,
  noteheadWhole: 1.688,
  accidentalSharp: 1.0,
  accidentalFlat: 0.9,
  accidentalNatural: 0.67,
  stem: 0.12,
  staffLine: 0.13,
  ledgerLine: 0.16,
  barline: 0.16,
  digit: 1.8,
} as const

export const FONT = 'Bravura'
