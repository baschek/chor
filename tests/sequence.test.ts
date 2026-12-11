import { describe, expect, it } from 'vitest'
import { buildSequenceEvents, buildEvents } from '../src/audio/player'
import { computePlaySequence } from '../src/music/flow'
import { beatsToSeconds, buildVoiceNotes } from '../src/music/timeline'
import { analyzeRun, buildSession, type RunSegment } from '../src/scoring/analyze'
import type { VoicedFrame } from '../src/scoring/pitch-track'
import { song } from './helpers'

const vn = buildVoiceNotes(song)
const seq = computePlaySequence(song.structure, song.bars).sequence

describe('Wiedergabe in Spielfolge', () => {
  it('ohne Sprünge identisch zur linearen Ereignisliste', () => {
    const lin = Array.from({ length: 16 }, (_, i) => i + 1)
    const a = buildSequenceEvents(vn, lin, 4, 7, 'off', 4)
    const b = buildEvents(song, vn, 16, 32, 'off', 4)
    expect(a.map((e) => [e.beat, e.voice, e.midi, e.dur])).toEqual(b.map((e) => [e.beat, e.voice, e.midi, e.dur]))
  })
  it('spielt Wiederholung und Volta in Folgezeit', () => {
    const ev = buildSequenceEvents(vn, seq, 0, seq.length - 1, 'off', 4).filter((e) => e.voice === 'A')
    expect(ev).toHaveLength(seq.length)
    // Altnoten sind je eine ganze Note pro Takt: Folgetakt k trägt die Tonhöhe des gedruckten Takts seq[k]
    const alto = vn.A.map((n) => n.midi)
    ev.forEach((e, k) => { expect(e.beat).toBe(k * 4); expect(e.midi).toBe(alto[seq[k] - 1]) })
    expect(seq.length).toBe(19)
  })
  it('Metronom läuft in Folgetakten durch', () => {
    const c = buildSequenceEvents(vn, seq, 8, 12, 'all', 4).filter((e) => e.kind === 'click')
    expect(c).toHaveLength(20)
    expect(c[0].beat).toBe(32)
    expect(c[0].accent).toBe(true)
  })
  it('kappt gebundene Noten am Sprung und setzt nach dem Sprung neu an', () => {
    const s2 = { ...song, notes: { ...song.notes, B: [{ bar: 1, beat: 2, dur: 6, midi: 48 }] } }
    const v2 = buildVoiceNotes(s2)
    const e = buildSequenceEvents(v2, [1, 3, 2], 0, 2, 'off', 4).filter((x) => x.voice === 'B')
    expect(e.map((x) => [x.beat, x.dur])).toEqual([[2, 2], [8, 4]])
    const tail = buildSequenceEvents(v2, [2, 3], 0, 1, 'off', 4).filter((x) => x.voice === 'B')
    expect(tail.map((x) => [x.beat, x.dur])).toEqual([[0, 4]])
    const cont = buildSequenceEvents(v2, [1, 2], 0, 1, 'off', 4).filter((x) => x.voice === 'B')
    expect(cont.map((x) => [x.beat, x.dur])).toEqual([[2, 6]])
  })
})

describe('Auswertung in Spielfolge', () => {
  const bpm = 100
  const seg = (n: number): RunSegment => ({ ctxStart: 10, beatStart: 0, beatEnd: n * 4, bpm, pass: 0 })
  const sing = (sq: number[], wrongBars: number[] = []): VoicedFrame[] => {
    const out: VoicedFrame[] = []
    sq.forEach((bar, k) => {
      for (const n of vn.B.filter((x) => x.bar === bar)) {
        const v0 = k * 4 + (n.start - (bar - 1) * 4)
        const t0 = 10 + beatsToSeconds(v0, bpm)
        const t1 = t0 + beatsToSeconds(n.dur, bpm)
        const m = wrongBars.includes(k) ? (n.midi as number) + 3 : (n.midi as number)
        for (let t = t0 + 0.02; t < t1 - 0.02; t += 1 / 60) out.push({ t, midi: m })
      }
    })
    return out
  }
  it('bewertet jeden Durchgang einzeln, Takte der Wiederholung doppelt', () => {
    const a = analyzeRun(song, 'B', [seg(seq.length)], sing(seq), { frameDt: 1 / 60 }, {}, seq)
    const perBar = (bar: number) => a.notes.filter((n) => n.bar === bar)
    expect(perBar(9)).toHaveLength(6)
    expect(perBar(12)).toHaveLength(3)
    expect(perBar(13)).toHaveLength(3)
    expect(a.notes.every((n) => n.score.status === 'hit')).toBe(true)
    const ks = [...new Set(perBar(9).map((n) => n.k))]
    expect(ks).toEqual([8, 12])
    expect(a.notes.filter((n) => n.k === 11).every((n) => n.bar === 12)).toBe(true)
  })
  it('zweiter Durchgang falsch: nur dieser fällt, Sitzung fasst je gedrucktem Takt zusammen', () => {
    const a = analyzeRun(song, 'B', [seg(seq.length)], sing(seq, [12, 13, 14]), { frameDt: 1 / 60 }, {}, seq)
    expect(a.notes.filter((n) => n.bar === 9).map((n) => n.score.status)).toEqual(['hit', 'hit', 'hit', 'wrong', 'wrong', 'wrong'])
    const sess = buildSession(song, { song_id: 'x', voice: 'B', started_at: 'x', duration_s: 20 }, [seg(seq.length)], a)
    expect(sess.per_bar?.find((b) => b.bar === 9)?.hit_ratio).toBe(0.5)
    expect(sess.per_bar?.find((b) => b.bar === 1)?.hit_ratio).toBe(1)
    expect(sess.notes_scored).toBe(a.notes.length)
  })
  it('ohne Folge verhält es sich wie bisher (linear)', () => {
    const lin = Array.from({ length: 16 }, (_, i) => i + 1)
    const a = analyzeRun(song, 'B', [seg(16)], sing(lin), { frameDt: 1 / 60 })
    expect(a.notes).toHaveLength(46)
    expect(a.notes.every((n) => n.k === n.bar - 1)).toBe(true)
  })
  it('Segment mitten in der Folge bewertet nur die Takte darin', () => {
    const part: RunSegment = { ctxStart: 10, beatStart: 8 * 4, beatEnd: 12 * 4, bpm, pass: 0 }
    const a = analyzeRun(song, 'B', [part], sing(seq), { frameDt: 1 / 60 }, {}, seq)
    expect([...new Set(a.notes.map((n) => n.k))]).toEqual([8, 9, 10, 11])
  })
})
