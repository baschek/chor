import { describe, expect, it } from 'vitest'
import { classifyObservation, detectDrift, type DriftObservation } from '../src/scoring/drift'
import { analyzeRun, buildSession, weakestBars } from '../src/scoring/analyze'
import { BPM, singFrames, song, wholeSegment } from './helpers'
import { buildVoiceNotes, soundingAt } from '../src/music/timeline'

const obs = (i: number, sung: number | null, own: number, voices: Record<string, number[]>): DriftObservation => ({
  index: i, bar: 1 + Math.floor(i / 2), beat: (i % 2) * 2, startBeat: i * 2, dur: 2, sungMidi: sung, own: [own], voices,
})

describe('Einzelne Note', () => {
  it('eigene Stimme, fremde Stimme, mehrdeutig, falsch, still', () => {
    const v = { T: [64], A: [67] }
    expect(classifyObservation(obs(0, 48, 48, v)).kind).toBe('own')
    expect(classifyObservation(obs(0, 64, 48, v))).toEqual({ kind: 'voice', voice: 'T' })
    expect(classifyObservation(obs(0, 76, 48, v))).toEqual({ kind: 'voice', voice: 'T' }) // andere Oktave, gleiche Tonklasse
    expect(classifyObservation(obs(0, 64, 48, { T: [64], A: [64] })).kind).toBe('ambiguous') // zwei fremde Stimmen im Unisono
    expect(classifyObservation(obs(0, 48, 48, { T: [48] })).kind).toBe('ambiguous') // eigene und fremde gleich
    expect(classifyObservation(obs(0, 50, 48, v)).kind).toBe('wrong')
    expect(classifyObservation(obs(0, null, 48, v)).kind).toBe('silent')
  })
})

describe('Drift im Fenster (konstruierte Beobachtungen)', () => {
  const T = { T: [64], A: [67] }
  it('hält den Bass: keine Drift', () => {
    const r = detectDrift([0, 1, 2, 3, 4, 5].map((i) => obs(i, 48, 48, T)))
    expect(r.segments).toEqual([])
    expect(r.active).toBeNull()
  })
  it('wechselt in den Tenor: Meldung erst nach mehreren Noten, mit Startposition', () => {
    const o = [obs(0, 48, 48, T), obs(1, 48, 48, T), obs(2, 64, 48, T), obs(3, 64, 48, T), obs(4, 64, 48, T), obs(5, 64, 48, T)]
    const r = detectDrift(o)
    expect(r.segments).toHaveLength(1)
    expect(r.segments[0]).toMatchObject({ toVoice: 'T', startIndex: 2, bar: 2, beat: 0 })
    expect(r.active?.toVoice).toBe('T')
    // nach 2 Treffern noch keine Drift
    expect(detectDrift(o.slice(0, 4)).segments).toEqual([])
  })
  it('kommt zurück zum Bass: Segment endet', () => {
    const o = [obs(0, 64, 48, T), obs(1, 64, 48, T), obs(2, 64, 48, T), obs(3, 48, 48, T), obs(4, 48, 48, T)]
    const r = detectDrift(o)
    expect(r.segments).toHaveLength(1)
    expect(r.segments[0].endIndex).toBe(2)
    expect(r.active).toBeNull()
  })
  it('mehrdeutige Unisono-Stellen zählen nicht', () => {
    const uni = { T: [64], A: [64] }
    const r = detectDrift([0, 1, 2, 3, 4].map((i) => obs(i, 64, 48, uni)))
    expect(r.segments).toEqual([])
  })
  it('gleiche Tonhöhe in eigener und fremder Stimme zählt weder für noch gegen', () => {
    const o = [obs(0, 64, 48, T), obs(1, 48, 48, { T: [48] }), obs(2, 64, 48, T), obs(3, 48, 48, { T: [48] }), obs(4, 64, 48, T)]
    // Treffer Tenor: 3, eigene eindeutige: 0 (die zwei Unisono-Noten zählen nicht) → Drift
    expect(detectDrift(o).segments).toHaveLength(1)
    // aber bei eindeutig eigenen Noten dazwischen nicht
    const o2 = [obs(0, 64, 48, T), obs(1, 48, 48, T), obs(2, 64, 48, T), obs(3, 48, 48, T), obs(4, 64, 48, T)]
    expect(detectDrift(o2).segments).toEqual([])
  })
  it('einzelne falsche Töne ohne passende Stimme sind keine Drift', () => {
    const r = detectDrift([0, 1, 2, 3, 4].map((i) => obs(i, 50, 48, T)))
    expect(r.segments).toEqual([])
  })
  it('Fenster begrenzt: weit zurückliegende Treffer zählen nicht', () => {
    const o = [obs(0, 64, 48, T), obs(1, 64, 48, T), obs(2, 50, 48, T), obs(3, 50, 48, T), obs(4, 50, 48, T), obs(5, 64, 48, T)]
    expect(detectDrift(o, { windowBeats: 4 }).segments).toEqual([])
  })
})

describe('Ganze Übung mit synthetischem Gesang', () => {
  const seg = wholeSegment()
  const bass = (_bar: number, i: number) => buildVoiceNotes(song).B.filter((n) => n.midi !== null)[i].midi
  const tenorAt = (i: number): number | null => {
    const n = buildVoiceNotes(song).B.filter((x) => x.midi !== null)[i]
    return soundingAt(buildVoiceNotes(song).T, n.start + n.dur / 2)[0] ?? null
  }

  it('hält Bass: alles grün, keine Drift', () => {
    const fr = singFrames(seg, 'B', (b, i) => bass(b, i))
    const a = analyzeRun(song, 'B', [seg], fr)
    expect(a.notes).toHaveLength(46)
    expect(a.notes.every((n) => n.score.status === 'hit')).toBe(true)
    expect(a.drift.segments).toEqual([])
    const s = buildSession(song, { song_id: 'x', voice: 'B', started_at: '2026-12-10T10:00:00.000Z', duration_s: 40 }, [seg], a)
    expect(s).toMatchObject({ notes_scored: 46, hit: 46, octave: 0, wrong: 0, missed: 0, runs: 1, tempo_bpm: BPM })
    expect(s.drift).toEqual([])
  })

  it('wechselt in Takt 5–8 in den Tenor: Drift mit Takt und Zielstimme', () => {
    const fr = singFrames(seg, 'B', (b, i) => (b >= 5 && b <= 8 ? (tenorAt(i) as number) - 12 : bass(b, i)))
    const a = analyzeRun(song, 'B', [seg], fr)
    expect(a.drift.segments.length).toBeGreaterThanOrEqual(1)
    const d = a.drift.segments[0]
    expect(d.toVoice).toBe('T')
    expect(d.bar).toBeGreaterThanOrEqual(5)
    expect(d.bar).toBeLessThanOrEqual(8) // Unisono-Stellen (z. B. E im Tenor und Sopran) zählen nicht, deshalb meldet erst später
    const s = buildSession(song, { song_id: 'x', voice: 'B', started_at: '2026-12-10T10:00:00.000Z', duration_s: 40 }, [seg], a)
    expect(s.drift?.[0]).toMatchObject({ to_voice: 'T' })
    expect(s.drift?.[0].seconds).toBeGreaterThan(2)
    expect(s.wrong! + s.octave!).toBeGreaterThan(0)
    // schwächste Takte liegen im gedrifteten Bereich
    expect(weakestBars(s.per_bar!).every((w) => w.bar >= 5 && w.bar <= 8)).toBe(true)
  })

  it('eine Oktave höher singen ist gelb, keine Drift', () => {
    const fr = singFrames(seg, 'B', (b, i) => (bass(b, i) as number) + 12)
    const a = analyzeRun(song, 'B', [seg], fr)
    expect(a.notes.every((n) => n.score.status === 'octave')).toBe(true)
    expect(a.drift.segments).toEqual([])
  })

  it('nichts gesungen: alles verpasst', () => {
    const a = analyzeRun(song, 'B', [seg], [])
    expect(a.notes.every((n) => n.score.status === 'missed')).toBe(true)
  })

  it('Schleife: zwei Durchläufe werden getrennt gezählt, Drift nicht über die Grenze', () => {
    const s1 = { ...wholeSegment(5, 8), pass: 0, ctxStart: 10 }
    const s2 = { ...wholeSegment(5, 8), pass: 1, ctxStart: 30 }
    const fr = [...singFrames(s1, 'B', (b, i) => bass(b, i)), ...singFrames(s2, 'B', (b, i) => bass(b, i))]
    const a = analyzeRun(song, 'B', [s1, s2], fr)
    expect(a.notes).toHaveLength(24)
    expect(a.notes.every((n) => n.score.status === 'hit')).toBe(true)
    const sess = buildSession(song, { song_id: 'x', voice: 'B', started_at: '2026-12-10T10:00:00.000Z', duration_s: 30 }, [s1, s2], a)
    expect(sess.runs).toBe(2)
    expect(sess.per_bar).toHaveLength(4)
  })

  it('Tempowechsel: Segment mit anderem Tempo wird richtig zugeordnet', () => {
    const s1 = { ctxStart: 10, beatStart: 0, beatEnd: 16, bpm: 100, pass: 0 }
    const s2 = { ctxStart: 10 + (16 * 60) / 100, beatStart: 16, beatEnd: 32, bpm: 60, pass: 0 }
    const fr = [...singFrames(s1, 'B', (b, i) => bass(b, i)), ...singFrames(s2, 'B', (b, i) => bass(b, i))]
    const a = analyzeRun(song, 'B', [s1, s2], fr)
    expect(a.notes.length).toBe(24)
    expect(a.notes.every((n) => n.score.status === 'hit')).toBe(true)
  })
})
