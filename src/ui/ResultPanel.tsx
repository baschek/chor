import type { SongData } from '../data/types'
import { practice, type ResultView } from '../session/practice'
import { percent, voiceName } from './format'

export default function ResultPanel({ song, result }: { song: SongData; result: ResultView }) {
  const s = result.session
  return (
    <div className="card result" aria-live="polite">
      <h3>Auswertung</h3>
      {!s || !result.saved ? (
        <p>{result.reason ?? 'Keine Auswertung.'}</p>
      ) : (
        <>
          <p className="big">Trefferquote {percent(result.hitRatio)} <span className="muted">({s.hit} von {s.notes_scored} Noten, {s.runs} {s.runs === 1 ? 'Durchlauf' : 'Durchläufe'})</span></p>
          <ul className="counts">
            <li><span className="dot ok" /> richtig: {s.hit}</li>
            <li><span className="dot warn" /> andere Oktave: {s.octave}</li>
            <li><span className="dot bad" /> falscher Ton: {s.wrong}</li>
            <li><span className="dot miss" /> verpasst: {s.missed}</li>
          </ul>
          <h4>Abdriften</h4>
          {s.drift && s.drift.length ? (
            <ul>
              {s.drift.map((d, i) => (
                <li key={i}>Takt {d.bar}, Schlag {d.beat + 1}: du hast {voiceName(song, d.to_voice)} gesungen (ca. {d.seconds} s)</li>
              ))}
            </ul>
          ) : <p>Kein Abdriften erkannt. Gut gehalten!</p>}
          <h4>Schwächste Takte</h4>
          {result.weakest.length ? (
            <ul>{result.weakest.map((w) => <li key={w.bar}>Takt {w.bar}: {percent(w.hit_ratio)} richtig{w.drifts ? `, ${w.drifts}× Drift` : ''}</li>)}</ul>
          ) : <p>Alle gesungenen Takte waren richtig.</p>}
          <p className="muted">Die Sitzung wurde gespeichert und wird mit TESS synchronisiert.</p>
        </>
      )}
      <button type="button" className="btn" onClick={() => practice.closeResult()}>Schließen</button>
    </div>
  )
}
