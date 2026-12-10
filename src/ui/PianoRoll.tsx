// Notenansicht (Canvas): Soll-Noten der eigenen Stimme als Balken, andere Stimmen blass, gesungene Linie, Ampel, Taktnummern,
// Studierbuchstaben, Akkordsymbole, Cursor. Zeichnet im rAF-Takt aus den Live-Daten des Übe-Objekts, ohne React-Rendern.
import { useEffect, useRef } from 'react'
import type { FeedbackMode, SongData } from '../data/types'
import { beatsPerBar, buildVoiceNotes, midiName, type TNote } from '../music/timeline'
import { practice } from '../session/practice'
import { segBeat, segCtx, type RunSegment, type ScoredNote } from '../scoring/analyze'
import { pitchAxis, visibleBars } from './rollmath'

interface Props {
  song: SongData
  voice: string
  fromBar: number
  toBar: number
  showOthers: boolean
  running: boolean
  feedback: FeedbackMode
  result: { notes: ScoredNote[]; segments: RunSegment[] } | null
}

const css = (el: HTMLElement) => {
  const s = getComputedStyle(el)
  const g = (n: string) => s.getPropertyValue(n).trim()
  return {
    bg: g('--roll-bg'), grid: g('--roll-grid'), text: g('--text'), muted: g('--muted'), accent: g('--accent'),
    ok: g('--ok'), warn: g('--warn'), bad: g('--bad'), miss: g('--miss'), line: g('--line-sung'), cursor: g('--cursor'),
    others: [g('--v1'), g('--v2'), g('--v3'), g('--v4'), g('--v5')],
  }
}

export default function PianoRoll(props: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef(props)
  useEffect(() => { propsRef.current = props })

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const cx = canvas.getContext('2d')
    if (!cx) return
    let raf = 0
    let colors = css(canvas)
    let frameNo = 0
    let last = 0
    const vnCache = new WeakMap<SongData, Record<string, TNote[]>>()

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw)
      const p = propsRef.current
      if (!p.running && now - last < 120) return // im Ruhezustand sparsam
      last = now
      if (frameNo++ % 60 === 0) colors = css(canvas)
      const dpr = window.devicePixelRatio || 1
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr) }
      cx.setTransform(dpr, 0, 0, dpr, 0, 0)
      cx.fillStyle = colors.bg
      cx.fillRect(0, 0, w, h)

      let vn = vnCache.get(p.song)
      if (!vn) { vn = buildVoiceNotes(p.song); vnCache.set(p.song, vn) }
      const bpb = beatsPerBar(p.song.time_signature)
      const player = practice.player
      const playing = p.running && !!player?.playing
      const curBeat = playing ? (player as NonNullable<typeof player>).currentBeat : null
      const curBar = curBeat !== null && curBeat >= 0 ? Math.floor(curBeat / bpb) + 1 : null
      const vis = visibleBars(p.fromBar, p.toBar, curBar)
      const b0 = (vis.from - 1) * bpb
      const b1 = vis.to * bpb
      const top = 40
      const left = 36
      const pw = w - left - 8
      const ph = h - top - 6
      const X = (beat: number) => left + ((beat - b0) / (b1 - b0)) * pw
      const own = vn[p.voice] ?? []
      const others = p.song.voices.filter((v) => v.id !== p.voice)
      const ax = pitchAxis([own, ...(p.showOthers ? others.map((v) => vn[v.id] ?? []) : [])], b0, b1)
      const Y = (m: number) => top + ph - ((m - ax.min) / (ax.max - ax.min)) * ph
      const rowH = ph / (ax.max - ax.min)

      // Raster: Halbton-Zeilen (C beschriftet), Taktlinien, Schläge
      cx.font = '11px system-ui, sans-serif'
      cx.textBaseline = 'middle'
      for (let m = Math.ceil(ax.min); m <= Math.floor(ax.max); m++) {
        if (m % 12 === 0 || m % 12 === 7) {
          cx.strokeStyle = colors.grid; cx.lineWidth = 1
          cx.beginPath(); cx.moveTo(left, Y(m)); cx.lineTo(left + pw, Y(m)); cx.stroke()
          cx.fillStyle = colors.muted; cx.textAlign = 'right'
          cx.fillText(midiName(m), left - 4, Y(m))
        }
      }
      cx.textBaseline = 'alphabetic'
      for (let b = b0; b <= b1 + 1e-6; b += 1) {
        const bar = Math.abs(b % bpb) < 1e-6
        cx.strokeStyle = colors.grid; cx.lineWidth = bar ? 2 : 1
        cx.globalAlpha = bar ? 1 : 0.4
        cx.beginPath(); cx.moveTo(X(b), top - 6); cx.lineTo(X(b), top + ph); cx.stroke()
        cx.globalAlpha = 1
      }
      // Kopf: Taktnummern, Studierbuchstaben, Akkorde
      cx.textAlign = 'left'
      for (let bar = vis.from; bar <= vis.to; bar++) {
        const x = X((bar - 1) * bpb)
        cx.fillStyle = colors.muted; cx.font = '11px system-ui, sans-serif'
        cx.fillText(String(bar), x + 3, 12)
        const sec = p.song.sections?.find((s) => s.bar === bar)
        if (sec) { cx.fillStyle = colors.accent; cx.font = 'bold 13px system-ui, sans-serif'; cx.fillText(`[${sec.mark}]`, x + 26, 13) }
      }
      cx.font = '12px system-ui, sans-serif'
      cx.fillStyle = colors.text
      for (const c of p.song.chords ?? []) {
        const at = (c.bar - 1) * bpb + c.beat
        if (at >= b0 - 1e-6 && at < b1) cx.fillText(c.symbol, X(at) + 3, 32)
      }

      // andere Stimmen blass
      if (p.showOthers) {
        others.forEach((v, i) => {
          cx.fillStyle = colors.others[i % colors.others.length]
          cx.globalAlpha = 0.28
          for (const n of vn[v.id] ?? []) {
            if (n.midi === null || n.start + n.dur <= b0 || n.start >= b1) continue
            cx.fillRect(X(n.start), Y(n.midi + 0.5), Math.max(2, X(n.start + n.dur) - X(n.start) - 1), Math.max(3, rowH))
          }
          cx.globalAlpha = 1
        })
      }

      // Ergebnisse (live aus dem Übe-Objekt oder aus dem Ergebnis)
      const scored: ScoredNote[] = p.result ? p.result.notes : practice.analysis?.notes ?? []
      const showColors = p.result !== null || p.feedback !== 'summary_only'
      const key = (n: TNote) => `${n.start}|${n.midi}`
      const statusOf = new Map<string, ScoredNote>()
      if (showColors) for (const s of scored) statusOf.set(key(s.note), s) // bei Schleifen gewinnt der letzte Durchlauf
      const colorOf = (s: ScoredNote | undefined) => {
        if (!s) return null
        return s.score.status === 'hit' ? colors.ok : s.score.status === 'octave' ? colors.warn : s.score.status === 'wrong' ? colors.bad : colors.miss
      }
      // eigene Soll-Noten
      for (const n of own) {
        if (n.midi === null || n.start + n.dur <= b0 || n.start >= b1) continue
        const x = X(n.start)
        const wd = Math.max(3, X(n.start + n.dur) - x - 1)
        const y = Y(n.midi + 0.5)
        const bh = Math.max(8, rowH)
        const col = colorOf(statusOf.get(key(n)))
        if (col) { cx.fillStyle = col; cx.fillRect(x, y, wd, bh) }
        else { cx.fillStyle = colors.accent; cx.globalAlpha = 0.18; cx.fillRect(x, y, wd, bh); cx.globalAlpha = 1 }
        cx.strokeStyle = col ?? colors.accent; cx.lineWidth = 2
        cx.strokeRect(x + 0.5, y + 0.5, wd - 1, bh - 1)
        if (n.uncertain) { cx.fillStyle = colors.text; cx.fillText('?', x + 3, y + bh - 3) }
      }

      // gesungene Linie (nur live, nur mit laufender Aufnahme)
      const segs = player?.segments ?? []
      if (p.feedback === 'live' && playing && practice.snap.micState === 'on' && segs.length) {
        const frames = practice.frames
        cx.strokeStyle = colors.line; cx.lineWidth = 2.5; cx.lineJoin = 'round'
        cx.beginPath()
        let pen = false
        let prevT = -1
        for (let i = Math.max(0, frames.length - 600); i < frames.length; i++) {
          const f = frames[i]
          const seg = [...segs].reverse().find((s) => f.t >= s.ctxStart - 0.05 && f.t <= segCtx(s, s.beatEnd) + 0.05)
          if (!seg) { pen = false; continue }
          const bt = segBeat(seg, f.t)
          if (bt < b0 || bt > b1) { pen = false; continue }
          const x = X(bt)
          const y = Y(f.midi + 0.5)
          if (!pen || f.t - prevT > 0.1) { cx.moveTo(x, y); pen = true } else cx.lineTo(x, y)
          prevT = f.t
        }
        cx.stroke()
      }

      // Cursor
      if (curBeat !== null) {
        if (curBeat >= b0 && curBeat <= b1) {
          cx.strokeStyle = colors.cursor; cx.lineWidth = 2
          cx.beginPath(); cx.moveTo(X(curBeat), top - 6); cx.lineTo(X(curBeat), top + ph); cx.stroke()
        }
        if (practice.snap.countingIn) {
          const s = player as NonNullable<typeof player>
          const n = Math.max(1, Math.ceil(s.range.from - curBeat))
          cx.fillStyle = colors.text; cx.font = 'bold 28px system-ui, sans-serif'; cx.textAlign = 'center'
          cx.fillText(`Einzählen … ${n}`, left + pw / 2, top + ph / 2)
        }
      }
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])

  return <canvas ref={ref} className="roll" role="img" aria-label={`Notenansicht der Stimme ${props.voice}, Takte ${props.fromBar} bis ${props.toBar}`} />
}
