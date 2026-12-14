// Zeit ist linear: x = x0 + Schlag · ppb (ppb = Pixel je Schlag), für das ganze Lied gleich, jeder Takt gleich breit, der Cursor läuft
// mit gleichbleibender Geschwindigkeit. Dieses Modul wählt nur die EINE Dichte ppb (je nach dem, was die engsten Stellen brauchen) und
// bricht die Zeilenansicht in gleich lange Zeilen um. Rein und getestet.

/** Mindestplatz (Pixel) von einer Stelle im Takt (`rel` = Schlag ab Taktanfang) bis zur Stelle `to` (nächste Note derselben Stimme; Taktlänge = bis zum nächsten Takt). */
export interface Need { rel: number; to: number; px: number }

const EPS = 1e-6

/** Kleinste Dichte (Pixel je Schlag), bei der alle Ansprüche allein durch die Zeit erfüllt sind. */
export function requiredPpb(needs: Need[]): number {
  let m = 0
  for (const n of needs) if (n.to - n.rel > EPS) m = Math.max(m, n.px / (n.to - n.rel))
  return m
}

/** Kleinster Wert in [lo, hi], für den `fits` gilt (`fits` wächst mit ppb: mehr Platz passt nie schlechter). Passt schon `lo`, ist es `lo`; passt nicht einmal `hi`, ist es `hi`. */
export function solvePpb(lo: number, hi: number, fits: (ppb: number) => boolean, steps = 14): number {
  if (hi <= lo || fits(lo)) return lo
  if (!fits(hi)) return hi
  let a = lo
  let b = hi
  for (let i = 0; i < steps; i++) { const m = (a + b) / 2; if (fits(m)) b = m; else a = m }
  return b
}

/**
 * Zeilenansicht: Takte je Zeile aus Breite und gewünschter Dichte (mindestens einer). Die Dichte wird dann so angehoben, dass die
 * Zeile die Breite genau füllt; alle Zeilen haben gleich viele Takte.
 */
export function lineLayout(avail: number, bpb: number, wanted: number, maxBars = 8): { bars: number; ppb: number } {
  const bars = Math.max(1, Math.min(maxBars, Math.floor(avail / (bpb * Math.max(wanted, EPS)) + EPS)))
  return { bars, ppb: avail / (bars * bpb) }
}

export interface Line { kFrom: number; kTo: number }

/** Zeilen zu je `bars` Folgetakten ab k0 bis k1 (einschließlich); nur die letzte darf kürzer sein. */
export function breakLines(k0: number, k1: number, bars: number): Line[] {
  const n = Math.max(1, Math.floor(bars))
  const lines: Line[] = []
  for (let k = k0; k <= k1; k += n) lines.push({ kFrom: k, kTo: Math.min(k1 + 1, k + n) })
  return lines
}
