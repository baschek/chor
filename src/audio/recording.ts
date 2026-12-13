// Eigene Aufnahme als Hintergrund: Zuordnung Takt → Position in der Datei, Versatz-/Tempo-Schätzung aus Antipp-Zeiten
// und ein einfaches Zeitdehnen (WSOLA, Tonhöhe bleibt). Alles bis auf `buildRunBuffers` rein und getestet.

export interface RecSettings {
  source: 'synth' | 'recording' | 'both'
  /** Zeit in der Datei (ms), zu der Takt 1 Schlag 1 beginnt (positiv: Vorlauf/Stille am Anfang der Datei) */
  offsetMs: number
  /** Tempo der Aufnahme geteilt durch das notierte Tempo (1 = gleich, 1,1 = Aufnahme 10 % schneller) */
  tempoFactor: number
  synthVol: number
  recVol: number
  /** Originaltonart: Aufnahme unverändert, Synthesizer und Auswertung gehen um `transpose` nach oben */
  originalKey?: boolean
}
export const DEFAULT_REC: RecSettings = { source: 'synth', offsetMs: 0, tempoFactor: 1, synthVol: 1, recVol: 1 }

/** Aufnahme-Abschnitt: Folge-Takte [vStart, vEnd) laufen ab der Dateiposition `fileStart` (Sekunden, in der Datei) mit `fileRate` Dateisekunden pro Liedschlag. */
export interface RecRun { vStart: number; vEnd: number; fileStart: number; secPerBeat: number }

/**
 * Ordnet jedem gespielten Folgetakt k einen Index in der berechneten Spielfolge `auto` zu (dort läuft die Aufnahme):
 * jeweils das nächste Vorkommen des Takts nach der letzten Zuordnung, sonst das erste.
 */
export function matchAuto(seq: number[], auto: number[], k0 = 0): number[] {
  const out: number[] = []
  let last = -1
  for (let k = 0; k < seq.length; k++) {
    if (k < k0) { out.push(-1); continue }
    let ka = -1
    for (let i = last + 1; i < auto.length; i++) if (auto[i] === seq[k]) { ka = i; break }
    if (ka < 0) ka = auto.indexOf(seq[k])
    out.push(ka)
    if (ka >= 0) last = ka
  }
  return out
}

/**
 * Abschnitte des Übungsbereichs k0…k1, in denen die Aufnahme ohne Sprung weiterläuft (zusammenhängende Takte der Spielfolge der Aufnahme).
 * Position in der Datei = Versatz + Liedschlag der Aufnahmefolge · 60 / (notiertes Tempo · Tempofaktor).
 */
export function planRuns(seq: number[], auto: number[], k0: number, k1: number, bpb: number, songBpm: number, s: Pick<RecSettings, 'offsetMs' | 'tempoFactor'>): RecRun[] {
  const ka = matchAuto(seq, auto, 0) // vom Anfang zuordnen: ein Bereich in der Wiederholung trifft den zweiten Durchgang
  const secPerBeat = 60 / (songBpm * Math.max(0.2, s.tempoFactor))
  const runs: RecRun[] = []
  for (let k = k0; k <= k1 && k < seq.length; k++) {
    if (ka[k] < 0) continue
    const prev = runs[runs.length - 1]
    if (prev && prev.vEnd === k * bpb && ka[k - 1] >= 0 && ka[k] === ka[k - 1] + 1) { prev.vEnd = (k + 1) * bpb; continue }
    runs.push({ vStart: k * bpb, vEnd: (k + 1) * bpb, fileStart: s.offsetMs / 1000 + ka[k] * bpb * secPerBeat, secPerBeat })
  }
  return runs
}

/** Ergebnis der Antipp-Schätzung. */
export interface TapEstimate {
  /** Zeit (Sekunden in der Datei), zu der Takt 1 Schlag 1 beginnt */
  offsetSec: number
  /** Abstand der Schläge in Sekunden */
  beatSec: number
  /** Tempo der Aufnahme in Schlägen (Vierteln) pro Minute */
  bpm: number
  /** Tempofaktor = Aufnahme-Tempo / notiertes Tempo */
  factor: number
  /** benutzte Taps und mittlere Abweichung (ms) */
  used: number
  residualMs: number
}

/**
 * Schätzt Startversatz und Tempo aus Tipp-Zeiten (Sekunden in der Datei) auf aufeinanderfolgende Schläge ab Takt 1 Schlag 1.
 * Ausgelassene Schläge werden über den Median-Abstand erkannt; Ausreißer (> 25 % eines Schlags neben der Ausgleichsgeraden) fallen einzeln heraus.
 * Der erste Tipp gilt als Schlag 1 von Takt 1. `latencySec` rechnet eine feste Antippverzögerung heraus.
 */
export function estimateFromTaps(taps: number[], songBpm: number, latencySec = 0): TapEstimate | null {
  const t = taps.filter((x) => Number.isFinite(x)).map((x) => x - latencySec).sort((a, b) => a - b)
  if (t.length < 3) return null
  const gaps = t.slice(1).map((x, i) => x - t[i]).filter((g) => g > 0.08)
  if (gaps.length < 2) return null
  const med = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]
  // Schlagindex je Tipp relativ zum ersten
  let pts: { i: number; t: number }[] = []
  const seen = new Set<number>()
  for (const x of t) {
    const i = Math.round((x - t[0]) / med)
    if (seen.has(i)) continue
    seen.add(i)
    pts.push({ i, t: x })
  }
  if (pts.length < 3) return null
  let fit = linfit(pts)
  while (pts.length > 3) {
    let worst = 0
    let wr = 0
    pts.forEach((p, idx) => { const r = Math.abs(p.t - (fit.a + fit.b * p.i)); if (r > wr) { wr = r; worst = idx } })
    if (wr <= 0.25 * fit.b) break
    pts = pts.filter((_, idx) => idx !== worst)
    fit = linfit(pts)
  }
  if (!(fit.b > 0.1 && fit.b < 3)) return null
  const resid = Math.sqrt(pts.reduce((s, p) => s + (p.t - (fit.a + fit.b * p.i)) ** 2, 0) / pts.length)
  const bpm = 60 / fit.b
  return { offsetSec: fit.a, beatSec: fit.b, bpm, factor: bpm / songBpm, used: pts.length, residualMs: resid * 1000 }
}
function linfit(pts: { i: number; t: number }[]) {
  const n = pts.length
  const mi = pts.reduce((s, p) => s + p.i, 0) / n
  const mt = pts.reduce((s, p) => s + p.t, 0) / n
  let num = 0
  let den = 0
  for (const p of pts) { num += (p.i - mi) * (p.t - mt); den += (p.i - mi) ** 2 }
  const b = den > 0 ? num / den : 0
  return { a: mt - b * mi, b }
}

/**
 * Zeitdehnen ohne Tonhöhenänderung (WSOLA). `rate` > 1 = schneller (kürzer), < 1 = langsamer.
 * Die Verschiebung der Fenster wird auf der (grob abgetasteten) Mono-Summe gesucht und für alle Kanäle benutzt.
 */
export function stretch(channels: Float32Array[], rate: number, win = 2048): Float32Array[] {
  const len = channels[0]?.length ?? 0
  if (!len || Math.abs(rate - 1) < 1e-4) return channels.map((c) => c.slice())
  const hs = win >> 1
  const ha = hs * rate
  const outLen = Math.max(1, Math.round(len / rate))
  const out = channels.map(() => new Float32Array(outLen + win))
  const hann = new Float32Array(win)
  for (let i = 0; i < win; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win)
  const mono = new Float32Array(len)
  for (const c of channels) for (let i = 0; i < len; i++) mono[i] += c[i] / channels.length
  const D = 8 // Dezimierung für die Suche
  const dn = Math.floor(win / D)
  const delta = Math.min(win >> 2, 384)
  let prev = 0 // gewählte Position des letzten Fensters (Eingang)
  const frames = Math.ceil(outLen / hs) + 1
  for (let f = 0; f < frames; f++) {
    const nominal = Math.round(f * ha)
    let pos = nominal
    if (f > 0) {
      const refStart = prev + hs // natürliche Fortsetzung des letzten Fensters
      let best = -Infinity
      for (let d = -delta; d <= delta; d += 2) {
        const c = nominal + d
        if (c < 0 || c + win > len || refStart + win > len) continue
        let sum = 0
        for (let j = 0; j < dn; j++) sum += mono[refStart + j * D] * mono[c + j * D]
        if (sum > best) { best = sum; pos = c }
      }
    }
    if (pos + win > len) pos = Math.max(0, len - win)
    prev = pos
    const o = f * hs
    for (let ch = 0; ch < channels.length; ch++) {
      const src = channels[ch]
      const dst = out[ch]
      for (let i = 0; i < win && o + i < dst.length; i++) dst[o + i] += src[pos + i] * hann[i]
    }
  }
  return out.map((c) => c.slice(0, outLen))
}

/** Hinweis: Dehnen nur, wenn der Unterschied hörbar ist; sonst Originalpuffer verwenden. */
export const needsStretch = (rate: number) => Math.abs(rate - 1) > 0.004

export interface RunBuffer { run: RecRun; /** Abspielrate des Puffers (Tonhöhenausgleich bei Transposition) */ playRate: number; buffer: AudioBuffer; /** Start im Puffer (s) */ offset: number; /** Dauer (s) */ duration: number; /** Verzögerung (s) nach dem Lauf-Start, falls die Datei erst später beginnt */ delay: number; raw: boolean }

/**
 * Pufferstücke je Aufnahme-Abschnitt. `rate` = Dateisekunden je gespielter Sekunde (notiertes Tempo · Tempofaktor / Übungstempo):
 * ≠ 1 → gedehnt, die Tonhöhe bleibt. Läuft ein Abschnitt vor den Dateianfang, beginnt er entsprechend später.
 */
export function buildRunBuffers(ctx: BaseAudioContext, raw: AudioBuffer, runs: RecRun[], rateOf: number | ((run: RecRun) => number), pitch = 1): RunBuffer[] {
  const out: RunBuffer[] = []
  for (const run of runs) {
    const rate = (typeof rateOf === 'number' ? rateOf : rateOf(run)) / pitch // Dehnung; abgespielt wird mit `pitch`
    const dur = (run.vEnd - run.vStart) * run.secPerBeat
    let from = run.fileStart
    let delayFile = 0
    if (from < 0) { delayFile = -from; from = 0 }
    const to = Math.min(raw.duration, run.fileStart + dur)
    if (to <= from) continue
    const sr = raw.sampleRate
    const i0 = Math.floor(from * sr)
    const i1 = Math.min(raw.length, Math.ceil(to * sr))
    const chans: Float32Array[] = []
    for (let c = 0; c < raw.numberOfChannels; c++) chans.push(raw.getChannelData(c).subarray(i0, i1))
    if (needsStretch(rate)) {
      const st = stretch(chans, rate)
      const buf = ctx.createBuffer(st.length, st[0].length, sr)
      st.forEach((d, c) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, c))
      out.push({ run, buffer: buf, offset: 0, duration: buf.duration, delay: delayFile / rate / pitch, raw: false, playRate: pitch })
    } else {
      out.push({ run, buffer: raw, offset: from, duration: to - from, delay: delayFile / pitch, raw: true, playRate: pitch })
    }
  }
  return out
}

export interface RunSlice { buffer: AudioBuffer; /** Liedschlag, ab dem das Stück läuft */ atBeat: number; /** zusätzliche Verzögerung (s) */ lead: number; offset: number; duration: number; rate: number }

/**
 * Stücke der gedehnten Puffer ab Liedschlag `fromBeat` bei `bpm` (Pufferzeit je Schlag = 60/bpm · Abspielrate). Rein.
 * `elapsedOf(run, v)` = gespielte Sekunden seit Abschnittsbeginn bis Folge-Schlag v; Standard linear mit `bpm`,
 * mit Tempokarte (Modus B) über die echten Taktzeiten.
 */
export function runBufferSlices(buffers: RunBuffer[], fromBeat: number, bpm: number, elapsedOf: (run: RecRun, v: number) => number = (run, v) => ((v - run.vStart) * 60) / bpm): RunSlice[] {
  const out: RunSlice[] = []
  for (const rb of buffers) {
    if (rb.run.vEnd <= fromBeat + 1e-9) continue
    const v = Math.max(rb.run.vStart, fromBeat)
    const elapsed = elapsedOf(rb.run, v)
    if (elapsed < rb.delay) { out.push({ buffer: rb.buffer, atBeat: v, lead: rb.delay - elapsed, offset: rb.offset, duration: rb.duration, rate: rb.playRate }); continue }
    const cut = (elapsed - rb.delay) * rb.playRate
    if (cut >= rb.duration - 1e-3) continue
    out.push({ buffer: rb.buffer, atBeat: v, lead: 0, offset: rb.offset + cut, duration: rb.duration - cut, rate: rb.playRate })
  }
  return out
}
