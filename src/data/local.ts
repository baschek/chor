// Nur lokale Daten dieses Browsers (IndexedDB „chor-local“), getrennt von der synchronisierten Kopie:
//  - prefs: kleine Einstellungen je Lied (Fassung/Ablauf, Aufnahme-Einstellungen), beim Start in den Speicher geladen
//  - recordings: eigene Audiodatei je Lied (Blob). Wird nie synchronisiert, nie hochgeladen und ist nicht Teil des Repos.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

export interface StoredRecording { songId: string; name: string; type: string; size: number; savedAt: string; blob: Blob }
interface LocalDB extends DBSchema {
  prefs: { key: string; value: unknown }
  recordings: { key: string; value: StoredRecording }
  /** Aufnahmen vom Pi, Schlüssel = sha256 der Datei */
  audio: { key: string; value: StoredAudio }
}
export interface StoredAudio { sha256: string; type: string; size: number; savedAt: string; blob: Blob }

let dbp: Promise<IDBPDatabase<LocalDB>> | null = null
function db(): Promise<IDBPDatabase<LocalDB>> {
  if (!dbp) {
    dbp = openDB<LocalDB>('chor-local', 2, {
      upgrade(d, oldVersion) {
        if (oldVersion < 1) { d.createObjectStore('prefs'); d.createObjectStore('recordings', { keyPath: 'songId' }) }
        if (oldVersion < 2) d.createObjectStore('audio', { keyPath: 'sha256' })
      },
    })
  }
  return dbp
}

const cache = new Map<string, unknown>()
const listeners = new Set<() => void>()
let version = 0
export const subscribeLocal = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const localVersion = () => version
const bump = () => { version++; listeners.forEach((l) => l()) }

/** Beim Start: alle Einstellungen in den Speicher holen (schlägt IndexedDB fehl, bleibt es bei Standardwerten). */
export async function loadLocalPrefs(): Promise<void> {
  try {
    const d = await db()
    const keys = await d.getAllKeys('prefs')
    const vals = await d.getAll('prefs')
    keys.forEach((k, i) => cache.set(String(k), vals[i]))
    bump()
  } catch { /* ohne IndexedDB: nur Standardwerte */ }
}
export function getPref<T>(key: string, fallback: T): T {
  return cache.has(key) ? { ...(fallback as object), ...(cache.get(key) as object) } as T : fallback
}
export function setPref(key: string, value: unknown) {
  cache.set(key, value)
  bump()
  void db().then((d) => d.put('prefs', value, key)).catch(() => undefined)
}
export function clearPref(key: string) {
  cache.delete(key)
  bump()
  void db().then((d) => d.delete('prefs', key)).catch(() => undefined)
}

export async function saveRecording(songId: string, file: Blob, name: string): Promise<StoredRecording> {
  const rec: StoredRecording = { songId, name, type: file.type || 'audio/mpeg', size: file.size, savedAt: new Date().toISOString(), blob: file }
  const d = await db()
  await d.put('recordings', rec)
  setPref(`recmeta:${songId}`, { name: rec.name, type: rec.type, size: rec.size, savedAt: rec.savedAt })
  return rec
}
export async function loadRecording(songId: string): Promise<StoredRecording | undefined> {
  try { return await (await db()).get('recordings', songId) } catch { return undefined }
}
export async function deleteRecording(songId: string): Promise<void> {
  try { await (await db()).delete('recordings', songId) } catch { /* egal */ }
  clearPref(`recmeta:${songId}`)
}
export interface RecordingMeta { name: string; type: string; size: number; savedAt: string }
export const recordingMeta = (songId: string): RecordingMeta | null => (cache.get(`recmeta:${songId}`) as RecordingMeta | undefined) ?? null

// --- Aufnahmen vom Pi (Zwischenspeicher, Schlüssel = sha256) ---
export async function getAudio(sha256: string): Promise<Blob | undefined> {
  try { return (await (await db()).get('audio', sha256))?.blob } catch { return undefined }
}
export async function putAudio(sha256: string, blob: Blob): Promise<boolean> {
  try { await (await db()).put('audio', { sha256, type: blob.type, size: blob.size, savedAt: new Date().toISOString(), blob }); return true } catch { return false }
}
/** Entfernt Aufnahmen, die kein Lied mehr braucht (`keep` = sha256-Werte der aktuellen Lieder). */
export async function pruneAudio(keep: Set<string>): Promise<number> {
  try {
    const d = await db()
    let n = 0
    for (const k of await d.getAllKeys('audio')) if (!keep.has(String(k))) { await d.delete('audio', k); n++ }
    return n
  } catch { return 0 }
}
