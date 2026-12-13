import { describe, expect, it } from 'vitest'
import { estimateLatency, filterFrames, frameTime, medianSmooth, rangeForVoice, type VoicedFrame } from '../src/scoring/pitch-track'
import { classify, foldSemitones, scoreNote } from '../src/scoring/score'
import { hzToMidi, midiToHz } from '../src/music/timeline'

const frames = (midi: number, from: number, to: number, dt = 1 / 60): VoicedFrame[] => {
  const o: VoicedFrame[] = []
  for (let t = from; t < to; t += dt) o.push({ t, midi })
  return o
}

describe('Knapp daneben', () => {
  it('liegt zwischen Toleranz und 100 Cent und hängt von der Toleranz ab', () => {
    expect(scoreNote(48, 0, 1, frames(48.4, 0, 1), { toleranceCents: 35 }).status).toBe('near')
    expect(scoreNote(48, 0, 1, frames(48.4, 0, 1), { toleranceCents: 50 }).status).toBe('hit')
    expect(scoreNote(48, 0, 1, frames(48.3, 0, 1), { toleranceCents: 25 }).status).toBe('near')
    expect(scoreNote(48, 0, 1, frames(48.2, 0, 1), { toleranceCents: 25 }).status).toBe('hit')
    expect(scoreNote(48, 0, 1, frames(48.99, 0, 1), { toleranceCents: 25 }).status).toBe('near')
    expect(scoreNote(48, 0, 1, frames(49, 0, 1), { toleranceCents: 25 }).status).toBe('wrong')
  })
  it('classify: Oktave hat Vorrang, knapp daneben nur in der Soll-Oktave', () => {
    expect(classify(60.2, 48, 25)).toBe('octave')
    expect(classify(60.6, 48, 25)).toBe('wrong')
    expect(classify(47.5, 48, 25)).toBe('near')
  })
})

describe('Bewertung einer Note', () => {
  it('Cent-Abweichung und ±50-Cent-Grenze', () => {
    expect(scoreNote(48, 0, 1, frames(48.3, 0, 1)).status).toBe('hit')
    expect(scoreNote(48, 0, 1, frames(48.3, 0, 1)).cents).toBeCloseTo(30, 5)
    expect(scoreNote(48, 0, 1, frames(47.6, 0, 1)).status).toBe('hit')
    expect(scoreNote(48, 0, 1, frames(47.4, 0, 1)).status).toBe('near')
    expect(scoreNote(48, 0, 1, frames(48.6, 0, 1)).status).toBe('near')
    expect(scoreNote(48, 0, 1, frames(48.9, 0, 1)).status).toBe('near')
    expect(scoreNote(48, 0, 1, frames(49.2, 0, 1)).status).toBe('wrong')
    expect(scoreNote(48, 0, 1, frames(46.9, 0, 1)).status).toBe('wrong')
  })
  it('richtige Tonklasse in falscher Oktave ist „octave“', () => {
    expect(scoreNote(48, 0, 1, frames(60, 0, 1)).status).toBe('octave')
    expect(scoreNote(48, 0, 1, frames(36.2, 0, 1)).status).toBe('octave')
    expect(scoreNote(48, 0, 1, frames(67, 0, 1)).status).toBe('wrong')
  })
  it('Stille oder zu wenig Frames = missed', () => {
    expect(scoreNote(48, 0, 1, []).status).toBe('missed')
    expect(scoreNote(48, 0, 1, frames(48, 0, 0.1)).status).toBe('missed')
    expect(scoreNote(48, 0, 1, []).cents).toBeNull()
  })
  it('nur der Median zählt: ein Ausreißer-Frame stört nicht, das Anschwingen wird ausgelassen', () => {
    const f = [...frames(48, 0.2, 1), { t: 0.5, midi: 60 }, { t: 0.02, midi: 40 }].sort((a, b) => a.t - b.t)
    expect(scoreNote(48, 0, 1, f).status).toBe('hit')
  })
  it('Frames außerhalb der Note zählen nicht', () => {
    expect(scoreNote(48, 0, 1, frames(48, 1.5, 3)).status).toBe('missed')
  })
  it('Faltung und Klassifikation', () => {
    expect(foldSemitones(12.2)).toBeCloseTo(0.2)
    expect(foldSemitones(-11.9)).toBeCloseTo(0.1)
    expect(classify(48.5, 48)).toBe('hit')
    expect(classify(48.51, 48)).toBe('near')
    expect(classify(49.01, 48)).toBe('wrong')
    expect(classify(60.4, 48, 50)).toBe('octave')
  })
})

describe('Tonhöhen-Aufbereitung', () => {
  it('Filter nach Bereich und Klarheit', () => {
    const v = filterFrames([
      { t: 0, hz: 110, clarity: 0.95 }, { t: 1, hz: 110, clarity: 0.5 }, { t: 2, hz: 50, clarity: 0.99 }, { t: 3, hz: 800, clarity: 0.99 }, { t: 4, hz: NaN, clarity: 1 },
    ], { ...rangeForVoice('B'), minClarity: 0.9 })
    expect(v).toHaveLength(1)
    expect(v[0].midi).toBeCloseTo(hzToMidi(110))
  })
  it('Median-Glättung entfernt einzelne Oktavsprünge, Pausen trennen', () => {
    const f: VoicedFrame[] = [48, 48, 60, 48, 48].map((midi, i) => ({ t: i / 60, midi }))
    expect(medianSmooth(f).every((x) => x.midi === 48)).toBe(true)
    const gap: VoicedFrame[] = [{ t: 0, midi: 48 }, { t: 0.01, midi: 48 }, { t: 5, midi: 55 }, { t: 5.01, midi: 55 }]
    const s = medianSmooth(gap)
    expect(s[0].midi).toBe(48)
    expect(s[3].midi).toBe(55)
  })
  it('Bassbereich 70–350 Hz', () => {
    expect(rangeForVoice('B')).toEqual({ minHz: 70, maxHz: 350 })
    expect(midiToHz(40)).toBeGreaterThan(70)
    expect(midiToHz(64)).toBeLessThan(350)
  })
  it('Zeitstempel wird um Fenstermitte und Latenzen verschoben', () => {
    expect(frameTime({ now: 10, windowSamples: 2048, sampleRate: 48000, inputLatency: 0.01, outputLatency: 0.02, userOffset: 0.05 })).toBeCloseTo(10 - 2048 / 96000 - 0.08, 6)
  })
  it('Latenzmessung aus Klicks und Pegeln', () => {
    const clicks = [1, 2, 3, 4]
    const levels = []
    for (let t = 0; t < 6; t += 0.01) levels.push({ t, rms: clicks.some((c) => t >= c + 0.12 && t < c + 0.2) ? 0.3 : 0.001 })
    expect(estimateLatency(clicks, levels)).toBeCloseTo(0.12, 1)
    expect(estimateLatency(clicks, levels.map((l) => ({ ...l, rms: 0.001 })))).toBeNull()
  })
})
