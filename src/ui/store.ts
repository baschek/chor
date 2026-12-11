import { useSyncExternalStore } from 'react'
import type { App } from '../app'

export type Screen = 'songs' | 'practice' | 'progress' | 'settings' | 'review'
export interface UIState {
  screen: Screen
  practiceSongId: string | null
  reviewSongId: string | null
  /** in der Liederliste gewähltes Lied (Klick auf eine Zeile); nur die Anzeige des Prüfberichts, kein Übungsstand */
  songsSelId: string | null
  loggedOut: boolean
  toast: string | null
}
let state: UIState = { screen: 'songs', practiceSongId: null, reviewSongId: null, songsSelId: null, loggedOut: false, toast: null }
const listeners = new Set<() => void>()
export const getUI = () => state
export function setUI(p: Partial<UIState>) { state = { ...state, ...p }; listeners.forEach((l) => l()) }
export function useUI(): UIState { return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, getUI) }

let appRef: App | null = null
export function setApp(a: App) { appRef = a }
export function getApp(): App {
  if (!appRef) throw new Error('App nicht gestartet')
  return appRef
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
export function toast(msg: string) {
  setUI({ toast: msg })
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => setUI({ toast: null }), 4000)
}
