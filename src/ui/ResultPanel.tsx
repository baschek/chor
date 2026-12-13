// Auswertung nach dem Üben: Trefferquote, je Takt ein Feld je Note, Durchgänge einzeln, Notenansicht mit Markierungen.
import { useMemo, useState } from 'react'
import type { SongData } from '../data/types'
import { passInfo } from '../music/flow'
import { practice, type ResultView } from '../session/practice'
import type { ScoredNote } from '../scoring/analyze'
import NotationView from './NotationView'
import { dateTime, percent, voiceName } from './format'
import { getSettings } from '../settings'

const COL = 46
const BOX = 14

function Chart({ notes, bars }: { notes: ScoredNote[]; bars: number[] }) {
  const byBar = new Map<number, ScoredNote[]>()
  for (const n of notes) { const l = byBar.get(n.bar); if (l) l.push(n); else byBar.set(n.bar, [n]) }
  const maxN = Math.max(1, ...bars.map((b) => byBar.get(b)?.length ?? 0))
  const top = 8
  const base = top + maxN * (BOX + 4)
  const h = base + 46
  const w = bars.length * COL + 8
  return (
    <div className="tablewrap">
      <svg className="barchart" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Auswertung je Takt: ${bars.length} Takte, je Note ein Feld`}>
        <defs>
          <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="var(--drift)" /><rect width="3" height="8" fill="var(--ink)" /></pattern>
        </defs>
        {bars.map((b, i) => {
          const list = (byBar.get(b) ?? []).slice().sort((x, y) => x.k - y.k || x.vStart - y.vStart)
          const x = 4 + i * COL
          const hit = list.filter((n) => n.score.status === 'hit').length
          return (
            <g key={b}>
              {list.map((n, j) => {
                const y = base - (j + 1) * (BOX + 4)
                const st = n.score.status
                const common = { x: x + 6, y, width: COL - 12, height: BOX }
                if (st === 'hit') return <rect key={j} {...common} fill="var(--hit)" />
                if (st === 'near') return <rect key={j} {...common} fill="var(--near)" stroke="var(--ink)" strokeWidth="1" />
                if (st === 'octave') return <rect key={j} {...common} fill="var(--oct)" stroke="var(--ink)" strokeWidth="1" />
                if (st === 'wrong') return <rect key={j} {...common} fill="url(#hatch)" stroke="var(--ink)" strokeWidth="1" />
                return <rect key={j} {...common} fill="none" stroke="var(--grey)" strokeWidth="1.6" strokeDasharray="4 3" />
              })}
              <text x={x + COL / 2} y={base + 18} textAnchor="middle" fontFamily="var(--mono)" fontSize="13" fill="var(--ink)">{b}</text>
              <text x={x + COL / 2} y={base + 35} textAnchor="middle" fontFamily="var(--mono)" fontSize="12" fill="var(--grey)">{list.length ? Math.round((hit / list.length) * 100) : '–'}</text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/** Durchgänge je gedrucktem Takt: nur Takte, die mehrfach gespielt wurden. */
function Passes({ notes, seq }: { notes: ScoredNote[]; seq: number[] }) {
  const info = useMemo(() => passInfo(seq), [seq])
  const rows = new Map<number, Map<number, ScoredNote[]>>()
  for (const n of notes) {
    const pi = info[n.k]
    if (!pi || pi.times < 2) continue
    const m = rows.get(n.bar) ?? new Map<number, ScoredNote[]>()
    const l = m.get(pi.time) ?? []
    l.push(n)
    m.set(pi.time, l)
    rows.set(n.bar, m)
  }
  const bars = [...rows.keys()].sort((a, b) => a - b)
  if (!bars.length) return null
  return (
    <div className="block">
      <h3>Durchgänge einzeln</h3>
      <p className="small grey" style={{ marginBottom: 10 }}>Diese Takte wurden mehrfach gespielt (Wiederholung). Oben zählen sie zusammen, hier getrennt je Mal.</p>
      {bars.map((b) => {
        const m = rows.get(b) as Map<number, ScoredNote[]>
        const times = [...m.keys()].sort((x, y) => x - y)
        const ratio = (l: ScoredNote[]) => Math.round((l.filter((n) => n.score.status === 'hit').length / l.length) * 100)
        return (
          <details key={b} style={{ borderBottom: '1px solid var(--line)', padding: '8px 0' }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Takt {b} <span className="mono small grey" style={{ marginLeft: 8 }}>{times.map((t) => `${t}. Mal ${ratio(m.get(t) as ScoredNote[])} %`).join(' · ')}</span></summary>
            <table style={{ marginTop: 8 }}>
              <thead><tr><th>Mal</th><th>richtig</th><th>knapp</th><th>Oktave</th><th>falsch</th><th>verpasst</th></tr></thead>
              <tbody>
                {times.map((t) => {
                  const l = m.get(t) as ScoredNote[]
                  const c = (s: string) => l.filter((n) => n.score.status === s).length
                  return <tr key={t}><td>{t}.</td><td>{c('hit')}</td><td>{c('near')}</td><td>{c('octave')}</td><td>{c('wrong')}</td><td>{c('missed')}</td></tr>
                })}
              </tbody>
            </table>
          </details>
        )
      })}
    </div>
  )
}

export default function ResultScreen({ song, result, fromBar, toBar }: { song: SongData; result: ResultView; fromBar: number; toBar: number }) {
  const s = result.session
  const notes = result.analysis.notes
  const seq = result.seq
  const bpb = useMemo(() => practice.barLength, [])
  const ks = notes.map((n) => n.k)
  const kMin = ks.length ? Math.min(...ks) : practice.snap.k0
  const kMax = ks.length ? Math.max(...ks) : practice.snap.k1
  const win = 6
  const [from, setFrom] = useState(Math.max(0, kMin))
  const bars = [...new Set(seq.slice(kMin, kMax + 1))].sort((a, b) => a - b)
  const drifts = result.analysis.drift.segments.map((d) => ({ beat: d.startBeat, label: voiceName(song, d.toVoice) }))
  void bpb

  if (!s || !result.saved) {
    return (
      <section className="page">
        <div className="pagehead"><h1>Auswertung</h1></div>
        <p>{result.reason ?? 'Keine Auswertung.'}</p>
        <div className="actions"><button type="button" className="btn pri" onClick={() => practice.closeResult()}>Schließen</button></div>
      </section>
    )
  }
  const pct = result.hitRatio === null ? '–' : String(Math.round(result.hitRatio * 100))
  const driftCount = s.drift?.length ?? 0
  const driftVoices = [...new Set((s.drift ?? []).map((d) => voiceName(song, d.to_voice)))]
  const w = result.weakest
  // „nochmal“: schwächster Takt und seine Nachbarn im Bereich
  const again = w.length ? { a: Math.max(fromBar, Math.min(...w.map((x) => x.bar))), b: Math.min(toBar, Math.max(...w.map((x) => x.bar)) + (w.length === 1 ? 1 : 0)) } : null
  const counts = { hit: s.hit ?? 0, near: s.near ?? 0, octave: s.octave ?? 0, wrong: s.wrong ?? 0, missed: s.missed ?? 0 }
  const maxFrom = Math.max(0, kMax - win + 1)
  const wFrom = Math.min(from, maxFrom)
  const shown = Math.min(win, kMax - wFrom + 1)
  return (
    <section className="page" aria-labelledby="h-res">
      <div className="res-head">
        <div className="res-pct" aria-label={`Trefferquote ${pct} Prozent`}>{pct}<small>%</small></div>
        <div className="res-meta">
          <div>
            <span className="label">Auswertung · {dateTime(s.started_at)}</span>
            <h2 id="h-res">{song.title}, {fromBar === 1 && toBar === song.bars ? 'ganzes Lied' : `Takt ${fromBar} bis ${toBar}`}</h2>
          </div>
          <p>
            {counts.hit} von {s.notes_scored} Noten richtig{counts.near ? `, ${counts.near} knapp daneben` : ''} · {s.runs} {s.runs === 1 ? 'Durchlauf' : 'Durchläufe'}<br />
            Toleranz ±{s.tolerance_cents ?? 50} Cent · {s.stage ? `Stufe ${s.stage} · ` : ''}{Math.round(s.tempo_bpm)} bpm{driftCount ? ` · ${driftCount} Mal in ${driftVoices.length === 1 ? 'die Stimme ' : 'andere Stimmen '}${driftVoices.join(', ')} gerutscht` : ''}
          </p>
        </div>
      </div>
      {result.promotedTo !== undefined && <p className="promote" role="status"><b>Geschafft:</b> Toleranz jetzt ±{result.promotedTo} Cent.</p>}
      <div style={{ padding: '18px 0 0' }}>
        <span className="label">Jeder Takt, je Note ein Feld</span>
        <div style={{ marginTop: 10 }}><Chart notes={notes} bars={bars} /></div>
      </div>
      <div className="legend">
        <span className="it"><i className="sw hit" />richtig (±{s.tolerance_cents ?? 50} Cent) {counts.hit}</span>
        <span className="it"><i className="sw near" />knapp daneben {counts.near}</span>
        <span className="it"><i className="sw oct" />andere Oktave {counts.octave}</span>
        <span className="it"><i className="sw drift" />falsch oder fremde Stimme {counts.wrong}</span>
        <span className="it"><i className="sw miss" />nicht gesungen {counts.missed}</span>
        <span className="mono" style={{ marginLeft: 'auto', fontSize: 12 }}>Zahl unter dem Takt = Prozent richtig</span>
      </div>
      <div className="sec" style={{ marginTop: 12 }}>
        <span className="label">Takte in Noten: Spielfolge {wFrom + 1} bis {wFrom + shown}</span>
        <span className="row" style={{ gap: 8 }}>
          <span className="small grey">{driftCount ? `Abdriften: ${(s.drift ?? []).slice(0, 4).map((d) => `Takt ${d.bar} Schlag ${Math.floor(d.beat) + 1}`).join(', ')}, jeweils ${driftVoices.join('/')}` : 'Kein Abdriften erkannt.'}</span>
          <button type="button" className="btn small" disabled={wFrom <= 0} onClick={() => setFrom(Math.max(0, wFrom - win))}>Takte davor</button>
          <button type="button" className="btn small" disabled={wFrom >= maxFrom} onClick={() => setFrom(Math.min(maxFrom, wFrom + win))}>Takte danach</button>
        </span>
      </div>
      <div className="pr-static">
        <NotationView mode="static" lyricsAll={getSettings().lyricsAll} song={song} own={s.voice} showOthers seq={seq} fromK={wFrom} bars={Math.max(win, shown)} results={notes} drifts={drifts}
          range={{ k0: kMin, k1: kMax }} label={`Takte ${seq[wFrom]} bis ${seq[wFrom + shown - 1]} mit Markierungen`} />
      </div>
      <div className="actions">
        {again && <button type="button" className="btn pri" style={{ height: 56 }} onClick={() => { practice.closeResult(); practice.setRange(again.a, Math.max(again.a, again.b)) }}>
          {again.a === again.b ? `Takt ${again.a} nochmal` : `Takte ${again.a} bis ${again.b} nochmal`}
        </button>}
        <button type="button" className="btn" onClick={() => practice.closeResult()}>Schließen</button>
        <span className="small grey">
          {w.length ? `Schwächste Takte: ${w.map((x) => `${x.bar} (${percent(x.hit_ratio)}${x.drifts ? `, ${x.drifts}× Drift` : ''})`).join(', ')}` : 'Alle gesungenen Takte waren richtig.'}
          {' '}Die Sitzung ist gespeichert und wird mit TESS abgeglichen.
        </span>
      </div>
      <Passes notes={notes} seq={seq} />
    </section>
  )
}
