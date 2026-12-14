// Liedtext unter der Stimme (Vertrag v2): Token → Silbe, Strophe des Durchgangs, Platzierung. Rein und getestet.

export interface Syllable {
  /** anzuzeigender Text ohne Trennstrich */
  text: string
  /** Trennstrich zur nächsten Silbe */
  hyphen: boolean
  /** Melisma: die Note setzt die vorige Silbe fort (Linie statt Text) */
  melisma: boolean
}

/** Token der Strophe (`Sil`, `Sil-`, `_`, `*`) → Silbe; null = kein Text (`*`, leer). */
export function parseSyllable(token: string | undefined | null): Syllable | null {
  if (!token || token === '*') return null
  if (token === '_') return { text: '', hyphen: false, melisma: true }
  const hyphen = token.length > 1 && token.endsWith('-')
  return { text: hyphen ? token.slice(0, -1) : token, hyphen, melisma: false }
}

/**
 * Silbe für den `time`-ten Durchgang (1-basiert) durch denselben Takt: Strophe `time`; hat die Note weniger Strophen,
 * gilt die letzte vorhandene (so bleibt ein einstrophiger Text bei Wiederholungen stehen).
 */
export function syllableForPass(lyrics: string[], time: number): Syllable | null {
  if (!lyrics.length) return null
  const verse = Math.max(1, Math.min(Math.round(time) || 1, lyrics.length))
  return parseSyllable(lyrics[verse - 1])
}

/** Silbe auf der Zeitachse: Mitte und linker Rand ihrer Note (Pixel), Breite der Note, Kette (Zeile), in der sie sich verschieben darf. */
export interface SylItem { anchor: number; left: number; span: number; syl: Syllable; chain: number }
export interface SylPlaced {
  /** linker Rand des Textes (bei Melisma: Notenbeginn) */
  x: number
  left: number
  span: number
  syl: Syllable
  /** Schriftgröße (Pixel), bei Platzmangel verkleinert */
  px: number
  /** Textbreite bei dieser Schrift */
  w: number
  /** Verschiebung der Textmitte gegenüber der Notenmitte */
  shift: number
  /** Kette (Zeile), zu der die Silbe gehört */
  chain: number
}
export interface SylOpts {
  /** Schriftstufen (Faktor auf die Grundgröße), von groß nach klein */
  levels?: number[]
  /** Mindestabstand zwischen Silben in em (vor einem Trennstrich mehr, damit er Platz hat) */
  gapEm?: number
  hyphenGapEm?: number
  /** größte Verschiebung weg von der Note in em */
  maxShiftEm?: number
}
export const SYL_LEVELS = [1, 0.9, 0.8, 0.7]

/**
 * Setzt Silben wie im gedruckten Notensatz, ohne Noten zu verschieben: jede Silbe mittig unter ihre Note; wo sie sich im Weg stehen, rücken
 * sie (Reihenfolge bleibt, Mindestabstand) höchstens `maxShiftEm` von ihrer Note weg (Vorwärts-/Rückwärtsausgleich über die ganze Kette).
 * Reicht das nicht, wird die Schrift dieses Abschnitts stufenweise kleiner (bis 70 %). Notfalls überlappen Silben minimal.
 * `ok` = alles ohne Überlappung untergebracht. Ketten (`chain`) sind unabhängig, z. B. eine je Notenzeile.
 */
export function placeSyllables(items: SylItem[], basePx: number, measure: (text: string, px: number) => number, o: SylOpts = {}): { placed: SylPlaced[]; ok: boolean } {
  const levels = o.levels ?? SYL_LEVELS
  const gapEm = o.gapEm ?? 0.3
  const hyphenGapEm = o.hyphenGapEm ?? 0.55
  const maxShiftEm = o.maxShiftEm ?? 1.5
  const placed: SylPlaced[] = items.map((it) => ({ x: it.left, left: it.left, span: it.span, syl: it.syl, px: basePx * levels[0], w: 0, shift: 0, chain: it.chain }))
  let ok = true
  // Ketten bilden (Indizes der Silben mit Text)
  const chains = new Map<number, number[]>()
  items.forEach((it, i) => { if (it.syl.melisma || !it.syl.text) return; const c = chains.get(it.chain); if (c) c.push(i); else chains.set(it.chain, [i]) })
  const widthCache = new Map<string, number>()
  const wOf = (t: string, px: number) => { const k = `${px}|${t}`; let w = widthCache.get(k); if (w === undefined) { w = measure(t, px); widthCache.set(k, w) } return w }
  for (const idx of chains.values()) {
    const lv = idx.map(() => 0)
    const n = idx.length
    for (let round = 0; round <= levels.length; round++) {
      const px = lv.map((l) => basePx * levels[l])
      const w = idx.map((i, j) => wOf(items[i].syl.text, px[j]))
      const d = idx.map((i, j) => items[i].anchor - w[j] / 2)
      const gap = idx.map((i, j) => px[j] * (items[i].syl.hyphen ? hyphenGapEm : gapEm))
      // Blöcke zusammenstoßender Silben, jeder an die Stelle mit der kleinsten Gesamtverschiebung gesetzt
      type B = { from: number; off: number[]; sumD: number; width: number; start: number }
      const blocks: B[] = []
      for (let j = 0; j < n; j++) {
        let cur: B = { from: j, off: [0], sumD: d[j], width: w[j], start: d[j] }
        for (;;) {
          const prev = blocks[blocks.length - 1]
          if (!prev || prev.start + prev.width + gap[cur.from - 1] <= cur.start + 1e-6) break
          blocks.pop()
          const add = prev.width + gap[cur.from - 1]
          const off = [...prev.off, ...cur.off.map((o) => o + add)]
          const sumD = prev.sumD + cur.sumD - cur.off.length * add
          cur = { from: prev.from, off, sumD, width: add + cur.width, start: sumD / off.length }
        }
        blocks.push(cur)
      }
      let bad = false
      let final = false
      for (const b of blocks) {
        let blockBad = false
        b.off.forEach((o, m) => { const j = b.from + m; if (Math.abs(b.start + o - d[j]) > maxShiftEm * px[j] + 1e-6) blockBad = true })
        if (blockBad && b.off.some((_, m) => lv[b.from + m] < levels.length - 1)) {
          bad = true
          b.off.forEach((_, m) => { lv[b.from + m] = Math.min(levels.length - 1, lv[b.from + m] + 1) })
        } else if (blockBad) final = true
      }
      if (!bad || round === levels.length) {
        for (const b of blocks) {
          b.off.forEach((o, m) => {
            const j = b.from + m
            const lim = maxShiftEm * px[j]
            const x = Math.max(d[j] - lim, Math.min(d[j] + lim, b.start + o))
            const p = placed[idx[j]]
            p.x = x; p.px = px[j]; p.w = w[j]; p.shift = x - d[j]
          })
        }
        if (final) ok = false
        break
      }
    }
  }
  return { placed, ok }
}
