import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEMO_DOCS, DEMO_SONG_ID, demoSong } from '../src/data/demo'
import { MockBackend } from '../src/data/mock'
import { Repo } from '../src/data/repo'
import { SyncEngine } from '../src/data/sync'
import { BackendError, type PlanData, type SessionData, type SongData } from '../src/data/types'

let n = 0
async function setup() {
  const backend = new MockBackend(DEMO_DOCS)
  const repo = await Repo.open('t' + n++)
  const engine = new SyncEngine(repo, backend)
  return { backend, repo, engine }
}
const sessionData = (over: Partial<SessionData> = {}): SessionData => ({
  song_id: DEMO_SONG_ID, voice: 'B', started_at: '2026-12-10T10:00:00.000Z', duration_s: 120, tempo_bpm: 90, ...over,
})

describe('Sync-Motor gegen MockBackend', () => {
  let s: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => { s = await setup() })

  it('erster Lauf holt den Snapshot (Lied und Plan)', async () => {
    await s.engine.sync()
    expect(s.repo.list('song')).toHaveLength(1)
    expect(s.repo.list('plan')).toHaveLength(1)
    expect(s.repo.meta.cursor).toBe(s.backend.rev)
    expect(s.engine.state.health).toBe('ok')
    expect(s.engine.state.lastSyncAt).toBeTruthy()
  })

  it('Sitzung geht in die Outbox und wird gesendet', async () => {
    await s.engine.sync()
    s.repo.put('session', 'sess-1', sessionData())
    expect(s.repo.pendingCount).toBe(1)
    await s.engine.sync()
    expect(s.repo.pendingCount).toBe(0)
    expect(s.backend.docs.get('session:sess-1')!.data).toMatchObject({ duration_s: 120 })
    expect(s.repo.get('session', 'sess-1')!.rev).toBe(s.backend.docs.get('session:sess-1')!.rev)
  })

  it('my_voice ändern: Push, unbekannte Felder (check, source_text) bleiben erhalten', async () => {
    await s.engine.sync()
    s.backend.serverWrite('song', DEMO_SONG_ID, { ...demoSong, check: { errors: [], warnings: ['x'], uncertain: [] }, source_text: 'bar 1 | …', zukunft: 42 } as SongData)
    await s.engine.sync()
    s.repo.patch('song', DEMO_SONG_ID, { my_voice: 'T' })
    await s.engine.sync()
    const server = s.backend.docs.get(`song:${DEMO_SONG_ID}`)!.data as SongData
    expect(server.my_voice).toBe('T')
    expect(server.check?.warnings).toEqual(['x'])
    expect(server.source_text).toBe('bar 1 | …')
    expect(server.zukunft).toBe(42)
  })

  it('mehrere Änderungen am selben Dokument werden zusammengefasst', async () => {
    await s.engine.sync()
    s.repo.patch('song', DEMO_SONG_ID, { my_voice: 'T' })
    s.repo.patch('song', DEMO_SONG_ID, { my_voice: 'A' })
    s.repo.patch('song', DEMO_SONG_ID, { my_voice: 'B' })
    expect(s.repo.pendingCount).toBe(1)
    await s.engine.sync()
    expect((s.backend.docs.get(`song:${DEMO_SONG_ID}`)!.data as SongData).my_voice).toBe('B')
  })

  it('Löschen einer Sitzung ist ein Tombstone', async () => {
    await s.engine.sync()
    s.repo.put('session', 'sess-del', sessionData())
    await s.engine.sync()
    s.repo.remove('session', 'sess-del')
    await s.engine.sync()
    expect(s.backend.docs.get('session:sess-del')!.deleted).toBe(true)
    expect(s.repo.get('session', 'sess-del')).toBeUndefined()
  })

  it('offline: Outbox wächst, danach wird nachgeholt', async () => {
    await s.engine.sync()
    s.backend.offline = true
    s.repo.put('session', 'sess-a', sessionData())
    s.repo.put('session', 'sess-b', sessionData({ duration_s: 300 }))
    await s.engine.sync()
    expect(s.engine.state.health).toBe('offline')
    expect(s.repo.pendingCount).toBe(2)
    expect(s.repo.list('session')).toHaveLength(2) // lokal sofort sichtbar
    s.backend.offline = false
    await s.engine.sync()
    expect(s.engine.state.health).toBe('ok')
    expect(s.repo.pendingCount).toBe(0)
    expect(s.backend.docs.has('session:sess-b')).toBe(true)
  })

  it('Wiederholung nach Netzfehler ist idempotent (gleiche op_id)', async () => {
    await s.engine.sync()
    s.repo.put('session', 'sess-dup', sessionData())
    const opId = s.repo.outbox[0].op_id
    await s.backend.push([{ ...s.repo.outbox[0] }]) // Server wendet an, Antwort geht verloren
    const revAfter = s.backend.rev
    s.backend.offline = true
    await s.engine.sync()
    s.backend.offline = false
    await s.engine.sync()
    expect(s.backend.rev).toBe(revAfter)
    expect(s.repo.pendingCount).toBe(0)
    expect(s.backend.results.has(opId)).toBe(true)
  })

  it('Konflikt: Server neuer, Server gewinnt, Hinweis entsteht', async () => {
    await s.engine.sync()
    const old = s.repo.get('plan', 'demo-plan')!
    s.repo.patch('plan', 'demo-plan', { note: 'meine' }, new Date(Date.now() - 60_000).toISOString())
    s.backend.serverWrite('plan', 'demo-plan', { ...old.data, note: 'von Claude' } as PlanData)
    await s.engine.sync()
    expect((s.repo.get('plan', 'demo-plan')!.data as PlanData).note).toBe('von Claude')
    expect(s.repo.notices[0]).toMatchObject({ kind: 'conflict', winner: 'theirs', id: 'demo-plan' })
    expect(s.repo.pendingCount).toBe(0)
  })

  it('Konflikt: meine Änderung neuer, meine gewinnt', async () => {
    await s.engine.sync()
    const old = s.repo.get('plan', 'demo-plan')!
    s.backend.serverWrite('plan', 'demo-plan', { ...old.data, note: 'alt' } as PlanData, { at: new Date(Date.now() - 120_000).toISOString() })
    s.repo.patch('plan', 'demo-plan', { note: 'meine' })
    await s.engine.sync()
    expect((s.repo.get('plan', 'demo-plan')!.data as PlanData).note).toBe('meine')
    expect(s.repo.notices[0]).toMatchObject({ kind: 'conflict', winner: 'mine' })
  })

  it('abgelehnt (ungültiges Feld): Op fällt weg, Hinweis mit Grund', async () => {
    await s.engine.sync()
    s.repo.put('session', 'sess-bad', { song_id: DEMO_SONG_ID, voice: 'B', duration_s: 'viel' } as unknown as SessionData)
    await s.engine.sync()
    expect(s.repo.pendingCount).toBe(0)
    expect(s.repo.get('session', 'sess-bad')).toBeUndefined()
    expect(s.repo.notices[0]).toMatchObject({ kind: 'rejected', reason: expect.stringContaining('ungültigen') })
  })

  it('Pull übernimmt fremde Änderungen und Löschungen', async () => {
    await s.engine.sync()
    s.backend.serverWrite('plan', 'plan-neu', { song_id: DEMO_SONG_ID, stage: 4, active: true } as PlanData)
    s.backend.serverWrite('plan', 'demo-plan', null)
    await s.engine.sync()
    expect(s.repo.get('plan', 'plan-neu')!.data.stage).toBe(4)
    expect(s.repo.get('plan', 'demo-plan')).toBeUndefined()
  })

  it('resync_required (410): Snapshot ersetzt die Kopie, offene Ops bleiben und werden gesendet', async () => {
    await s.engine.sync()
    s.backend.offline = true
    s.repo.put('session', 'sess-offen', sessionData())
    await s.engine.sync()
    s.backend.offline = false
    s.backend.serverWrite('plan', 'plan-neu', { song_id: DEMO_SONG_ID } as PlanData)
    s.backend.purgeBefore(s.backend.rev)
    s.repo.meta.cursor = 1 // zu alt
    await s.engine.sync()
    expect(s.backend.calls).toContain('snapshot')
    expect(s.repo.meta.cursor).toBe(s.backend.rev)
    expect(s.repo.get('plan', 'plan-neu')).toBeDefined()
    expect(s.repo.pendingCount).toBe(0)
    expect(s.backend.docs.has('session:sess-offen')).toBe(true)
  })

  it('410 auch wenn der Cursor größer als die Server-rev ist', async () => {
    await s.engine.sync()
    s.repo.meta.cursor = s.backend.rev + 50
    await s.engine.sync()
    expect(s.repo.meta.cursor).toBe(s.backend.rev)
  })

  it('Server-Fehler und Login verloren werden unterschieden', async () => {
    await s.engine.sync()
    s.backend.failWith = new BackendError(500, 'server_error')
    await s.engine.sync()
    expect(s.engine.state.health).toBe('error')
    s.backend.failWith = new BackendError(404, 'not_found')
    await s.engine.sync()
    expect(s.engine.state.health).toBe('auth')
    s.backend.failWith = null
    await s.engine.sync()
    expect(s.engine.state.health).toBe('ok')
  })

  it('Änderungen überleben einen Neustart (IndexedDB)', async () => {
    await s.engine.sync()
    s.backend.offline = true
    s.repo.put('session', 'sess-neu', sessionData())
    await s.repo.idle()
    const again = await Repo.open('t' + (n - 1))
    expect(again.get('session', 'sess-neu')).toBeDefined()
    expect(again.pendingCount).toBe(1)
  })
})
