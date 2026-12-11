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

export interface LyricPlacement {
  x: number
  /** Breite der Note (Pixel) bis zur nächsten Note derselben Stimme oder ihrem Ende */
  span: number
  syl: Syllable
  /** Schriftgröße (Pixel), bei Platzmangel verkleinert */
  px: number
}

/**
 * Setzt Silben auf ihre Notenpositionen. Reicht der Platz bis zur nächsten Silbe nicht, wird die Schrift bis auf 70 % verkleinert.
 * `measure(text, px)` liefert die Textbreite (im Canvas `measureText`, im Test eine Näherung).
 */
export function placeLyrics(items: { x: number; span: number; syl: Syllable }[], basePx: number, measure: (text: string, px: number) => number): LyricPlacement[] {
  return items.map((it, i) => {
    const next = items[i + 1]
    const room = next ? Math.max(4, next.x - it.x - (it.syl.hyphen ? 8 : 3)) : Infinity
    let px = basePx
    if (!it.syl.melisma && it.syl.text) {
      const w = measure(it.syl.text, basePx)
      if (w > room) px = Math.max(basePx * 0.7, basePx * (room / w))
    }
    return { x: it.x, span: it.span, syl: it.syl, px }
  })
}
