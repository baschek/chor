import { useSyncExternalStore } from 'react'
import type { SyncState } from '../data/sync'
import { getApp } from './store'

/** Re-render bei jeder Änderung der lokalen Kopie. */
export function useRepo() {
  const { repo } = getApp()
  useSyncExternalStore(repo.subscribe, repo.getVersion)
  return repo
}
export function useSyncState(): SyncState {
  const { engine } = getApp()
  return useSyncExternalStore(engine.subscribe, engine.getState)
}
