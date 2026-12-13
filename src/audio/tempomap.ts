// Tempokarte („Modus B“): Aufnahme vom Pi läuft in ihrem eigenen Tempo, die Zeitachse des Players folgt den echten Taktzeiten.
// Die Karte kennt die Dauer jedes Folgetakts bei 100 % (Sekunden) und rechnet zwischen Folge-Schlägen und Sekunden um,
// innerhalb eines Takts linear. Rein und getestet.

export interface TempoMap {
  /** Schläge je Takt */
  bpb: number
  /** Dauer je Folgetakt bei 100 % (Sekunden) */
  durs: number[]
  /** Startzeit je Folgetakt, `starts[n]` = Gesamtdauer */
  starts: number[]
  /** Folge-Schlag (k · bpb = Beginn von Takt k) → Sekunden ab Folgebeginn. Vor Takt 0 und nach dem Ende linear mit der Dauer des ersten bzw. letzten Takts. */
  secOf(v: number): number
  /** Umkehrung von `secOf` */
  beatOf(s: number): number
  /** Dauer des Takts k (außerhalb: erster bzw. letzter Takt) */
  barDur(k: number): number
}

export function makeTempoMap(durs: number[], bpb: number): TempoMap {
  const d = durs.length ? durs.map((x) => (x > 0.01 ? x : 0.01)) : [bpb]
  const n = d.length
  const starts = [0]
  for (const x of d) starts.push(starts[starts.length - 1] + x)
  const clampK = (k: number) => Math.max(0, Math.min(n - 1, k))
  return {
    bpb, durs: d, starts,
    barDur: (k) => d[clampK(k)],
    secOf(v) {
      const k = clampK(Math.floor(v / bpb + 1e-9))
      return starts[k] + ((v - k * bpb) / bpb) * d[k]
    },
    beatOf(s) {
      let lo = 0
      if (s >= starts[n]) lo = n - 1
      else if (s > 0) { let hi = n - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= s) lo = m; else hi = m - 1 } }
      return lo * bpb + ((s - starts[lo]) / d[lo]) * bpb
    },
  }
}

/** Tempofaktor (1 = Notiertes Tempo): innerhalb eines halben bpm gilt 100 %, damit die Datei dort ungedehnt läuft. */
export const speedFor = (bpm: number, songBpm: number) => (Math.abs(bpm - songBpm) < 0.5 ? 1 : bpm / songBpm)
