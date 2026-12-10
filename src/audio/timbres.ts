// Eigene Synth-Klänge je Stimme (keine Samples, keine CDNs → passt zur CSP). Harmonische Spektren für PeriodicWave.
// Unterscheidbarkeit: Sopran weich/sinusnah mit Vibrato, Alt dreieckig, Tenor hohl (ungerade Obertöne), Bass obertonreich
// (kräftiger 2.–4. Oberton, damit er auch auf kleinen Lautsprechern und im Mix klar erkennbar bleibt).
export interface Timbre {
  /** Amplituden der Harmonischen 1..n */
  harmonics: number[]
  attack: number
  release: number
  vibratoHz: number
  vibratoCents: number
  /** Zusatzpegel, um Stimmen lautheitsmäßig auszugleichen */
  trim: number
}

export const TIMBRES: Record<'S' | 'A' | 'T' | 'B', Timbre> = {
  S: { harmonics: [1, 0.25, 0.08, 0.03], attack: 0.04, release: 0.12, vibratoHz: 5.2, vibratoCents: 14, trim: 0.9 },
  A: { harmonics: [1, 0.12, 0.11, 0.04, 0.04, 0.02], attack: 0.03, release: 0.1, vibratoHz: 0, vibratoCents: 0, trim: 0.9 },
  T: { harmonics: [1, 0, 0.5, 0, 0.3, 0, 0.18, 0, 0.1], attack: 0.025, release: 0.09, vibratoHz: 0, vibratoCents: 0, trim: 0.8 },
  B: { harmonics: [1, 0.9, 0.7, 0.5, 0.32, 0.2, 0.12, 0.07], attack: 0.015, release: 0.08, vibratoHz: 0, vibratoCents: 0, trim: 0.7 },
}

/** Klang für eine Stimme: nach Kennung, sonst nach der Lage (tiefste = Bass, höchste = Sopran). */
export function timbreFor(voiceId: string, rank: number, count: number): Timbre {
  const id = voiceId.toUpperCase()
  if (id === 'S' || id === 'A' || id === 'T' || id === 'B') return TIMBRES[id]
  if (id === 'M') return TIMBRES.A
  if (count <= 1) return TIMBRES.A
  const r = rank / (count - 1) // 0 = höchste
  return r < 0.25 ? TIMBRES.S : r < 0.55 ? TIMBRES.A : r < 0.85 ? TIMBRES.T : TIMBRES.B
}
