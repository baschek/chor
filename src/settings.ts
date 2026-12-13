// Lokale Einstellungen (localStorage). Keine Token hier – die liegen nur in sessionStorage bzw. als nicht exportierbarer Schlüssel in IndexedDB.
import { useSyncExternalStore } from 'react'
import type { FeedbackMode } from './data/types'

export interface Settings {
  theme: 'auto' | 'light' | 'dark'
  /** Latenz-Korrektur des Mikrofons in Millisekunden (zusätzlich zur automatisch gemeldeten) */
  offsetMs: number
  useMic: boolean
  showOthers: boolean
  feedback: FeedbackMode
  headphonesAck: boolean
  clickVolume: number
  /** Lesansicht: automatisch (Zeile ab Tempo 120), Zeile oder Laufband */
  view: 'auto' | 'line' | 'scroll'
  /** Klavierbegleitung aus den Akkorden, wenn es keine Aufnahme gibt */
  pianoOn: boolean
  pianoVol: number
  /** Echo-Unterdrückung: die Wiedergabe wird nicht als Gesang gewertet (für Lautsprecher) */
  echoSuppress: boolean
  /** Liedtext auch unter den anderen Stimmen zeigen (zum Mitlesen) */
  lyricsAll: boolean
}
const KEY = 'chor.settings'
const DEFAULTS: Settings = { theme: 'light', offsetMs: 0, useMic: true, showOthers: true, feedback: 'live', headphonesAck: false, clickVolume: 0.5, view: 'auto', pianoOn: true, pianoVol: 0.6, echoSuppress: false, lyricsAll: false }

function load(): Settings {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>) } } catch { return { ...DEFAULTS } }
}
let state = load()
const listeners = new Set<() => void>()
export const getSettings = () => state
export function setSettings(p: Partial<Settings>) {
  state = { ...state, ...p }
  try { localStorage.setItem(KEY, JSON.stringify(state)) } catch { /* ignorieren */ }
  listeners.forEach((l) => l())
}
export function useSettings(): Settings {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, getSettings)
}

/** Gemerkte Melodiestimme je Lied (lokal). */
export const melodyKey = (songId: string) => `chor.melody.${songId}`
export function rememberedMelody(songId: string): string | null { try { return localStorage.getItem(melodyKey(songId)) } catch { return null } }
export function rememberMelody(songId: string, voice: string) { try { localStorage.setItem(melodyKey(songId), voice) } catch { /* ignorieren */ } }
