import { describe, expect, it } from 'vitest'
import { bestTempo, hitRatioBySection, practicePerWeek, weekStart } from '../src/scoring/progress'
import { song } from './helpers'

describe('Fortschritt', () => {
  it('Woche beginnt am Montag', () => {
    expect(weekStart(new Date(2026, 11, 10))).toBe('2026-12-07') // Donnerstag
    expect(weekStart(new Date(2026, 11, 13))).toBe('2026-12-07') // Sonntag
    expect(weekStart(new Date(2026, 11, 14))).toBe('2026-12-14')
  })
  it('Übezeit pro Woche, leere Wochen mit 0', () => {
    const w = practicePerWeek([
      { started_at: new Date(2026, 11, 8, 18).toISOString(), duration_s: 600 },
      { started_at: new Date(2026, 11, 10, 18).toISOString(), duration_s: 300 },
      { started_at: new Date(2026, 10, 30, 18).toISOString(), duration_s: 120 },
    ], new Date(2026, 11, 10), 4)
    expect(w.map((x) => x.week)).toEqual(['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07'])
    expect(w.map((x) => x.seconds)).toEqual([0, 0, 120, 900])
    expect(w[3].sessions).toBe(2)
  })
  it('Trefferquote je Abschnitt', () => {
    const s = hitRatioBySection(song, [
      { started_at: '2026-12-01T10:00:00Z', per_bar: [{ bar: 1, hit_ratio: 0.5, drifts: 0 }, { bar: 2, hit_ratio: 1, drifts: 0 }, { bar: 6, hit_ratio: 0, drifts: 2 }] },
      { started_at: '2026-12-02T10:00:00Z', per_bar: [{ bar: 1, hit_ratio: 1, drifts: 0 }, { bar: 6, hit_ratio: 0.5, drifts: 0 }] },
    ])
    expect(s.map((x) => x.mark)).toEqual(['A', 'B', 'C', 'D'])
    expect(s[0].ratio).toBeCloseTo((0.5 + 1 + 1) / 3)
    expect(s[0].latest).toBe(1)
    expect(s[1].ratio).toBeCloseTo(0.25)
    expect(s[2].ratio).toBeNull()
  })
  it('bestes Tempo', () => {
    expect(bestTempo([{ tempo_bpm: 60 }, { tempo_bpm: 85 }])).toBe(85)
    expect(bestTempo([])).toBeNull()
  })
})
