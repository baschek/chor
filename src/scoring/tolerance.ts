// Toleranz für „richtig“ wird mit der Trefferquote enger (rein, aus der Sitzungshistorie abgeleitet).
import type { SessionData } from '../data/types'

/** Stufen in Cent, weit nach eng. */
export const TOLERANCE_STEPS = [50, 35, 25] as const
export type Tolerance = (typeof TOLERANCE_STEPS)[number]
export const DEFAULT_TOLERANCE: Tolerance = 50
/** Mindestanzahl bewerteter Noten, damit eine Sitzung zählt */
export const MIN_NOTES = 20
/** Sitzungen in Folge, die nötig sind */
export const STREAK_NEEDED = 3
/** Nötige Trefferquote, um von der Stufe (Schlüssel) aufzusteigen */
export const RATIO_TO_ADVANCE: Record<number, number> = { 50: 0.7, 35: 0.85 }

/** Lokale Einstellung je Lied: automatisch (`mode` fehlt oder 'auto') oder fest; `resetAt` = nur Sitzungen danach zählen. */
export interface ToleranceSetting {
  mode?: 'auto' | Tolerance
  resetAt?: string
}

type Sess = Pick<SessionData, 'song_id' | 'started_at' | 'notes_scored' | 'hit' | 'tolerance_cents'>

export interface ToleranceInfo {
  /** Toleranz in Cent, mit der gewertet wird */
  cents: number
  auto: boolean
  /** nächste Stufe (nur automatisch, sonst null) */
  next: number | null
  /** nötige Trefferquote (0..1) für den Aufstieg */
  need: number | null
  /** bisher erfüllte Sitzungen in Folge auf der aktuellen Stufe */
  streak: number
  required: number
  /** Kurztext für die Anzeige */
  text: string
}

const isStep = (n: unknown): n is Tolerance => (TOLERANCE_STEPS as readonly unknown[]).includes(n)
export const sessionTolerance = (s: Pick<SessionData, 'tolerance_cents'>): number => (typeof s.tolerance_cents === 'number' ? s.tolerance_cents : DEFAULT_TOLERANCE)

/** Zustand der automatischen Stufe: durchläuft die Sitzungen des Liedes (nach Zeit) und steigt auf, sobald es reicht. */
export function autoState(sessions: Sess[], songId: string, resetAt?: string): { level: Tolerance; streak: number } {
  const list = sessions
    .filter((s) => s.song_id === songId && (!resetAt || s.started_at > resetAt))
    .sort((a, b) => a.started_at.localeCompare(b.started_at))
  let idx = 0
  let streak = 0
  for (const s of list) {
    const level = TOLERANCE_STEPS[idx]
    const need = RATIO_TO_ADVANCE[level]
    if (need === undefined) break // höchste Stufe
    const n = s.notes_scored ?? 0
    if (sessionTolerance(s) !== level || n < MIN_NOTES) continue // zählt nicht, unterbricht aber auch nicht
    if ((s.hit ?? 0) / n >= need) {
      streak++
      if (streak >= STREAK_NEEDED) { idx++; streak = 0 }
    } else streak = 0
  }
  return { level: TOLERANCE_STEPS[idx], streak }
}

/** Toleranz in Cent für das nächste Üben: fest eingestellt (`override.mode`) oder automatisch aus der Historie. */
export function toleranceFor(sessions: Sess[], songId: string, override: ToleranceSetting = {}): number {
  if (isStep(override.mode)) return override.mode
  return autoState(sessions, songId, override.resetAt).level
}

/** Aktuelle Stufe samt Fortschritt zur nächsten („2 von 3 Sitzungen ≥ 70 %“). */
export function toleranceInfo(sessions: Sess[], songId: string, override: ToleranceSetting = {}): ToleranceInfo {
  const required = STREAK_NEEDED
  if (isStep(override.mode)) {
    return { cents: override.mode, auto: false, next: null, need: null, streak: 0, required, text: `fest ±${override.mode} Cent` }
  }
  const { level, streak } = autoState(sessions, songId, override.resetAt)
  const need = RATIO_TO_ADVANCE[level]
  const i = TOLERANCE_STEPS.indexOf(level)
  if (need === undefined) return { cents: level, auto: true, next: null, need: null, streak: 0, required, text: `±${level} Cent (engste Stufe)` }
  const pct = Math.round(need * 100)
  return { cents: level, auto: true, next: TOLERANCE_STEPS[i + 1], need, streak, required, text: `±${level} Cent · ${streak} von ${required} Sitzungen ≥ ${pct} %` }
}
