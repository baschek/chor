// Notenabstand: Zeit bleibt die Grundlage (x wächst mit dem Schlag), aber jede Note und jede Silbe bekommt mindestens so viel
// Platz, wie sie braucht. Schnelle Notenfolgen mit Text werden dadurch breiter gesetzt statt übereinandergeschoben. Rein und getestet.

const EPS = 1e-6

/**
 * Mindestplatz (Pixel) von einer Stelle im Takt (`rel` = Schlag ab Taktanfang) bis zur Stelle `to` (Schlag ab Taktanfang,
 * normalerweise die nächste Note derselben Stimme; `to` = Taktlänge heißt: bis zum nächsten Taktstrich).
 */
export interface Need {
  rel: number
  to: number
  px: number
}

/** Takt mit Stützstellen: Schlag (ab Taktanfang) → Pixel (ab Taktanfang), dazwischen linear. */
export interface BarSpace {
  rel: number[]
  px: number[]
  width: number
}

/** Linearer Takt ohne besondere Ansprüche. */
export function linearBar(bpb: number, ppb: number): BarSpace {
  return { rel: [0, bpb], px: [0, bpb * ppb], width: bpb * ppb }
}

/**
 * Setzt einen Takt: jede Strecke ist mindestens so breit wie ihre Dauer · ppb, und jede Bedingung „von rel bis to mindestens px“
 * ist erfüllt (von links nach rechts, also so schmal wie möglich). `tail` = Platz, der vor dem nächsten Taktstrich frei bleibt.
 */
export function spaceBar(bpb: number, ppb: number, needs: Need[], tail = 0): BarSpace {
  const key = (r: number) => Math.round(r * 1e6) / 1e6
  const ok = needs.filter((n) => n.rel > -EPS && n.rel < bpb - EPS && n.to > n.rel + EPS)
  const rel = [...new Set([0, bpb, ...ok.flatMap((n) => [key(n.rel), key(Math.min(bpb, n.to))])])].sort((a, b) => a - b)
  const idx = new Map(rel.map((r, i) => [r, i]))
  const into: { from: number; px: number }[][] = rel.map(() => [])
  for (const n of ok) {
    const to = key(Math.min(bpb, n.to))
    into[idx.get(to) as number].push({ from: idx.get(key(n.rel)) as number, px: n.px + (to >= bpb - EPS ? tail : 0) })
  }
  const px = [0]
  for (let i = 1; i < rel.length; i++) {
    let x = px[i - 1] + (rel[i] - rel[i - 1]) * ppb
    for (const c of into[i]) x = Math.max(x, px[c.from] + c.px)
    px.push(x)
  }
  return { rel, px, width: px[px.length - 1] }
}

/** Pixel innerhalb eines Takts zu einem Schlag ab Taktanfang. */
export function barPos(b: BarSpace, r: number): number {
  if (r <= 0) return (r * b.px[1]) / Math.max(EPS, b.rel[1])
  const n = b.rel.length
  if (r >= b.rel[n - 1]) return b.width + (r - b.rel[n - 1]) * ((b.px[n - 1] - b.px[n - 2]) / Math.max(EPS, b.rel[n - 1] - b.rel[n - 2]))
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b.rel[m] <= r) lo = m; else hi = m }
  const f = (r - b.rel[lo]) / (b.rel[hi] - b.rel[lo])
  return b.px[lo] + f * (b.px[hi] - b.px[lo])
}

/** Umkehrung von barPos. */
export function barRel(b: BarSpace, x: number): number {
  const n = b.rel.length
  if (x <= 0) return (x * b.rel[1]) / Math.max(EPS, b.px[1])
  if (x >= b.width) return b.rel[n - 1] + (x - b.width) * ((b.rel[n - 1] - b.rel[n - 2]) / Math.max(EPS, b.px[n - 1] - b.px[n - 2]))
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b.px[m] <= x) lo = m; else hi = m }
  const f = (x - b.px[lo]) / Math.max(EPS, b.px[hi] - b.px[lo])
  return b.rel[lo] + f * (b.rel[hi] - b.rel[lo])
}

/**
 * Abstand über die Spielfolge: Folgetakt k (gedruckter Takt seq[k]) beginnt bei offset[k] Pixeln.
 * Vor dem ersten und nach dem letzten Takt läuft die Zeit linear weiter (Einzählen, Schlussstrich).
 */
export class Spacer {
  readonly offsets: number[]
  constructor(readonly seq: number[], readonly bpb: number, readonly ppb: number, private bars: Map<number, BarSpace>) {
    const off = [0]
    for (let k = 0; k < seq.length; k++) off.push(off[k] + this.bar(seq[k]).width)
    this.offsets = off
  }
  bar(printed: number): BarSpace { return this.bars.get(printed) ?? linearBar(this.bpb, this.ppb) }
  /** Pixel (ab Beginn der Folge) zu einem Folge-Schlag. */
  pos(v: number): number {
    const n = this.seq.length
    if (v < 0 || n === 0) return v * this.ppb
    const k = Math.floor(v / this.bpb + EPS)
    if (k >= n) return this.offsets[n] + (v - n * this.bpb) * this.ppb
    return this.offsets[k] + barPos(this.bar(this.seq[k]), v - k * this.bpb)
  }
  /** Folge-Schlag zu einem Pixel (Umkehrung von pos). */
  beatAt(x: number): number {
    const n = this.seq.length
    if (x < 0 || n === 0) return x / this.ppb
    if (x >= this.offsets[n]) return n * this.bpb + (x - this.offsets[n]) / this.ppb
    let lo = 0
    let hi = n
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.offsets[m] <= x) lo = m; else hi = m }
    return lo * this.bpb + barRel(this.bar(this.seq[lo]), x - this.offsets[lo])
  }
  /** Breite der Folgetakte [kFrom, kTo) in Pixeln. */
  width(kFrom: number, kTo: number): number {
    const n = this.seq.length
    const a = Math.max(0, Math.min(n, kFrom))
    const b = Math.max(a, Math.min(n, kTo))
    return this.offsets[b] - this.offsets[a] + (kTo - b) * this.bpb * this.ppb
  }
}

export interface Line { kFrom: number; kTo: number; scale: number }

/**
 * Zeilenumbruch für die Zeilenansicht: so viele Folgetakte ab k0, wie in `avail` Pixel passen (mindestens einer, höchstens `maxBars`),
 * dann auf die volle Breite gestreckt (`scale` ≥ 1; nur ein einzelner zu breiter Takt wird gestaucht).
 */
export function breakLines(sp: Spacer, k0: number, k1: number, avail: number, maxBars = 6): Line[] {
  const lines: Line[] = []
  let k = k0
  while (k <= k1) {
    let end = k + 1
    while (end <= k1 && end - k < maxBars && sp.width(k, end + 1) <= avail + 0.5) end++
    const w = sp.width(k, end)
    lines.push({ kFrom: k, kTo: end, scale: w > 0 ? avail / w : 1 })
    k = end
  }
  // letzte Zeile nicht über Gebühr strecken: höchstens so stark wie die Zeile davor, sonst natürliche Breite
  const last = lines[lines.length - 1]
  if (last && lines.length > 1 && last.scale > lines[lines.length - 2].scale) last.scale = Math.max(1, Math.min(last.scale, lines[lines.length - 2].scale))
  return lines
}
