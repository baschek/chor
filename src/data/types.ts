// Datenformen nach docs/chor-sync-protocol.md (TESS) – snake_case wie auf dem Draht.
export type Entity = 'song' | 'plan' | 'session'
export type Origin = 'app' | 'web' | 'claude' | 'import'
export type ReviewState = 'entwurf' | 'geprueft'
export type FeedbackMode = 'live' | 'traffic_light' | 'summary_only'
export type Stage = 1 | 2 | 3 | 4 | 5 | 6

export interface VoiceDef {
  id: string
  name: string
  clef?: 'treble' | 'treble_8' | 'bass'
  octave_shift?: number
  melody?: boolean
}
/** Klingende Note (MIDI) in Viertelnoten ab Taktanfang. `midi: null` + `kind: 'clap'` = Klatschen (Klick, nicht bewertet). */
export interface NoteData {
  bar: number
  beat: number
  dur: number
  midi: number | null
  tie?: boolean
  uncertain?: boolean
  kind?: string
  fermata?: boolean
  /** Silbe der 1. Strophe (`Sil`, `Sil-`, `_` = Melisma); fehlt bei Noten ohne Text und bei Haltebogen-Fortsetzungen (Vertrag v2) */
  lyric?: string
  /** alle Strophen, Index = Strophe − 1; `*` = in dieser Strophe kein Text */
  lyrics?: string[]
}
/** Eintrag der Taktzeiten einer Aufnahme: Takt `k` der notierten Spielfolge (gedruckte Nummer `bar`) beginnt bei `t` Sekunden in der Datei. */
export interface TimemapEntry { k: number; bar: number; t: number }
/** Aufnahme eines Liedes auf dem Pi (Vertrag v2); geschrieben nur vom Pi. */
export interface AudioInfo {
  sha256: string
  mime: string
  bytes: number
  duration?: number
  source?: string
  /** Halbtöne, um die die Aufnahme höher klingt als die Noten */
  transpose?: number
  timemap?: TimemapEntry[]
  /** Ende des letzten Takts (Sekunden in der Datei) */
  end?: number
  updated_at?: string
}
export interface SectionMark { mark: string; bar: number }
export interface ChordMark { bar: number; beat: number; symbol: string }
export interface StructureMark { bar: number; kind: string; value?: string }
export interface CheckReport { errors?: unknown[]; warnings?: unknown[]; uncertain?: unknown[] }

export interface SongData {
  title: string
  composer?: string
  arranger?: string
  time_signature?: string
  tempo_bpm: number
  voices: VoiceDef[]
  my_voice?: string
  bars: number
  sections?: SectionMark[]
  chords?: ChordMark[]
  structure?: StructureMark[]
  notes: Record<string, NoteData[]>
  source_text?: string
  review_state?: ReviewState
  check?: CheckReport
  notes_text?: string
  audio?: AudioInfo
  [extra: string]: unknown
}
export interface FocusRange { from_bar: number; to_bar: number; label?: string }
export interface PlanData {
  song_id: string
  voice?: string
  focus?: FocusRange[]
  target_bpm?: number
  stage?: number
  note?: string
  active?: boolean
  valid_until?: string
  [extra: string]: unknown
}
export interface DriftEntry { bar: number; beat: number; to_voice: string; seconds: number }
export interface PerBarEntry { bar: number; hit_ratio: number; drifts: number }
/** Gesungener Tonverlauf: ein MIDI-Wert (Vierteltöne) alle `dt` Sekunden ab `t0`, `null` = stimmlos. */
export interface TraceData { dt: number; t0: number; midi: (number | null)[] }
export interface SessionData {
  song_id: string
  voice: string
  started_at: string
  duration_s: number
  from_bar?: number
  to_bar?: number
  tempo_bpm: number
  stage?: number
  feedback?: FeedbackMode
  runs?: number
  notes_scored?: number
  hit?: number
  /** knapp daneben (Toleranz bis unter 100 Cent); zählt nicht als Treffer */
  near?: number
  octave?: number
  wrong?: number
  missed?: number
  drift?: DriftEntry[]
  per_bar?: PerBarEntry[]
  device?: string
  /** Toleranz in Cent, mit der gewertet wurde; fehlt bei alten Sitzungen (= 50) */
  tolerance_cents?: number
  trace?: TraceData
  /** Startzeit (Sekunden ab Start) und gedruckter Takt je gespieltem Takt */
  seq_times?: number[]
  seq_bars?: number[]
  [extra: string]: unknown
}

export interface DataByEntity { song: SongData; plan: PlanData; session: SessionData }
export type AnyData = DataByEntity[Entity]

export interface Doc<E extends Entity = Entity> {
  id: string
  entity: E
  rev: number
  updated_at: string
  deleted: boolean
  origin: Origin
  data: DataByEntity[E]
}
export type SongDoc = Doc<'song'>
export type PlanDoc = Doc<'plan'>
export type SessionDoc = Doc<'session'>

export interface Op {
  op_id: string
  entity: Entity
  id: string
  op: 'upsert' | 'delete'
  base_rev: number | null
  client_updated_at: string
  data?: AnyData
}
export type OpStatus = 'applied' | 'conflict' | 'rejected'
export interface OpResult {
  op_id: string | null
  status: OpStatus
  document: Doc | null
  reason?: string
}
export interface PushResponse { results: OpResult[]; rev: number }
export interface ChangesResponse { changes: Doc[]; next_since: number; has_more: boolean }
export interface SnapshotResponse { rev: number; documents: Doc[] }
export interface StatusResponse { rev: number; server_time: string; documents: Record<string, number> }

/** Fehler des Backends; `status` 0 = Netz weg. */
export class BackendError extends Error {
  constructor(public status: number, public code: string) {
    super(`${status} ${code}`)
  }
  get offline() { return this.status === 0 }
  get authLost() { return this.status === 404 || this.status === 401 }
  get resync() { return this.status === 410 }
}

export interface Backend {
  readonly kind: 'mock' | 'http'
  status(): Promise<StatusResponse>
  snapshot(): Promise<SnapshotResponse>
  changes(since: number, limit?: number): Promise<ChangesResponse>
  push(ops: Op[]): Promise<PushResponse>
  /** MusicXML eines Liedes (nur der echte Server; der Demo-Server liefert null). */
  musicxml(songId: string): Promise<Blob | null>
  /** Aufnahme eines Liedes (nur der echte Server; Demo: null). Wirft BackendError bei Netz- oder Anmeldefehlern. */
  audio(songId: string): Promise<Blob | null>
}
