// Fortschritt aus den lokalen Sitzungen (rein): Übezeit pro Woche, Tempo, Trefferquote je Abschnitt.
import type { SessionData, SongData } from '../data/types'
import { sectionRanges } from '../music/timeline'

/** Montag (lokale Zeit) der Woche, als YYYY-MM-DD. */
export function weekStart(d: Date): string {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7))
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}

export interface WeekSum { week: string; seconds: number; sessions: number }
/** Die letzten `weeks` Wochen bis einschließlich der von `now`, älteste zuerst; Wochen ohne Üben mit 0. */
export function practicePerWeek(sessions: Pick<SessionData, 'started_at' | 'duration_s'>[], now: Date, weeks = 8): WeekSum[] {
  const out: WeekSum[] = []
  const cur = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  cur.setDate(cur.getDate() - ((cur.getDay() + 6) % 7))
  for (let i = weeks - 1; i >= 0; i--) {
    const d = new Date(cur)
    d.setDate(d.getDate() - 7 * i)
    out.push({ week: weekStart(d), seconds: 0, sessions: 0 })
  }
  const byWeek = new Map(out.map((w) => [w.week, w]))
  for (const s of sessions) {
    const w = byWeek.get(weekStart(new Date(s.started_at)))
    if (w) { w.seconds += s.duration_s; w.sessions++ }
  }
  return out
}

export interface SectionStat { mark: string; fromBar: number; toBar: number; ratio: number | null; latest: number | null; sessions: number }
/** Trefferquote je Abschnitt: Mittel der `hit_ratio` aller gespielten Takte über alle Sitzungen; `latest` = nur die neueste Sitzung, die den Abschnitt berührt. */
export function hitRatioBySection(song: Pick<SongData, 'sections' | 'bars'>, sessions: Pick<SessionData, 'started_at' | 'per_bar'>[]): SectionStat[] {
  const sorted = [...sessions].sort((a, b) => a.started_at.localeCompare(b.started_at))
  return sectionRanges(song).map((sec) => {
    const all: number[] = []
    let latest: number | null = null
    let n = 0
    for (const s of sorted) {
      const bars = (s.per_bar ?? []).filter((b) => b.bar >= sec.fromBar && b.bar <= sec.toBar)
      if (!bars.length) continue
      n++
      all.push(...bars.map((b) => b.hit_ratio))
      latest = bars.reduce((a, b) => a + b.hit_ratio, 0) / bars.length
    }
    return { mark: sec.mark, fromBar: sec.fromBar, toBar: sec.toBar, ratio: all.length ? all.reduce((a, b) => a + b, 0) / all.length : null, latest, sessions: n }
  })
}

export function bestTempo(sessions: Pick<SessionData, 'tempo_bpm'>[]): number | null {
  return sessions.length ? Math.max(...sessions.map((s) => s.tempo_bpm)) : null
}
