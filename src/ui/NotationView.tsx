// Notenband als Canvas. Live (Üben): läuft am festen Lesekopf vorbei, liest die Position direkt aus dem Player (kein React-Rendern).
// Statisch (Auswertung, Liedprüfung): festes Taktfenster mit Ergebnissen oder Markierung.
import { useEffect, useRef, useState } from 'react'
import type { FeedbackMode, SongData } from '../data/types'
import { layoutFor } from '../notation/layout'
import { computeGeometry, draw, lineBarsFor, makeHatch, readPalette, type DrawState, type Palette, type ResultMark } from '../notation/render'
import { practice } from '../session/practice'
import { segBeat, segCtx, type ScoredNote } from '../scoring/analyze'

/** Ergebnisse je Folgetakt und Note (bei Schleifen gewinnt der letzte Durchlauf). */
export function resultMap(notes: ScoredNote[] | undefined | null): Map<string, ResultMark> {
  const m = new Map<string, ResultMark>()
  for (const s of notes ?? []) m.set(`${s.k}|${s.note.start}|${s.note.midi}`, { status: s.score.status, sungMidi: s.score.sungMidi })
  return m
}

export interface LiveProps {
  mode: 'live'
  /** Spielfolge der Fassung und Übungsbereich darin (Folge-Indizes, einschließlich) */
  seq: number[]
  k0: number
  k1: number
  running: boolean
  feedback: FeedbackMode
  /** Lesansicht: Zeile (stehende Zeile, Cursor, danach umblättern) oder Laufband */
  view?: 'line' | 'scroll'
}
export interface StaticProps {
  mode: 'static'
  seq: number[]
  /** erster sichtbarer Folgetakt und Zahl der Takte im Fenster */
  fromK: number
  bars: number
  results?: ScoredNote[] | null
  /** Abdriften an Folge-Schlägen */
  drifts?: { beat: number; label: string }[]
  mark?: { fromK: number; toK: number }
  /** Übungsbereich (Folge-Indizes), außerhalb abgedunkelt */
  range?: { k0: number; k1: number }
}
type Props = (LiveProps | StaticProps) & { song: SongData; own: string; showOthers: boolean; label: string }

const FONTS = ['20px Bravura', "600 14px 'Archivo Variable'", "500 12px 'Martian Mono'"]

export default function NotationView(props: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef(props)
  const [fontsOk, setFontsOk] = useState(false)
  const dirty = useRef(true)
  useEffect(() => { propsRef.current = props; dirty.current = true })
  useEffect(() => {
    let alive = true
    void Promise.all(FONTS.map((f) => document.fonts.load(f, 'A').catch(() => null))).then(() => { if (alive) { setFontsOk(true); dirty.current = true } })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const cv = canvas.current
    const box = wrap.current
    if (!cv || !box) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    let raf = 0
    let pal: Palette = readPalette(box)
    let hatch: CanvasPattern | null = null
    let frame = 0
    let last = 0
    let resMapFor: unknown = null
    let resMap = new Map<string, ResultMark>()
    const ro = new ResizeObserver(() => { dirty.current = true })
    ro.observe(box)
    const mo = new MutationObserver(() => { pal = readPalette(box); hatch = null; dirty.current = true })
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onMq = () => { pal = readPalette(box); hatch = null; dirty.current = true }
    mq.addEventListener('change', onMq)

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      const p = propsRef.current
      const live = p.mode === 'live'
      const running = live && p.running && !!practice.player?.playing
      if (!running && !dirty.current && now - last < 250) return
      last = now
      dirty.current = false
      if (frame++ % 120 === 0) { pal = readPalette(box); hatch = null }
      const w = Math.max(280, Math.floor(box.clientWidth))
      const layout = layoutFor(p.song)
      const bpb = layout.bpb
      const line = p.mode === 'live' && p.view === 'line'
      const lineBars = lineBarsFor(w)
      const geo = computeGeometry(layout, p.own, w, { showOthers: p.showOthers, fitBars: p.mode === 'static' ? p.bars : line ? lineBars : undefined })
      const totalH = line ? geo.height * 2 : geo.height
      const dpr = window.devicePixelRatio || 1
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(totalH * dpr)) {
        cv.width = Math.round(w * dpr); cv.height = Math.round(totalH * dpr)
        cv.style.height = `${totalH}px`
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      if (!hatch) hatch = makeHatch(ctx, pal)
      let st: DrawState
      if (p.mode === 'live') {
        const player = practice.player
        const playing = running && player
        const startBeat = p.k0 * bpb
        const cur = playing ? (player as NonNullable<typeof player>).currentBeat : startBeat
        const anchorX = geo.leftW + Math.round((w - geo.leftW) * 0.36)
        const analysis = practice.analysis
        if (resMapFor !== analysis) { resMapFor = analysis; resMap = resultMap(analysis?.notes) }
        const showRes = p.feedback !== 'summary_only'
        let sung: { beat: number; midi: number; brk?: boolean }[] | undefined
        const segs = player?.segments ?? []
        if (playing && p.feedback === 'live' && practice.snap.micState === 'on' && segs.length) {
          sung = []
          const frames = practice.lineFrames
          for (let i = 0; i < frames.length; i++) {
            const f = frames[i]
            let seg = null
            for (let k = segs.length - 1; k >= 0; k--) if (f.t >= segs[k].ctxStart - 0.05 && f.t <= segCtx(segs[k], segs[k].beatEnd) + 0.05) { seg = segs[k]; break }
            if (seg) sung.push({ beat: segBeat(seg, f.t), midi: f.midi, brk: f.brk })
          }
        }
        const counting = playing && practice.snap.countingIn
        st = {
          geo, pal, layout, song: p.song, seq: p.seq, startBeat: cur, anchorX, showLesekopf: true, hatch,
          range: { from: p.k0 * bpb, to: (p.k1 + 1) * bpb },
          results: showRes ? resMap : undefined, sung,
          countIn: counting ? `Einzählen … ${Math.max(1, Math.ceil(startBeat - cur))}` : null,
        }
      } else {
        const startBeat = p.fromK * bpb
        const anchorX = geo.leftW + geo.barPad
        st = {
          geo, pal, layout, song: p.song, seq: p.seq, startBeat, anchorX, showLesekopf: false, hatch,
          range: p.range ? { from: p.range.k0 * bpb, to: (p.range.k1 + 1) * bpb } : undefined,
          results: p.results ? resultMap(p.results) : undefined,
          drifts: p.drifts,
          mark: p.mark ? { fromBeat: p.mark.fromK * bpb, toBeat: (p.mark.toK + 1) * bpb, voice: '' } : undefined,
        }
      }
      if (line && p.mode === 'live') {
        const bars = lineBars
        const kNow = Math.max(p.k0, Math.min(p.k1, Math.floor(st.startBeat / bpb + 1e-9)))
        const first = p.k0 + Math.floor((kNow - p.k0) / bars) * bars
        const cursor = Math.max(p.k0 * bpb, Math.min((p.k1 + 1) * bpb, st.startBeat))
        const anchorX = geo.leftW + geo.barPad
        // rechts nach dem letzten Takt der Zeile abdecken, sonst lugt der nächste Takt hinein
        const endX = Math.ceil(anchorX + bars * bpb * geo.ppb - geo.barPad) + 2 // Schlussstrich der Zeile bleibt sichtbar
        const cover = (y: number) => { if (endX < w) { ctx.fillStyle = pal.bg; ctx.fillRect(endX, y, w - endX, geo.height) } }
        draw(ctx, { ...st, startBeat: first * bpb, anchorX, showLesekopf: false, cursorBeat: cursor })
        cover(0)
        if (first + bars < p.seq.length) { // nächste Zeile schon sichtbar, etwas blasser
          ctx.save()
          ctx.translate(0, geo.height)
          draw(ctx, { ...st, startBeat: (first + bars) * bpb, anchorX, showLesekopf: false, sung: undefined, countIn: null })
          cover(0)
          ctx.fillStyle = pal.bg; ctx.globalAlpha = 0.45; ctx.fillRect(geo.leftW, 0, w - geo.leftW, geo.height); ctx.globalAlpha = 1
          ctx.restore()
        } else { ctx.fillStyle = pal.bg; ctx.fillRect(0, geo.height, w, geo.height) }
      } else draw(ctx, st)
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); mq.removeEventListener('change', onMq) }
  }, [fontsOk])

  return (
    <div ref={wrap} className="notation">
      <canvas ref={canvas} role="img" aria-label={props.label} />
    </div>
  )
}
