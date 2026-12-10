import { describe, expect, it } from 'vitest'
import { buildEvents, countInEvents } from '../src/audio/player'
import { buildVoiceNotes } from '../src/music/timeline'
import { song } from './helpers'

const vn = buildVoiceNotes(song)

describe('Ereignisplanung des Players', () => {
  it('Noten eines Abschnitts: nur Takte 5–8, sortiert', () => {
    const ev = buildEvents(song, vn, 16, 32, 'off', 4)
    expect(ev.every((e) => e.beat >= 16 && e.beat < 32)).toBe(true)
    expect(ev.every((e, i) => i === 0 || ev[i - 1].beat <= e.beat)).toBe(true)
    // 4 Takte × (Sopran 2 + Alt 1 + Tenor 1 + Bass 3) = 28 Noten
    expect(ev.filter((e) => e.kind === 'note')).toHaveLength(28)
  })
  it('Metronom: alle Viertel mit Akzent auf der Eins, oder nur 2 und 4', () => {
    const all = buildEvents(song, vn, 0, 8, 'all', 4).filter((e) => e.kind === 'click')
    expect(all.map((e) => e.beat)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(all.filter((e) => e.accent).map((e) => e.beat)).toEqual([0, 4])
    const back = buildEvents(song, vn, 0, 8, 'backbeat', 4).filter((e) => e.kind === 'click')
    expect(back.map((e) => e.beat)).toEqual([1, 3, 5, 7])
  })
  it('Einzählen: ein Takt Klicks vor dem Start, Akzent auf der Eins', () => {
    const ci = countInEvents(16, 4)
    expect(ci.map((e) => e.beat)).toEqual([12, 13, 14, 15])
    expect(ci[0].accent).toBe(true)
    expect(countInEvents(6, 3).map((e) => e.beat)).toEqual([3, 4, 5])
  })
  it('Klatschen wird zum Klick-Ereignis, nicht zur Note', () => {
    const clapSong = { ...song, notes: { ...song.notes, B: [{ bar: 1, beat: 0, dur: 1, midi: null, kind: 'clap' }] } }
    const ev = buildEvents(clapSong, buildVoiceNotes(clapSong), 0, 4, 'off', 4).filter((e) => e.voice === 'B')
    expect(ev).toEqual([{ beat: 0, kind: 'clap', voice: 'B' }])
  })
  it('lange Note wird am Abschnittsende gekürzt', () => {
    const ev = buildEvents(song, vn, 0, 3, 'off', 4).filter((e) => e.voice === 'A')
    expect(ev[0].dur).toBe(3)
  })
})
