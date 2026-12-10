import { describe, expect, it } from 'vitest'
import { BASE, LOUD, QUIET, melodyVoiceId, nearestVoice, stageMix } from '../src/music/stages'
import { song } from './helpers'

describe('Stufen-Mix', () => {
  it('Stufe 1: eigene Stimme laut, andere leise', () => {
    const m = stageMix(1, song, 'B', 'S')
    expect(m.B).toEqual({ vol: LOUD, mute: false })
    for (const id of ['S', 'A', 'T']) expect(m[id]).toEqual({ vol: QUIET, mute: false })
  })
  it('Stufe 2: alle gleich', () => {
    const vols = Object.values(stageMix(2, song, 'B', 'S')).map((x) => x.vol)
    expect(new Set(vols).size).toBe(1)
  })
  it('Stufe 3: eigene leiser als alle anderen, nicht stumm', () => {
    const m = stageMix(3, song, 'B', 'S')
    expect(m.B.mute).toBe(false)
    expect(m.B.vol).toBeLessThan(m.T.vol)
  })
  it('Stufe 4: eigene aus, andere gleich', () => {
    const m = stageMix(4, song, 'B', 'S')
    expect(m.B.mute).toBe(true)
    expect(m.S.vol).toBe(BASE)
    expect(m.T.vol).toBe(BASE)
  })
  it('Stufe 5: Melodie +6 dB (doppelte Amplitude zum Grundpegel)', () => {
    const m = stageMix(5, song, 'B', 'S')
    expect(m.B.mute).toBe(true)
    expect(m.S.vol / m.A.vol).toBeCloseTo(10 ** (6 / 20), 1)
    expect(m.T.vol).toBe(BASE)
  })
  it('Stufe 6: Melodie und nächste Stimme (Tenor) +6 dB', () => {
    expect(nearestVoice(song, 'B', ['S'])).toBe('T')
    const m = stageMix(6, song, 'B', 'S')
    expect(m.S.vol).toBe(LOUD)
    expect(m.T.vol).toBe(LOUD)
    expect(m.A.vol).toBe(BASE)
    expect(m.B.mute).toBe(true)
  })
  it('Singt Jonathan die Melodie selbst, hebt Stufe 5 niemanden an', () => {
    const m = stageMix(5, song, 'S', 'S')
    expect(m.S.mute).toBe(true)
    expect(m.A.vol).toBe(BASE)
  })
  it('Melodiestimme: Flag, sonst gemerkt, sonst unbekannt', () => {
    expect(melodyVoiceId(song)).toBe('S')
    const without = { ...song, voices: song.voices.map((v) => ({ ...v, melody: undefined })) }
    expect(melodyVoiceId(without)).toBeNull()
    expect(melodyVoiceId(without, 'T')).toBe('T')
    expect(melodyVoiceId(without, 'X')).toBeNull()
  })
})
