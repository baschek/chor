// Testhilfen: eigene Übung als Eingabe, synthetische Gesangs-Frames.
import { demoSong } from '../src/data/demo'
import type { SongData } from '../src/data/types'
import { beatsToSeconds, buildVoiceNotes } from '../src/music/timeline'
import type { RunSegment } from '../src/scoring/analyze'
import type { VoicedFrame } from '../src/scoring/pitch-track'

export const song: SongData = demoSong
export const BPM = 100

export function wholeSegment(from = 1, to = song.bars, bpm = BPM, ctxStart = 10): RunSegment {
  return { ctxStart, beatStart: (from - 1) * 4, beatEnd: to * 4, bpm, pass: 0 }
}

/** Frames für eine gesungene Stimme: pro Note der Ton `pick(note index)`; Frames alle 1/60 s im Notenfenster, `null` = Stille. */
export function singFrames(
  seg: RunSegment, voiceId: string, pick: (bar: number, i: number) => number | null, opts: { detuneCents?: number } = {},
): VoicedFrame[] {
  const notes = buildVoiceNotes(song)[voiceId].filter((n) => n.midi !== null)
  const out: VoicedFrame[] = []
  notes.forEach((n, i) => {
    if (n.start < seg.beatStart || n.start + n.dur > seg.beatEnd) return
    const m = pick(n.bar, i)
    if (m === null) return
    const t0 = seg.ctxStart + beatsToSeconds(n.start - seg.beatStart, seg.bpm)
    const t1 = t0 + beatsToSeconds(n.dur, seg.bpm)
    for (let t = t0 + 0.02; t < t1 - 0.02; t += 1 / 60) out.push({ t, midi: m + (opts.detuneCents ?? 0) / 100 })
  })
  return out
}
