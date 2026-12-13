// Aufnahme vom Pi: Zeitplan (timemap) → Abschnitte der Aufnahme je gespielter Folgetakt. Rein und getestet.
// Die timemap liefert je Takt der notierten Spielfolge (k = Index, bar = gedruckte Nummer) den Startpunkt in der Datei;
// dazwischen wird linear interpoliert, fehlende Takte (die Aufnahme überspringt sie) bleiben stumm und der Synthesizer übernimmt.
import type { TimemapEntry } from '../data/types'
import { matchAuto, type RecRun } from './recording'

export interface BarSpan { k: number; bar: number; t0: number; t1: number }

/** Zeitspannen je Eintrag. Ende = Start des nächsten Takts (k + 1), sonst `end` bzw. die mittlere Taktlänge, nie über den nächsten Eintrag hinaus. */
export function barSpans(timemap: TimemapEntry[], end: number | undefined): BarSpan[] {
  const e = [...timemap].sort((a, b) => a.k - b.k)
  const lens = e.slice(1).filter((x, i) => x.k === e[i].k + 1).map((x, i) => x.t - e[i].t).filter((d) => d > 0).sort((a, b) => a - b)
  const med = lens.length ? lens[Math.floor(lens.length / 2)] : 2
  return e.map((x, i) => {
    const next = e[i + 1]
    let t1: number
    if (next && next.k === x.k + 1) t1 = next.t
    else if (!next && end !== undefined && end > x.t) t1 = end
    else t1 = x.t + med
    if (next && t1 > next.t) t1 = next.t
    return { k: x.k, bar: x.bar, t0: x.t, t1: Math.max(x.t + 0.05, t1) }
  })
}

/** Eintrag zum k-ten Takt der Spielfolge der Aufnahme: gleiches k und gleiche Taktnummer, sonst gleiche Taktnummer mit dem nächsten k. */
export function spanFor(spans: BarSpan[], k: number, bar: number): BarSpan | null {
  const exact = spans.find((s) => s.k === k && s.bar === bar)
  if (exact) return exact
  let best: BarSpan | null = null
  for (const s of spans) if (s.bar === bar && (!best || Math.abs(s.k - k) < Math.abs(best.k - k))) best = s
  return best
}

export interface TimemapPlan { runs: RecRun[]; /** Folgetakte ohne Aufnahme (dort spielt der Synthesizer) */ gaps: number[] }

/**
 * Abschnitte für die Folgetakte k0…k1. Aufeinanderfolgende Takte, die in der Datei zusammenhängen und deren Tempo
 * höchstens 6 % abweicht, werden zu einem Abschnitt (mittleres Tempo) vereint.
 * Mit `natural` (Modus B, die Zeitachse folgt der Aufnahme) zählt nur der Zusammenhang in der Datei (auf 5 ms genau), nicht das Tempo.
 */
export function planTimemapRuns(seq: number[], auto: number[], spans: BarSpan[], k0: number, k1: number, bpb: number, natural = false): TimemapPlan {
  const ka = matchAuto(seq, auto, 0) // vom Anfang der Folge zuordnen, damit ein Bereich in der Wiederholung den zweiten Durchgang trifft
  const runs: RecRun[] = []
  const gaps: number[] = []
  const lastEnd = new Map<RecRun, number>()
  for (let k = k0; k <= k1 && k < seq.length; k++) {
    const span = ka[k] >= 0 ? spanFor(spans, ka[k], seq[k]) : null
    if (!span) { gaps.push(k); continue }
    const spb = (span.t1 - span.t0) / bpb
    const prev = runs[runs.length - 1]
    if (prev && prev.vEnd === k * bpb && Math.abs((lastEnd.get(prev) ?? -9) - span.t0) < (natural ? 0.005 : 0.05) && (natural || Math.abs(spb / prev.secPerBeat - 1) <= 0.06)) {
      prev.vEnd = (k + 1) * bpb
      prev.secPerBeat = (span.t1 - prev.fileStart) / (prev.vEnd - prev.vStart)
      lastEnd.set(prev, span.t1)
      continue
    }
    const run: RecRun = { vStart: k * bpb, vEnd: (k + 1) * bpb, fileStart: span.t0, secPerBeat: spb }
    runs.push(run)
    lastEnd.set(run, span.t1)
  }
  return { runs, gaps }
}

/**
 * Dauer je Folgetakt k (Sekunden bei 100 %) für die Tempokarte: so lang wie in der Aufnahme (Zeitspanne des zugeordneten Takts),
 * Takte ohne Aufnahme (Lücken) so lang wie notiert (60 · bpb / Liedtempo).
 */
export function tempoDurations(seq: number[], auto: number[], spans: BarSpan[], bpb: number, songBpm: number): number[] {
  const ka = matchAuto(seq, auto, 0)
  return seq.map((bar, k) => {
    const span = ka[k] >= 0 ? spanFor(spans, ka[k], bar) : null
    return span ? span.t1 - span.t0 : (60 * bpb) / songBpm
  })
}

/** Mittleres Tempo der Aufnahme in Vierteln pro Minute (Median über die Takte), für die Anzeige. */
export function recordingBpm(spans: BarSpan[], bpb: number): number | null {
  const v = spans.map((s) => (60 * bpb) / (s.t1 - s.t0)).sort((a, b) => a - b)
  return v.length ? v[Math.floor(v.length / 2)] : null
}

/** Faktor der Tonhöhe, mit dem die Aufnahme abgespielt wird, damit sie zu den Noten passt (`transpose` Halbtöne zu hoch). */
export const pitchFactor = (transpose: number, originalKey: boolean) => (originalKey ? 1 : 2 ** (-transpose / 12))
