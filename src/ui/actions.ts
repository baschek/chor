// Aktionen der Oberfläche: Üben öffnen, Sitzung speichern, Sync auslösen, Download.
import { uuid } from '../data/id'
import type { PlanData, SessionData, SongData, Stage } from '../data/types'
import { melodyVoiceId } from '../music/stages'
import { practice } from '../session/practice'
import { rememberedMelody } from '../settings'
import { getApp, setUI, toast } from './store'

export function openPractice(songId: string, opts: { fromBar?: number; toBar?: number; stage?: number; bpm?: number; voice?: string } = {}) {
  const { repo } = getApp()
  const doc = repo.get('song', songId)
  if (!doc) { toast('Lied nicht gefunden.'); return }
  const song = doc.data as SongData
  const voice = opts.voice && song.voices.some((v) => v.id === opts.voice) ? opts.voice : (song.my_voice && song.voices.some((v) => v.id === song.my_voice) ? song.my_voice : (song.voices.find((v) => v.id === 'B') ?? song.voices[song.voices.length - 1]).id)
  const melody = melodyVoiceId(song, rememberedMelody(songId))
  const same = practice.snap.songId === songId && practice.song === song
  if (!same) practice.loadSong(songId, song, voice, melody)
  else { practice.setMelody(melody); if (practice.snap.voice !== voice) practice.setVoice(voice) }
  if (opts.fromBar !== undefined) practice.setRange(opts.fromBar, opts.toBar ?? opts.fromBar)
  if (opts.bpm) practice.setBpm(opts.bpm)
  if (opts.stage && opts.stage >= 1 && opts.stage <= 6) practice.applyStage(opts.stage as Stage)
  setUI({ screen: 'practice', practiceSongId: songId })
}

export function planBpm(plan: PlanData, song: SongData): number | undefined {
  return plan.target_bpm ? Math.max(20, Math.min(300, Math.round(plan.target_bpm))) : Math.round(song.tempo_bpm)
}

/** Sitzung als `session`-Dokument in die Outbox legen und Sync anstoßen. */
export function saveSession(data: SessionData) {
  const { repo, engine } = getApp()
  repo.put('session', uuid(), data)
  engine.schedule(400)
}

export function syncNow() { void getApp().engine.sync() }

export async function downloadMusicXml(songId: string, title: string) {
  const { engine } = getApp()
  try {
    const blob = await engine.backend.musicxml(songId)
    if (!blob) { toast('MusicXML gibt es nur vom echten TESS-Server (nicht im Demo-Modus oder offline).'); return }
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/vnd.recordare.musicxml+xml' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${title.replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 80) || 'lied'}.musicxml`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  } catch {
    toast('Download nicht möglich (offline oder nicht angemeldet).')
  }
}
