// Demo-Daten: eine selbst geschriebene vierstimmige Übung (16 Takte Kadenz-Ostinato in C-Dur, SATB, 4/4).
// Kein echtes Lied – das Repo ist öffentlich. Echte Lieder kommen nur vom Pi (TESS).
import type { Doc, NoteData, PlanData, SongData, VoiceDef } from './types'

const BARS = 16
const CHORDS = ['C', 'Am', 'F', 'G', 'C', 'Am', 'F', 'G', 'C', 'F', 'G', 'C', 'Am', 'Dm', 'G', 'C']
// Bass: Grundton und Quinte je Akkord (klingend, MIDI)
const ROOT: Record<string, [number, number]> = { C: [48, 55], Am: [45, 52], F: [41, 48], G: [43, 50], Dm: [50, 57] }
// Alt und Tenor: ganze Noten
const ALTO = [67, 64, 69, 67, 67, 64, 69, 62, 67, 69, 62, 67, 64, 65, 62, 67]
const TENOR = [64, 60, 65, 59, 64, 60, 65, 59, 64, 65, 59, 64, 60, 62, 59, 64]
// Sopran (Melodie): [Tonhöhe, Dauer]
const SOPRANO: [number, number][][] = [
  [[76, 2], [79, 2]], [[81, 2], [76, 2]], [[72, 2], [77, 2]], [[74, 2], [71, 2]],
  [[72, 2], [76, 2]], [[76, 2], [72, 2]], [[69, 2], [72, 2]], [[71, 2], [74, 2]],
  [[76, 1], [79, 1], [84, 2]], [[81, 2], [77, 2]], [[79, 2], [74, 2]], [[76, 4]],
  [[72, 2], [76, 2]], [[74, 2], [77, 2]], [[74, 2], [71, 2]], [[72, 4]],
]

// Ausgedachter Text (zwei Strophen) für den Bass der Übung; je Notenbeginn ein Token (Vertrag v2), Haltebogen-Fortsetzungen zählen nicht.
const VERSE1 = 'Wir sin- gen heu- te _ ei- nen ru- hi- gen Ton, und der A- bend klingt _ lang- sam aus. Ta- ge gehn still vor- bei, wir blei- ben hier zu- sam- men und sin- gen wei- ter bis der Mond am Him- mel steht.'.split(' ')
const VERSE2 = 'Nun sin- gen wir noch _ ein mal den Ton, der uns trägt und hält durch Dur und Moll und auch durch die Nacht sin- gen wir wei- ter _ hel- le Stim- men klin- gen hoch und tief bis es still und gut ist Ruh.'.split(' ')

function addLyrics(notes: NoteData[], verses: string[][]) {
  let i = 0
  let tied = false
  for (const n of notes) {
    if (!tied) {
      n.lyrics = verses.map((v) => v[i])
      n.lyric = n.lyrics[0]
      i++
    }
    tied = !!n.tie
  }
  if (verses.some((v) => v.length !== i)) throw new Error(`Demo-Text: ${i} Notenanfänge, Silben je Strophe: ${verses.map((v) => v.length).join('/')}`)
}

function build(): SongData {
  const notes: Record<string, NoteData[]> = { S: [], A: [], T: [], B: [] }
  for (let b = 0; b < BARS; b++) {
    const bar = b + 1
    let beat = 0
    for (const [midi, dur] of SOPRANO[b]) { notes.S.push({ bar, beat, dur, midi }); beat += dur }
    notes.A.push({ bar, beat: 0, dur: 4, midi: ALTO[b] })
    notes.T.push({ bar, beat: 0, dur: 4, midi: TENOR[b] })
    const [root, fifth] = ROOT[CHORDS[b]]
    if (bar === BARS) notes.B.push({ bar, beat: 0, dur: 4, midi: root })
    else {
      notes.B.push({ bar, beat: 0, dur: 1.5, midi: root }, { bar, beat: 1.5, dur: 0.5, midi: root, tie: true },
        { bar, beat: 2, dur: 1, midi: root }, { bar, beat: 3, dur: 1, midi: fifth })
    }
  }
  addLyrics(notes.B, [VERSE1, VERSE2])
  const voices: VoiceDef[] = [
    { id: 'S', name: 'Sopran', clef: 'treble', octave_shift: 0, melody: true },
    { id: 'A', name: 'Alt', clef: 'treble', octave_shift: 0 },
    { id: 'T', name: 'Tenor', clef: 'treble_8', octave_shift: -1 },
    { id: 'B', name: 'Bass', clef: 'bass', octave_shift: 0 },
  ]
  return {
    title: 'Übung: Kadenz-Ostinato (Demo)',
    composer: 'selbst geschrieben',
    time_signature: '4/4',
    tempo_bpm: 100,
    voices,
    my_voice: 'B',
    bars: BARS,
    sections: [{ mark: 'A', bar: 1 }, { mark: 'B', bar: 5 }, { mark: 'C', bar: 9 }, { mark: 'D', bar: 13 }],
    chords: CHORDS.map((symbol, i) => ({ bar: i + 1, beat: 0, symbol })),
    // Takte 9–12 mit Wiederholung: 1. Klammer = Takt 12 (mit Wiederholungszeichen), 2. Klammer = Takte 13–16
    structure: [
      { bar: 9, kind: 'repeat-start' }, { bar: 12, kind: 'volta', value: '1' }, { bar: 12, kind: 'repeat-end' },
      { bar: 13, kind: 'volta', value: '2' }, { bar: BARS, kind: 'final-bar' },
    ],
    notes,
    review_state: 'geprueft',
    check: { errors: [], warnings: [], uncertain: [] },
    notes_text: 'Eigene Übung für den Demo-Modus, kein echtes Lied.',
  }
}

export const DEMO_SONG_ID = 'demo-kadenz'
export const demoSong = build()
const at = '2026-12-01T12:00:00.000Z'
export const DEMO_DOCS: Doc[] = [
  { id: DEMO_SONG_ID, entity: 'song', rev: 1, updated_at: at, deleted: false, origin: 'import', data: demoSong },
  {
    id: 'demo-plan', entity: 'plan', rev: 2, updated_at: at, deleted: false, origin: 'import',
    data: {
      song_id: DEMO_SONG_ID, voice: 'B', focus: [{ from_bar: 5, to_bar: 8, label: 'Teil B' }], target_bpm: 90, stage: 2, active: true,
      note: 'Erst Stufe 2, dann Stufe 4: Bass allein gegen die anderen. Achte auf den Wechsel von Am nach F.',
    } satisfies PlanData,
  },
]
