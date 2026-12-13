// Notenband als Canvas. Live (Üben): läuft am festen Lesekopf vorbei, liest die Position direkt aus dem Player (kein React-Rendern).
// Statisch (Auswertung, Liedprüfung): festes Taktfenster mit Ergebnissen oder Markierung.
import { useEffect, useRef, useState } from 'react'
import type { FeedbackMode, SongData } from '../data/types'
import { layoutFor } from '../notation/layout'
import { canvasMeasure, computeGeometry, draw, makeHatch, readPalette, type DrawState, type Geometry, type Palette, type ResultMark } from '../notation/render'
import { breakLines, type Line, type Spacer } from '../notation/spacing'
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
type Props = (LiveProps | StaticProps) & { song: SongData; own: string; showOthers: boolean; label: string; /** Liedtext auch unter den anderen Stimmen */ lyricsAll?: boolean }

const lineCache = new WeakMap<Spacer, { key: string; lines: Line[] }>()
function linesFor(space: Spacer, k0: number, k1: number, avail: number): Line[] {
  const key = `${k0}|${k1}|${Math.round(avail)}`
  const hit = lineCache.get(space)
  if (hit && hit.key === key) return hit.lines
  const lines = breakLines(space, k0, k1, avail)
  lineCache.set(space, { key, lines })
  return lines
}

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
      let line = p.mode === 'live' && p.view === 'line'
      const base = { showOthers: p.showOthers, seq: p.seq, lyricsAll: !!p.lyricsAll, measure: canvasMeasure(ctx), measureKey: fontsOk ? 'fonts' : 'fallback' }
      let lineGeo: Geometry | null = null
      let preview = false
      if (line) {
        // Zeilenansicht: andere Stimmen klein; die Zeile (und wenn Platz ist, die nächste) passt ohne Scrollen auf den Bildschirm
        const docTop = box.getBoundingClientRect().top + window.scrollY
        const availH = Math.max(240, window.innerHeight - docTop - 8)
        let geo = computeGeometry(layout, p.own, w, { ...base, tight: true, fitBars: 4 })
        if (geo.height > availH) geo = computeGeometry(layout, p.own, w, { ...base, tight: true, fitBars: 4, spOwn: w < 760 ? 8 : 11 })
        // ein einzelner Takt, der mit Text viel breiter wäre als das Fenster (Handy), würde gestaucht und Silben überlappen: dann Laufband
        if (p.mode === 'live' && linesFor(geo.space, p.k0, p.k1, w - geo.leftW - 16).some((l) => l.scale < 0.95)) line = false
        else { preview = geo.height * 2 <= availH; lineGeo = geo }
      }
      let geo: Geometry = lineGeo ?? computeGeometry(layout, p.own, w, { ...base, fitBars: p.mode === 'static' ? p.bars : undefined })
      // statisch: passen die Takte (mit Text) nicht in die Breite (Handy), wird die Fläche breiter und der Rahmen scrollt, statt Silben zu stauchen
      let cw = w
      if (p.mode === 'static') {
        const chrome = geo.leftW + geo.barPad + 24
        const natural = geo.space.width(p.fromK, p.fromK + p.bars)
        if (natural > (w - chrome) / 0.95) { cw = Math.ceil(chrome + natural); geo = { ...geo, width: cw } }
      }
      const totalH = line && preview ? geo.height * 2 : geo.height
      const dpr = window.devicePixelRatio || 1
      if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(totalH * dpr)) {
        cv.width = Math.round(cw * dpr); cv.height = Math.round(totalH * dpr)
        cv.style.height = `${totalH}px`
        cv.style.width = cw > w ? `${cw}px` : ''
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
        const natural = geo.space.width(p.fromK, p.fromK + p.bars)
        st = {
          geo, pal, layout, song: p.song, seq: p.seq, startBeat, anchorX, showLesekopf: false, hatch, scale: natural > 0 ? (cw - geo.leftW - geo.barPad - 24) / natural : 1,
          range: p.range ? { from: p.range.k0 * bpb, to: (p.range.k1 + 1) * bpb } : undefined,
          results: p.results ? resultMap(p.results) : undefined,
          drifts: p.drifts,
          mark: p.mark ? { fromBeat: p.mark.fromK * bpb, toBeat: (p.mark.toK + 1) * bpb, voice: '' } : undefined,
        }
      }
      if (line && p.mode === 'live') {
        const anchorX = geo.leftW + geo.barPad
        const lines = linesFor(geo.space, p.k0, p.k1, w - geo.leftW - 16)
        const kNow = Math.max(p.k0, Math.min(p.k1, Math.floor(st.startBeat / bpb + 1e-9)))
        const li = Math.max(0, lines.findIndex((l) => kNow < l.kTo))
        const cur = lines[li]
        const cursor = Math.max(p.k0 * bpb, Math.min((p.k1 + 1) * bpb, st.startBeat))
        // rechts nach dem letzten Takt der Zeile abdecken, sonst lugt der nächste Takt hinein
        const endOf = (l: Line) => Math.ceil(anchorX + geo.space.width(l.kFrom, l.kTo) * l.scale - geo.barPad) + 2 // Schlussstrich der Zeile bleibt sichtbar
        const cover = (l: Line) => { const endX = endOf(l); if (endX < w) { ctx.fillStyle = pal.bg; ctx.fillRect(endX, 0, w - endX, geo.height) } }
        draw(ctx, { ...st, startBeat: cur.kFrom * bpb, anchorX, scale: cur.scale, showLesekopf: false, cursorBeat: cursor })
        cover(cur)
        const next = lines[li + 1]
        if (preview && next) { // nächste Zeile schon sichtbar, etwas blasser
          ctx.save()
          ctx.translate(0, geo.height)
          draw(ctx, { ...st, startBeat: next.kFrom * bpb, anchorX, scale: next.scale, showLesekopf: false, sung: undefined, countIn: null })
          cover(next)
          ctx.fillStyle = pal.bg; ctx.globalAlpha = 0.45; ctx.fillRect(geo.leftW, 0, w - geo.leftW, geo.height); ctx.globalAlpha = 1
          ctx.restore()
        } else if (preview) { ctx.fillStyle = pal.bg; ctx.fillRect(0, geo.height, w, geo.height) }
      } else {
        draw(ctx, st)
        if (p.mode === 'static') { // der Takt nach dem Fenster darf nicht rechts hineinlugen
          const endX = Math.ceil(st.anchorX + geo.space.width(p.fromK, p.fromK + p.bars) * (st.scale ?? 1) - geo.barPad) + 2
          if (endX < cw) { ctx.fillStyle = pal.bg; ctx.fillRect(endX, 0, cw - endX, geo.height) }
        }
      }
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); mq.removeEventListener('change', onMq) }
  }, [fontsOk])

  return (
    <div ref={wrap} className="notation" style={props.mode === 'static' ? { overflowX: 'auto' } : undefined}>
      <canvas ref={canvas} role="img" aria-label={props.label} />
    </div>
  )
}
