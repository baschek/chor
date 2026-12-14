// Fixliste: Liedtext, Aufnahme vom Pi (timemap), Klavier aus Akkorden, bessere Gesangslinie, Tonverlauf, Zeilenansicht, Zwischenspeicher.
// Nur erfundene Daten und synthetische Audiodateien (kein echtes Lied, keine echte Aufnahme).
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { barSpans, pitchFactor, planTimemapRuns, recordingBpm, spanFor } from '../src/audio/timemap'
import { buildSequenceEvents } from '../src/audio/player'
import { HttpBackend } from '../src/data/http'
import { demoSong } from '../src/data/demo'
import { getAudio, pruneAudio, putAudio } from '../src/data/local'
import type { SongData, TimemapEntry } from '../src/data/types'
import { parseChord, pianoPattern, voice } from '../src/music/chords'
import { buildPianoEvents } from '../src/music/piano'
import { buildVoiceNotes } from '../src/music/timeline'
import { buildLayout } from '../src/notation/layout'
import { lineBarsFor, computeGeometry } from '../src/notation/render'
import { parseSyllable, placeSyllables, syllableForPass } from '../src/notation/lyrics'
import { buildTrace, buildSeqTimes, MAX_TRACE_VALUES } from '../src/scoring/trace'
import { filterFrames, fixOctaves, resampleLine, type PitchFrame, type VoicedFrame } from '../src/scoring/pitch-track'
import { practice, sha256Hex } from '../src/session/practice'
import { DEFAULT_REC, buildRunBuffers, type RecRun } from '../src/audio/recording'

const pcs = (c: NonNullable<ReturnType<typeof parseChord>>) => [...new Set(c.intervals.map((i) => (c.root + i) % 12))].sort((a, b) => a - b)

describe('Akkordsymbole', () => {
  it('Am', () => { const c = parseChord('Am')!; expect(c.root).toBe(9); expect(c.bass).toBeNull(); expect(pcs(c)).toEqual([0, 4, 9]) })
  it('F/G', () => { const c = parseChord('F/G')!; expect(c.root).toBe(5); expect(c.bass).toBe(7); expect(pcs(c)).toEqual([0, 5, 9]) })
  it('Bb(sus4)', () => { const c = parseChord('Bb(sus4)')!; expect(c.root).toBe(10); expect(pcs(c)).toEqual([3, 5, 10]) })
  it('Eb/G', () => { const c = parseChord('Eb/G')!; expect(c.root).toBe(3); expect(c.bass).toBe(7); expect(pcs(c)).toEqual([3, 7, 10]) })
  it('Cm7', () => { expect(pcs(parseChord('Cm7')!)).toEqual([0, 3, 7, 10]) })
  it('F(add9)', () => { expect(pcs(parseChord('F(add9)')!)).toEqual([0, 5, 7, 9]) })
  it('Bb11', () => { const c = parseChord('Bb11')!; expect(c.root).toBe(10); expect(pcs(c)).toContain(3); expect(pcs(c)).toContain(8) })
  it('Unlesbares und N.C. geben null', () => { expect(parseChord('N.C.')).toBeNull(); expect(parseChord('xyz')).toBeNull(); expect(parseChord('')).toBeNull() })
  it('Satz: Bass tief, Akkord in der Mitte', () => {
    const v = voice(parseChord('F/G')!)
    expect(v.bass % 12).toBe(7)
    expect(v.bass).toBeLessThan(48)
    expect(v.chord.every((m) => m >= 55 && m <= 80)).toBe(true)
    expect(v.chord.map((m) => m % 12).sort((a, b) => a - b)).toEqual([0, 5, 9])
  })
  it('ruhiges Muster: Bass über die ganze Dauer, Akkord alle zwei Schläge leiser', () => {
    const ev = pianoPattern(parseChord('C')!, 0, 8)
    expect(ev[0]).toMatchObject({ beat: 0, dur: 8 })
    expect(ev.filter((e) => e.midis.length > 1).map((e) => e.beat)).toEqual([0, 2, 4, 6])
    expect(ev[2].vel).toBeLessThan(ev[1].vel)
  })
})

describe('Klavier aus den Akkorden des Liedes', () => {
  it('spielt die Akkorde der Spielfolge, Wechsel mitten im Takt, Sprung setzt neu an', () => {
    const song: SongData = { title: 't', tempo_bpm: 100, bars: 4, voices: [{ id: 'S', name: 'S', clef: 'treble' }], notes: { S: [] },
      chords: [{ bar: 1, beat: 0, symbol: 'C' }, { bar: 2, beat: 2, symbol: 'G' }, { bar: 3, beat: 0, symbol: 'Am' }] }
    const ev = buildPianoEvents(song, [1, 2, 3, 1], 0, 3, 4)
    const bassAt = (beat: number) => (ev.find((e) => e.beat === beat && e.midis.length === 1)?.midis[0] ?? -1) % 12
    expect(bassAt(0)).toBe(0)
    expect(bassAt(4)).toBe(0) // Takt 2 beginnt mit dem noch geltenden C
    expect(bassAt(6)).toBe(7) // Wechsel auf G in Takt 2, Schlag 3
    expect(bassAt(8)).toBe(9)
    expect(bassAt(12)).toBe(0) // Sprung zurück zu Takt 1: C
  })
  it('ohne Akkorde keine Töne', () => {
    expect(buildPianoEvents({ ...demoSong, chords: undefined }, [1, 2], 0, 1, 4)).toEqual([])
  })
  it('die Demo hat Akkorde', () => { expect(buildPianoEvents(demoSong, [1, 2, 3], 0, 2, 4).length).toBeGreaterThan(5) })
})

describe('Liedtext', () => {
  it('Token → Silben', () => {
    expect(parseSyllable('sin-')).toEqual({ text: 'sin', hyphen: true, melisma: false })
    expect(parseSyllable('Ton')).toEqual({ text: 'Ton', hyphen: false, melisma: false })
    expect(parseSyllable('_')).toMatchObject({ melisma: true })
    expect(parseSyllable('*')).toBeNull()
    expect(parseSyllable('-')).toMatchObject({ text: '-', hyphen: false })
  })
  it('Strophe nach Durchgang, die letzte gilt weiter', () => {
    expect(syllableForPass(['eins', 'zwei'], 1)?.text).toBe('eins')
    expect(syllableForPass(['eins', 'zwei'], 2)?.text).toBe('zwei')
    expect(syllableForPass(['eins', 'zwei'], 3)?.text).toBe('zwei')
    expect(syllableForPass(['eins'], 2)?.text).toBe('eins')
    expect(syllableForPass([], 1)).toBeNull()
  })
  it('Platzierung verkleinert bei Platzmangel, aber nicht unter 70 %', () => {
    const measure = (t: string, px: number) => t.length * px * 0.6
    const { placed } = placeSyllables([
      { anchor: 15, left: 10, span: 30, syl: parseSyllable('Wunderbar')!, chain: 0 }, { anchor: 20, left: 15, span: 30, syl: parseSyllable('so')!, chain: 0 },
    ], 20, measure)
    expect(placed[0].px).toBeLessThan(20)
    expect(placed[0].px).toBeGreaterThanOrEqual(14 - 1e-9)
  })
  it('Demo: Text liegt auf Notenbeginnen, Haltebögen und Pausen bekommen keinen', () => {
    const l = buildLayout(demoSong)
    const own = l.voices.find((v) => v.id === 'B')!
    expect(own.lyricItems.length).toBeGreaterThan(10)
    expect(own.lyricItems.every((i) => i.lyrics.length === 2)).toBe(true)
    const other = l.voices.find((v) => v.id === 'S')!
    expect(other.lyricItems.length).toBe(0)
    expect([...own.lyricsByBar.keys()].every((b) => b >= 1 && b <= demoSong.bars)).toBe(true)
  })
  it('Platz unter der eigenen Zeile wird in der Geometrie reserviert', () => {
    const l = buildLayout(demoSong)
    const g = computeGeometry(l, 'B', 900, { showOthers: true })
    const own = g.rows.find((r) => r.own)!
    expect(own.lyricPx).toBeGreaterThanOrEqual(19)
    expect(own.lyricBase).toBeGreaterThan(own.staffBottom)
    const none = computeGeometry(l, 'S', 900, { showOthers: true })
    expect(none.rows.find((r) => r.own)!.lyricPx).toBe(0)
  })
})

const tm = (...bars: [number, number, number][]): TimemapEntry[] => bars.map(([k, bar, t]) => ({ k, bar, t }))

describe('Aufnahme vom Pi: Zeitplan', () => {
  const entries = tm([0, 1, 2], [1, 2, 4], [2, 3, 6], [3, 4, 8.2], [5, 6, 12])
  it('Spannen: Ende = nächster Takt, letzter Takt mit end, Lücke mit Mittelwert', () => {
    const sp = barSpans(entries, 14)
    expect(sp[0]).toMatchObject({ t0: 2, t1: 4 })
    expect(sp[3]).toMatchObject({ k: 3, t0: 8.2, t1: 10.2 }) // k 4 fehlt: Mittelwert der Taktlängen (2)
    expect(sp[4]).toMatchObject({ k: 5, t0: 12, t1: 14 })
  })
  it('spanFor: gleiches k und Takt, sonst gleiche Taktnummer', () => {
    const sp = barSpans(entries, 14)
    expect(spanFor(sp, 2, 3)?.t0).toBe(6)
    expect(spanFor(sp, 9, 3)?.t0).toBe(6)
    expect(spanFor(sp, 4, 5)).toBeNull()
  })
  it('lineares Lied: ein zusammenhängender Abschnitt, Tempo aus der Aufnahme', () => {
    const sp = barSpans(tm([0, 1, 1], [1, 2, 3], [2, 3, 5], [3, 4, 7]), 9)
    const plan = planTimemapRuns([1, 2, 3, 4], [1, 2, 3, 4], sp, 0, 3, 4)
    expect(plan.gaps).toEqual([])
    expect(plan.runs).toHaveLength(1)
    expect(plan.runs[0]).toMatchObject({ vStart: 0, vEnd: 16, fileStart: 1 })
    expect(plan.runs[0].secPerBeat).toBeCloseTo(0.5, 6)
    expect(recordingBpm(sp, 4)).toBeCloseTo(120, 6)
  })
  it('Tempo wechselt um mehr als 6 %: neuer Abschnitt mit eigenem Tempo', () => {
    const sp = barSpans(tm([0, 1, 0], [1, 2, 2], [2, 3, 5]), 8)
    const plan = planTimemapRuns([1, 2, 3], [1, 2, 3], sp, 0, 2, 4)
    expect(plan.runs).toHaveLength(2)
    expect(plan.runs[0].secPerBeat).toBeCloseTo(0.5)
    expect(plan.runs[1].secPerBeat).toBeCloseTo(0.75)
  })
  it('Übungsbereich in der Mitte: springt an die richtige Stelle der Datei', () => {
    const sp = barSpans(tm([0, 1, 1], [1, 2, 3], [2, 3, 5], [3, 4, 7]), 9)
    const plan = planTimemapRuns([1, 2, 3, 4], [1, 2, 3, 4], sp, 2, 3, 4)
    expect(plan.runs[0]).toMatchObject({ vStart: 8, vEnd: 16, fileStart: 5 })
  })
  it('Wiederholung: der zweite Durchgang folgt dem zweiten Vorkommen in der Aufnahme', () => {
    const sp = barSpans(tm([0, 1, 0], [1, 2, 2], [2, 1, 4], [3, 2, 6]), 8)
    const plan = planTimemapRuns([1, 2, 1, 2], [1, 2, 1, 2], sp, 2, 3, 4)
    expect(plan.runs[0].fileStart).toBe(4)
  })
  it('Takte ohne Eintrag: Lücke (Synthesizer übernimmt), Rest läuft weiter', () => {
    const sp = barSpans(tm([0, 1, 0], [1, 2, 2], [3, 4, 6]), 8)
    const plan = planTimemapRuns([1, 2, 3, 4], [1, 2, 3, 4], sp, 0, 3, 4)
    expect(plan.gaps).toEqual([2])
    expect(plan.runs.map((r) => [r.vStart, r.vEnd])).toEqual([[0, 8], [12, 16]])
  })
  it('Tonhöhenfaktor: Aufnahme um t Halbtöne zu hoch → Abspielen mit 2^(-t/12), Originaltonart unverändert', () => {
    expect(pitchFactor(2, false)).toBeCloseTo(2 ** (-2 / 12))
    expect(pitchFactor(2, true)).toBe(1)
    expect(pitchFactor(0, false)).toBe(1)
  })
  it('Puffer: Dehnung je Abschnitt, Tonhöhenausgleich über die Abspielrate', () => {
    const made: { len: number }[] = []
    const ctx = { createBuffer: (n: number, len: number, sr: number) => { made.push({ len }); return { numberOfChannels: n, length: len, sampleRate: sr, duration: len / sr, copyToChannel() { /* leer */ } } } } as unknown as BaseAudioContext
    const sr = 8000
    const data = new Float32Array(sr * 4)
    for (let i = 0; i < data.length; i++) data[i] = Math.sin((2 * Math.PI * 220 * i) / sr)
    const raw = { numberOfChannels: 1, length: data.length, sampleRate: sr, duration: 4, getChannelData: () => data } as unknown as AudioBuffer
    const run: RecRun = { vStart: 0, vEnd: 8, fileStart: 0, secPerBeat: 0.5 }
    const same = buildRunBuffers(ctx, raw, [run], 1)
    expect(same[0].raw).toBe(true)
    expect(same[0].playRate).toBe(1)
    const slow = buildRunBuffers(ctx, raw, [run], 0.5) // halb so schnell: doppelt so lang
    expect(slow[0].raw).toBe(false)
    expect(slow[0].buffer.duration).toBeGreaterThan(7.5)
    const p = 2 ** (-2 / 12)
    const shifted = buildRunBuffers(ctx, raw, [run], () => p, p) // Tempo passt, nur Tonhöhe: Rohpuffer, Abspielrate p
    expect(shifted[0].raw).toBe(true)
    expect(shifted[0].playRate).toBeCloseTo(p)
  })
})

describe('Ereignisse der Spielfolge tragen den Folgetakt', () => {
  it('Noten haben k, damit Lücken der Aufnahme vom Synthesizer gespielt werden', () => {
    const ev = buildSequenceEvents(buildVoiceNotes(demoSong), [1, 2, 1], 0, 2, 'off', 4).filter((e) => e.kind === 'note')
    expect(new Set(ev.map((e) => e.k))).toEqual(new Set([0, 1, 2]))
  })
})

const frames = (n: number, f: (i: number) => { hz: number; clarity: number }): PitchFrame[] => Array.from({ length: n }, (_, i) => ({ t: i / 60, ...f(i) }))

describe('Gesungene Linie', () => {
  it('Hysterese: einmal erkannt, hält der Ton bis ca. 0,6', () => {
    const fr = frames(10, (i) => ({ hz: 110, clarity: i === 0 ? 0.9 : i < 6 ? 0.65 : 0.5 }))
    expect(filterFrames(fr, { minHz: 70, maxHz: 350, minClarity: 0.75 })).toHaveLength(6)
    const weak = frames(10, () => ({ hz: 110, clarity: 0.65 }))
    expect(filterFrames(weak, { minHz: 70, maxHz: 350, minClarity: 0.75 })).toHaveLength(0)
  })
  it('Oktavfehler einzelner Frames werden zurückgesetzt, ein echter Sprung wird übernommen', () => {
    const v: VoicedFrame[] = Array.from({ length: 30 }, (_, i) => ({ t: i / 60, midi: 45 }))
    v[10].midi = 57; v[11].midi = 57
    v[20].midi = 33
    const fixed = fixOctaves(v)
    expect(fixed.every((f) => Math.abs(f.midi - 45) < 0.01)).toBe(true)
    const jump: VoicedFrame[] = [...Array.from({ length: 10 }, (_, i) => ({ t: i / 60, midi: 45 })), ...Array.from({ length: 20 }, (_, i) => ({ t: (10 + i) / 60, midi: 57 }))]
    const out = fixOctaves(jump)
    expect(out.slice(-10).every((f) => f.midi === 57)).toBe(true)
  })
  it('Lücken bis 150 ms werden zeitproportional überbrückt, größere bleiben offen', () => {
    const v: VoicedFrame[] = [{ t: 0, midi: 40 }, { t: 0.1, midi: 44 }, { t: 0.5, midi: 44 }]
    const out = resampleLine(v, 0.02, 0.15)
    const mid = out.find((f) => Math.abs(f.t - 0.04) < 1e-9)!
    expect(mid.midi).toBeCloseTo(41.6, 6)
    expect(out.filter((f) => f.brk).map((f) => f.t)).toEqual([0, 0.5])
    for (let i = 1; i < out.length; i++) if (!out[i].brk) expect(out[i].t - out[i - 1].t).toBeLessThanOrEqual(0.0201 + 1e-9)
  })
})

describe('Tonverlauf (trace)', () => {
  const vf = (t0: number, t1: number, midi: number): VoicedFrame[] => Array.from({ length: Math.round((t1 - t0) * 60) }, (_, i) => ({ t: t0 + i / 60, midi }))
  it('regelmäßig, Vierteltöne, Pausen als null', () => {
    const f = [...vf(10.5, 11.5, 45.1), ...vf(12, 13, 47.3)]
    const tr = buildTrace(f, 10, 13.2)!
    expect(tr.dt).toBe(0.02)
    expect(tr.t0).toBe(0.5)
    expect(tr.midi[0]).toBe(45)
    expect(tr.midi[Math.round(1.25 / 0.02)]).toBeNull()
    expect(tr.midi[Math.round(2.2 / 0.02)]).toBe(47.5)
  })
  it('höchstens 15000 Werte: dt wächst mit der Dauer', () => {
    const f = vf(0, 600, 50)
    const tr = buildTrace(f, 0, 600)!
    expect(tr.midi.length).toBeLessThanOrEqual(MAX_TRACE_VALUES)
    expect(tr.dt).toBeGreaterThanOrEqual(0.04)
  })
  it('ohne Töne kein Verlauf', () => { expect(buildTrace([], 0, 10)).toBeNull() })
  it('Startzeit und Takt je gespieltem Takt, auch bei Schleife', () => {
    const segs = [{ ctxStart: 11, beatStart: 8, beatEnd: 16, bpm: 120, pass: 0 }, { ctxStart: 15, beatStart: 8, beatEnd: 16, bpm: 120, pass: 1 }]
    const r = buildSeqTimes(segs, [1, 2, 3, 4], 4, 10)
    expect(r.seq_bars).toEqual([3, 4, 3, 4])
    expect(r.seq_times).toEqual([1, 3, 5, 7])
  })
})

describe('Zeilenansicht', () => {
  it('etwa vier Takte, auf schmalen Bildschirmen drei', () => { expect(lineBarsFor(1000)).toBe(4); expect(lineBarsFor(480)).toBe(3) })
  it('feste Taktzahl im Fenster: Zeile passt in die Breite', () => {
    const l = buildLayout(demoSong)
    const g = computeGeometry(l, 'B', 1000, { showOthers: true, line: true })
    expect(g.lineBars).toBeGreaterThanOrEqual(1)
    expect(g.leftW + g.lineBars * 4 * g.ppb).toBeLessThanOrEqual(1000)
  })
})

function wavBlob(seconds: number): Blob {
  const sr = 8000
  const n = sr * seconds
  const buf = new ArrayBuffer(44 + n * 2)
  const v = new DataView(buf)
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 220 * i) / sr) * 8000), true)
  return new Blob([buf], { type: 'audio/wav' })
}

describe('Aufnahme: Zwischenspeicher und Laden', () => {
  it('IndexedDB: Ablegen, Lesen, Aufräumen nach sha256', async () => {
    const a = wavBlob(1)
    expect(await getAudio('a'.repeat(64))).toBeUndefined()
    expect(await putAudio('a'.repeat(64), a)).toBe(true)
    await putAudio('b'.repeat(64), wavBlob(1))
    expect((await getAudio('a'.repeat(64)))?.size).toBe(a.size)
    expect(await pruneAudio(new Set(['a'.repeat(64)]))).toBe(1)
    expect(await getAudio('b'.repeat(64))).toBeUndefined()
    await pruneAudio(new Set())
  })
  it('HttpBackend.audio liest den Blob, 404 gibt null', async () => {
    const real = globalThis.fetch
    const urls: string[] = []
    const heads: Record<string, string>[] = []
    globalThis.fetch = (async (u: URL | string, init?: RequestInit) => {
      urls.push(String(u))
      const h = (i?: RequestInit) => i?.headers as Record<string, string>
      if (init) heads.push(h(init))
      return String(u).includes('/nope/') ? new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }) : new Response(wavBlob(1), { status: 200 })
    }) as typeof fetch
    try {
      const privateKey = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])).privateKey
      const b = new HttpBackend('https://pi.example/', { getDevice: async () => ({ token: 'tok', privateKey }) as never, setDevice: async () => undefined })
      const blob = await b.audio('s1')
      expect(blob?.size).toBeGreaterThan(1000)
      expect(urls[0]).toBe('https://pi.example/chor/v1/songs/s1/audio')
      expect(heads[0].Authorization).toBe('Bearer tok')
      expect(heads[0]['X-Chor-Signature']).toBeTruthy()
      expect(await b.audio('nope')).toBeNull()
    } finally { globalThis.fetch = real }
  })
  it('Üben lädt die Aufnahme einmal vom Pi, prüft die Prüfsumme und nutzt danach den Zwischenspeicher', async () => {
    const wav = wavBlob(2)
    const sha = await sha256Hex(await wav.arrayBuffer())
    const song: SongData = { ...demoSong, audio: { sha256: sha, mime: 'audio/wav', bytes: wav.size, duration: 2, transpose: 0 } }
    let calls = 0
    practice.audioFetch = async () => { calls++; return wav }
    practice.loadSong('t1', song, 'B', null)
    await practice.ensureAudio()
    expect(practice.snap.audio.state).toBe('ready')
    expect(calls).toBe(1)
    expect(practice.recSettings().source).toBe('recording') // mit Aufnahme vom Pi die Standardquelle
    expect(await getAudio(sha)).toBeTruthy()
    // zweiter Start (anderer Zustand): kein Netz mehr nötig
    practice.audioFetch = async () => { throw new Error('offline') }
    practice.loadSong('t2', song, 'B', null)
    await practice.ensureAudio()
    expect(practice.snap.audio.state).toBe('ready')
    // falsche Prüfsumme wird abgelehnt
    const bad: SongData = { ...demoSong, audio: { sha256: 'c'.repeat(64), mime: 'audio/wav', bytes: wav.size } }
    practice.audioFetch = async () => wav
    practice.loadSong('t3', bad, 'B', null)
    await practice.ensureAudio()
    expect(practice.snap.audio.state).toBe('error')
    expect(practice.snap.audio.msg).toMatch(/Prüfsumme/)
    expect(await getAudio('c'.repeat(64))).toBeUndefined()
  })
  it('ohne Aufnahme am Lied: Zustand none, Standardquelle Synthesizer', async () => {
    practice.loadSong('t4', demoSong, 'B', null)
    await practice.ensureAudio()
    expect(practice.snap.audio.state).toBe('none')
    expect(practice.recSettings().source).toBe(DEFAULT_REC.source)
  })
})
