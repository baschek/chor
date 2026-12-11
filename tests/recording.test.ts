import { describe, expect, it } from 'vitest'
import { estimateFromTaps, matchAuto, needsStretch, planRuns, runBufferSlices, stretch } from '../src/audio/recording'

const taps = (offset: number, period: number, n: number, jitter = 0, skip: number[] = []) =>
  Array.from({ length: n }, (_, i) => i).filter((i) => !skip.includes(i)).map((i) => offset + i * period + (jitter ? Math.sin(i * 12.9898) * jitter : 0))

describe('Versatz- und Tempo-Schätzung aus Antippen', () => {
  it('findet Versatz und Tempo exakt aus sauberen Taps', () => {
    const e = estimateFromTaps(taps(1.2, 0.6, 8), 100)!
    expect(e.offsetSec).toBeCloseTo(1.2, 3)
    expect(e.bpm).toBeCloseTo(100, 2)
    expect(e.factor).toBeCloseTo(1, 3)
    expect(e.used).toBe(8)
  })
  it('Aufnahme langsamer als notiert: Faktor unter 1', () => {
    const e = estimateFromTaps(taps(0.5, 60 / 72, 8), 90)!
    expect(e.bpm).toBeCloseTo(72, 2)
    expect(e.factor).toBeCloseTo(0.8, 3)
  })
  it('verträgt Jitter von ±30 ms', () => {
    const e = estimateFromTaps(taps(2, 0.5, 8, 0.03), 120)!
    expect(Math.abs(e.offsetSec - 2)).toBeLessThan(0.04)
    expect(Math.abs(e.bpm - 120)).toBeLessThan(4)
    expect(e.residualMs).toBeLessThan(40)
  })
  it('erkennt ausgelassene Schläge', () => {
    const e = estimateFromTaps(taps(1, 0.5, 8, 0, [3, 4]), 120)!
    expect(e.bpm).toBeCloseTo(120, 1)
    expect(e.offsetSec).toBeCloseTo(1, 2)
    expect(e.used).toBe(6)
  })
  it('wirft einen verirrten Tipp heraus', () => {
    const t = taps(1, 0.5, 8)
    t[4] += 0.2
    const e = estimateFromTaps(t, 120)!
    expect(e.bpm).toBeCloseTo(120, 0)
    expect(e.used).toBe(7)
  })
  it('rechnet die Antippverzögerung heraus', () => {
    const e = estimateFromTaps(taps(1.25, 0.5, 6), 120, 0.05)!
    expect(e.offsetSec).toBeCloseTo(1.2, 3)
  })
  it('zu wenige oder unbrauchbare Taps geben null', () => {
    expect(estimateFromTaps([1, 2], 100)).toBeNull()
    expect(estimateFromTaps([1, 1.01, 1.02, 1.03], 100)).toBeNull()
    expect(estimateFromTaps([], 100)).toBeNull()
    expect(estimateFromTaps([1, NaN, 2, 3, 4], 60)?.bpm).toBeCloseTo(60, 1)
  })
})

describe('Position in der Aufnahme', () => {
  const bpb = 4
  it('linear: Takt 1 bei Versatz, danach im Schlagabstand', () => {
    const seq = [1, 2, 3, 4]
    const runs = planRuns(seq, seq, 0, 3, bpb, 100, { offsetMs: 1200, tempoFactor: 1 })
    expect(runs).toHaveLength(1)
    expect(runs[0].fileStart).toBeCloseTo(1.2)
    expect(runs[0].secPerBeat).toBeCloseTo(0.6)
    expect(runs[0].vEnd).toBe(16)
  })
  it('Abschnitt-Üben springt an die richtige Stelle', () => {
    const seq = [1, 2, 3, 4, 5, 6, 7, 8]
    const runs = planRuns(seq, seq, 4, 5, bpb, 120, { offsetMs: 500, tempoFactor: 1 })
    expect(runs).toHaveLength(1)
    expect(runs[0].vStart).toBe(16)
    expect(runs[0].fileStart).toBeCloseTo(0.5 + 4 * 4 * 0.5)
  })
  it('Tempofaktor streckt die Positionen', () => {
    const seq = [1, 2, 3]
    const runs = planRuns(seq, seq, 2, 2, bpb, 100, { offsetMs: 0, tempoFactor: 1.25 })
    expect(runs[0].secPerBeat).toBeCloseTo(0.48)
    expect(runs[0].fileStart).toBeCloseTo(2 * 4 * 0.48)
  })
  it('Wiederholung: die Aufnahme folgt der berechneten Spielfolge', () => {
    const auto = [1, 2, 3, 2, 3, 4]
    const runs = planRuns(auto, auto, 0, 5, bpb, 60, { offsetMs: 0, tempoFactor: 1 })
    expect(runs).toHaveLength(1)
    expect(runs[0].vEnd).toBe(24)
  })
  it('weggelassene Takte teilen den Lauf und überspringen in der Datei', () => {
    const auto = [1, 2, 3, 4, 5, 6]
    const seq = [1, 2, 5, 6]
    const runs = planRuns(seq, auto, 0, 3, bpb, 60, { offsetMs: 0, tempoFactor: 1 })
    expect(runs.map((r) => [r.vStart, r.vEnd, r.fileStart])).toEqual([[0, 8, 0], [8, 16, 16]])
  })
  it('matchAuto nimmt das nächste Vorkommen', () => {
    expect(matchAuto([1, 2, 3, 2, 3, 4], [1, 2, 3, 2, 3, 4])).toEqual([0, 1, 2, 3, 4, 5])
    expect(matchAuto([2, 3, 4], [1, 2, 3, 2, 3, 4])).toEqual([1, 2, 5])
    expect(matchAuto([3, 1], [1, 2, 3])).toEqual([2, 0])
  })
})

describe('Zeitdehnen', () => {
  const sr = 8000
  const sine = (f: number, sec: number) => Float32Array.from({ length: Math.round(sr * sec) }, (_, i) => 0.8 * Math.sin((2 * Math.PI * f * i) / sr))
  const freq = (x: Float32Array) => {
    let z = 0
    for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) z++
    return z / (x.length / sr)
  }
  it('langsamer: längere Datei, gleiche Tonhöhe', () => {
    const [y] = stretch([sine(220, 2)], 0.8)
    expect(y.length).toBeCloseTo(sr * 2 / 0.8, -2)
    expect(Math.abs(freq(y.subarray(2000, y.length - 2000)) - 220)).toBeLessThan(6)
  })
  it('schneller: kürzere Datei, gleiche Tonhöhe', () => {
    const [y] = stretch([sine(330, 2)], 1.25)
    expect(y.length).toBeCloseTo(sr * 2 / 1.25, -2)
    expect(Math.abs(freq(y.subarray(2000, y.length - 2000)) - 330)).toBeLessThan(8)
  })
  it('behält die Lautstärke und alle Kanäle', () => {
    const out = stretch([sine(200, 1), sine(200, 1)], 0.9)
    expect(out).toHaveLength(2)
    const peak = Math.max(...out[0].subarray(1500, 6000).map(Math.abs))
    expect(peak).toBeGreaterThan(0.6)
    expect(peak).toBeLessThan(1.05)
  })
  it('Rate 1 ändert nichts, needsStretch kennt die Schwelle', () => {
    const x = sine(100, 0.5)
    expect(stretch([x], 1)[0]).toEqual(x)
    expect(needsStretch(1.002)).toBe(false)
    expect(needsStretch(0.9)).toBe(true)
  })
})

describe('Aufnahme ab beliebiger Stelle (Tempowechsel mitten im Lauf)', () => {
  const buf = { duration: 10 } as unknown as AudioBuffer
  const run = { vStart: 0, vEnd: 8, fileStart: 0, secPerBeat: 0.5 }
  it('ab Abschnittsbeginn: ganzer Puffer', () => {
    const s = runBufferSlices([{ run, playRate: 1, buffer: buf, offset: 0, duration: 4, delay: 0, raw: false }], 0, 120)
    expect(s).toHaveLength(1)
    expect(s[0]).toMatchObject({ atBeat: 0, lead: 0, offset: 0, duration: 4, rate: 1 })
  })
  it('mitten im Abschnitt: Versatz im gedehnten Puffer nach neuem Tempo, Tonhöhenrate bleibt', () => {
    const rate = 2 ** (-1 / 12)
    const s = runBufferSlices([{ run, playRate: rate, buffer: buf, offset: 0, duration: 6, delay: 0, raw: false }], 4, 80)
    expect(s[0].atBeat).toBe(4)
    expect(s[0].offset).toBeCloseTo(3 * rate, 6) // 4 Schläge bei 80 bpm = 3 s gespielt
    expect(s[0].rate).toBe(rate)
  })
  it('vorbei gelaufene Abschnitte entfallen, Vorlauf wird berücksichtigt', () => {
    expect(runBufferSlices([{ run, playRate: 1, buffer: buf, offset: 0, duration: 4, delay: 0, raw: false }], 8, 120)).toHaveLength(0)
    const s = runBufferSlices([{ run, playRate: 1, buffer: buf, offset: 0, duration: 3, delay: 1, raw: false }], 1, 120)
    expect(s[0].lead).toBeCloseTo(0.5, 6)
  })
})
