// Modus B: Tempokarte, Player-Zeitachse, Segmente je Takt, Aufnahme über echte Taktzeiten, Sitzungstempo.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Player } from '../src/audio/player'
import { runBufferSlices, type RecRun } from '../src/audio/recording'
import { makeTempoMap, speedFor } from '../src/audio/tempomap'
import { barSpans, planTimemapRuns, tempoDurations } from '../src/audio/timemap'
import { analyzeRun, buildSession, segCtx, type RunSegment } from '../src/scoring/analyze'
import { buildSeqTimes } from '../src/scoring/trace'
import { song } from './helpers'

/** Beliebiger Knoten: jede Eigenschaft ist aufrufbar und liefert wieder einen Knoten (genug für die Zeitplanung ohne Ton). */
function node(): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  const f: any = new Proxy(function () { /* leer */ }, { // eslint-disable-line @typescript-eslint/no-explicit-any
    get: (_t, k) => (k === 'then' ? undefined : f),
    set: () => true,
    apply: () => f,
  })
  return f
}
function fakeCtx(): AudioContext & { t: number } {
  const n = node()
  const ctx = new Proxy({ t: 0 } as Record<string | symbol, unknown>, {
    get: (o, k) => (k === 'currentTime' ? o.t : k === 't' ? o.t : k === 'resume' ? () => Promise.resolve() : () => n),
    set: (o, k, v) => { o[k] = v; return true },
  })
  return ctx as unknown as AudioContext & { t: number }
}

const bpb = 4
// Takt k dauert 2, 1, 2, 4 s bei 100 % (ganz unterschiedlich, damit Fehler auffallen)
const durs = [2, 1, 2, 4]

afterEach(() => { vi.useRealTimers() })

describe('Tempokarte', () => {
  const m = makeTempoMap(durs, bpb)
  it('secOf: stückweise linear je Takt', () => {
    expect(m.secOf(0)).toBe(0)
    expect(m.secOf(2)).toBeCloseTo(1)
    expect(m.secOf(4)).toBeCloseTo(2)
    expect(m.secOf(6)).toBeCloseTo(2.5)
    expect(m.secOf(8)).toBeCloseTo(3)
    expect(m.secOf(16)).toBeCloseTo(9)
  })
  it('beatOf ist die Umkehrung', () => {
    for (const v of [0, 0.5, 3.9, 4, 5.25, 8, 11.5, 15.99, 16]) expect(m.beatOf(m.secOf(v))).toBeCloseTo(v, 9)
    for (const s of [0, 1.2, 2, 2.7, 5, 8.9]) expect(m.secOf(m.beatOf(s))).toBeCloseTo(s, 9)
  })
  it('vor Beginn und nach dem Ende linear mit der Dauer des ersten bzw. letzten Takts', () => {
    expect(m.secOf(-4)).toBeCloseTo(-2)
    expect(m.secOf(-1)).toBeCloseTo(-0.5)
    expect(m.secOf(20)).toBeCloseTo(13)
    expect(m.beatOf(-2)).toBeCloseTo(-4)
    expect(m.beatOf(13)).toBeCloseTo(20)
  })
  it('Tempofaktor: innerhalb eines halben bpm gilt 100 %', () => {
    expect(speedFor(92, 92.4)).toBe(1)
    expect(speedFor(60, 120)).toBe(0.5)
  })
})

describe('Taktdauern aus der timemap', () => {
  const tm = [{ k: 0, bar: 1, t: 1 }, { k: 1, bar: 2, t: 3 }, { k: 2, bar: 3, t: 4 }]
  const sp = barSpans(tm, 7)
  it('Aufnahme-Takte so lang wie in der Datei, Lücken wie notiert', () => {
    // Takt 9 gibt es in der Aufnahme nicht: 60 · 4 / 120 = 2 s
    expect(tempoDurations([1, 2, 3, 9], [1, 2, 3], sp, 4, 120)).toEqual([2, 1, 3, 2])
  })
  it('Abschnitte: benachbarte Takte mit anderem Tempo werden vereint, solange die Datei zusammenhängt', () => {
    const normal = planTimemapRuns([1, 2, 3], [1, 2, 3], sp, 0, 2, 4)
    expect(normal.runs.length).toBeGreaterThan(1)
    const nat = planTimemapRuns([1, 2, 3], [1, 2, 3], sp, 0, 2, 4, true)
    expect(nat.runs).toHaveLength(1)
    expect(nat.runs[0]).toMatchObject({ vStart: 0, vEnd: 12, fileStart: 1 })
    expect(nat.runs[0].secPerBeat * 12).toBeCloseTo(6) // Datei 1 … 7 s
  })
})

describe('Player-Zeitachse', () => {
  const cfg = { sequence: [1, 2, 3, 4], k0: 0, k1: 3, loop: false, countIn: false, metronome: 'off' as const }
  const tempo = song.tempo_bpm

  it('ohne Karte: lineares Tempo wie bisher', () => {
    vi.useFakeTimers()
    const ctx = fakeCtx()
    const p = new Player(ctx, song)
    p.start(cfg, 100)
    const a = p.ctxAt(0)
    expect(p.ctxAt(8) - a).toBeCloseTo(4.8, 9)
    expect(p.beatAt(a + 1.2)).toBeCloseTo(2, 9)
    expect(p.segments).toHaveLength(1)
    expect(p.segments[0]).toMatchObject({ beatStart: 0, beatEnd: 16, bpm: 100, pass: 0 })
    p.setBpm(50)
    expect(p.bpm).toBe(50)
    p.stop(false)
  })

  it('mit Karte bei 100 %: Takte dauern wie in der Aufnahme, je Takt ein Segment', () => {
    vi.useFakeTimers()
    const p = new Player(fakeCtx(), song)
    p.setTempoMap(makeTempoMap(durs, bpb))
    p.start(cfg, tempo)
    const a = p.ctxAt(0)
    expect(p.ctxAt(4) - a).toBeCloseTo(2, 9)
    expect(p.ctxAt(8) - a).toBeCloseTo(3, 9)
    expect(p.ctxAt(16) - a).toBeCloseTo(9, 9)
    expect(p.beatAt(a + 2.5)).toBeCloseTo(6, 9)
    expect(p.segments).toHaveLength(4)
    p.segments.forEach((s, k) => {
      expect(s.beatStart).toBe(k * 4)
      expect(s.beatEnd).toBe(k * 4 + 4)
      expect(s.bpm).toBeCloseTo((60 * 4) / durs[k], 9)
      expect(segCtx(s, s.beatEnd) - s.ctxStart).toBeCloseTo(durs[k], 9)
    })
    p.stop(false)
  })

  it('langsamer üben: alle Takte gleichmäßig länger (Faktor 1/speed)', () => {
    vi.useFakeTimers()
    const p = new Player(fakeCtx(), song)
    p.setTempoMap(makeTempoMap(durs, bpb))
    p.start(cfg, tempo / 2)
    const a = p.ctxAt(0)
    expect(p.ctxAt(16) - a).toBeCloseTo(18, 9)
    expect(p.segments[1].bpm).toBeCloseTo(((60 * 4) / 1) * 0.5, 9)
    p.stop(false)
  })

  it('Tempowechsel mitten im Takt: laufendes Segment gekürzt, danach neue Segmente je Takt', () => {
    vi.useFakeTimers()
    const ctx = fakeCtx()
    const p = new Player(ctx, song)
    p.setTempoMap(makeTempoMap(durs, bpb))
    p.start(cfg, tempo)
    ctx.t = p.ctxAt(0) + 2.5 // Mitte von Takt 2 (Schlag 6)
    p.setBpm(tempo / 2)
    const segs = p.segments
    const beat = segs[1].beatEnd
    expect(beat).toBeGreaterThan(5.9)
    expect(beat).toBeLessThan(6.5)
    expect(segs.map((s) => s.beatStart)).toEqual([0, 4, beat, 8, 12])
    expect(segs[2].beatEnd).toBe(8)
    for (let i = 1; i < segs.length; i++) expect(segs[i].beatStart).toBeCloseTo(segs[i - 1].beatEnd, 9)
    expect(segs[3].bpm).toBeCloseTo(((60 * 4) / 2) * 0.5, 9)
    p.stop(false)
  })

  it('Einzählen: Klicks im Tempo des ersten Takts, Segmente beginnen am Bereichsanfang', () => {
    vi.useFakeTimers()
    const p = new Player(fakeCtx(), song)
    p.setTempoMap(makeTempoMap(durs, bpb))
    p.start({ ...cfg, k0: 1, countIn: true }, tempo)
    // Bereich ab Takt 2 (1 s je Takt): Einzählen 4 Schläge = 1 s
    expect(p.ctxAt(4) - p.ctxAt(0)).toBeCloseTo(1, 9)
    expect(p.segments[0].beatStart).toBe(4)
    expect(p.segments[0].ctxStart).toBeCloseTo(p.ctxAt(4), 9)
    expect(p.segments[1].ctxStart - p.segments[0].ctxStart).toBeCloseTo(1, 9)
    p.stop(false)
  })
})

describe('Aufnahme über die Tempokarte', () => {
  const buf = { duration: 20 } as unknown as AudioBuffer
  const map = makeTempoMap(durs, bpb)
  const run: RecRun = { vStart: 0, vEnd: 16, fileStart: 0, secPerBeat: 9 / 16 }
  const rb = { run, playRate: 1, buffer: buf, offset: 0, duration: 9, delay: 0, raw: true }
  const elapsedAt = (speed: number) => (r: RecRun, v: number) => (map.secOf(v) - map.secOf(r.vStart)) / speed
  it('Position im Puffer folgt den echten Taktzeiten', () => {
    const s = runBufferSlices([rb], 6, 100, elapsedAt(1))
    expect(s[0].atBeat).toBe(6)
    expect(s[0].offset).toBeCloseTo(2.5, 9)
    expect(s[0].duration).toBeCloseTo(6.5, 9)
  })
  it('einheitlich gedehnt: Puffer-Zeit = Kartenzeit / speed · Abspielrate', () => {
    const p = 2 ** (-2 / 12)
    const slow = { ...rb, playRate: p, duration: 18 }
    const s = runBufferSlices([slow], 8, 50, elapsedAt(0.5))
    expect(s[0].offset).toBeCloseTo(3 / 0.5 * p, 9)
  })
  it('Standard (ohne Funktion) bleibt linear', () => {
    const s = runBufferSlices([{ ...rb, run: { ...run, vEnd: 8 } }], 4, 120)
    expect(s[0].offset).toBeCloseTo(2, 9)
  })
})

describe('Auswertung und Sitzung mit Segmenten je Takt', () => {
  // Takte der Übung (4 Schläge) mit den Dauern von oben; Folge 1…4
  const m = makeTempoMap(durs, bpb)
  const segs: RunSegment[] = durs.map((d, k) => ({ ctxStart: 10 + m.starts[k], beatStart: k * 4, beatEnd: k * 4 + 4, bpm: (60 * 4) / d, pass: 0 }))
  it('buildSeqTimes: je Takt eine Startzeit', () => {
    const r = buildSeqTimes(segs, [1, 2, 3, 4], 4, 10)
    expect(r.seq_bars).toEqual([1, 2, 3, 4])
    expect(r.seq_times).toEqual([0, 2, 3, 5])
  })
  it('buildSeqTimes: Teilsegment nach Tempowechsel mitten im Takt wird nicht doppelt gezählt', () => {
    const split: RunSegment[] = [segs[0], { ...segs[1], beatEnd: 6 }, { ctxStart: 10 + 2.5, beatStart: 6, beatEnd: 8, bpm: 200, pass: 0 }, segs[2]]
    const r = buildSeqTimes(split, [1, 2, 3, 4], 4, 10)
    expect(r.seq_bars).toEqual([1, 2, 3])
    expect(r.seq_times).toEqual([0, 2, 3])
  })
  it('analyzeRun: Noten über die Taktgrenze hinweg werden in der Segmentkette bewertet', () => {
    const own = song.voices[song.voices.length - 1].id
    const one: RunSegment[] = [{ ctxStart: 10, beatStart: 0, beatEnd: 16, bpm: 100, pass: 0 }]
    const perBar: RunSegment[] = [0, 1, 2, 3].map((k) => ({ ctxStart: 10 + k * 2.4, beatStart: k * 4, beatEnd: k * 4 + 4, bpm: 100, pass: 0 }))
    const a = analyzeRun(song, own, one, [], {}, {}, [1, 2, 3, 4])
    const b = analyzeRun(song, own, perBar, [], {}, {}, [1, 2, 3, 4])
    expect(b.notes.length).toBe(a.notes.length)
    expect(b.notes.map((n) => n.vStart)).toEqual(a.notes.map((n) => n.vStart))
  })
  it('buildSession: Tempo = Übungstempo, nicht das größte Takt-Tempo', () => {
    const a = analyzeRun(song, 'B', segs, [], {}, {}, [1, 2, 3, 4])
    const meta = { song_id: 'x', voice: 'B', started_at: '2026-12-10T10:00:00.000Z', duration_s: 10 }
    expect(buildSession(song, { ...meta, tempo_bpm: 92 }, segs, a).tempo_bpm).toBe(92)
    expect(buildSession(song, meta, segs, a).tempo_bpm).toBe(240) // ohne Angabe: größtes Segment-Tempo wie bisher
  })
})
