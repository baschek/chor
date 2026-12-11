// Mikrofon und Tonhöhenerkennung.
//
// Entscheidung AudioWorklet vs. AnalyserNode im requestAnimationFrame-Takt: Wir nehmen den AnalyserNode im rAF-Takt.
//  + läuft ohne eigenen Worklet-Modul-Build (kein zusätzlicher Skript-/Worker-Pfad unter der strengen CSP, einfacher Service-Worker-Cache),
//  + pitchy (McLeod) läuft auf dem Hauptthread mit ≈ 60 Auswertungen pro Sekunde, das reicht für Noten ab ca. 0,15 s,
//  + Fenster von 2048 Samples (≈ 43 ms bei 48 kHz) fasst für 70 Hz (Periode ≈ 14 ms) mehr als drei Perioden.
//  – Nachteil: Bei verdecktem Tab drosselt der Browser rAF; Üben läuft im sichtbaren Fenster, das ist hier unkritisch.
// Die Zeitstempel werden über `frameTime` (siehe pitch-track.ts) um Fenstermitte und Geräte-Latenzen korrigiert.
import { PitchDetector } from 'pitchy'
import type { PitchFrame } from '../scoring/pitch-track'
import { frameTime } from '../scoring/pitch-track'

export const WINDOW = 2048

export class Mic {
  private src: MediaStreamAudioSourceNode
  private analyser: AnalyserNode
  private buf = new Float32Array(WINDOW)
  private detector = PitchDetector.forFloat32Array(WINDOW)
  /** zusätzliche Verschiebung in Sekunden (Regler in den Einstellungen) */
  userOffset = 0

  private constructor(private ctx: AudioContext, private stream: MediaStream) {
    this.src = ctx.createMediaStreamSource(stream)
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = WINDOW
    this.analyser.smoothingTimeConstant = 0
    this.src.connect(this.analyser) // bewusst nicht mit dem Ausgang verbunden (Rückkopplung)
  }

  /** `echo`: Echo-Unterdrückung des Browsers (für Lautsprecher); sonst roh, damit der Gesang nicht verändert wird. */
  static async open(ctx: AudioContext, echo = false): Promise<Mic> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: echo, noiseSuppression: echo, autoGainControl: false },
    })
    return new Mic(ctx, stream)
  }

  /** Eine Auswertung des aktuellen Fensters; Zeit in AudioContext-Sekunden, latenzkorrigiert. */
  read(): { frame: PitchFrame; rms: number } {
    this.analyser.getFloatTimeDomainData(this.buf)
    let sum = 0
    for (const x of this.buf) sum += x * x
    const rms = Math.sqrt(sum / this.buf.length)
    const [hz, clarity] = this.detector.findPitch(this.buf, this.ctx.sampleRate)
    const t = frameTime({
      now: this.ctx.currentTime, windowSamples: WINDOW, sampleRate: this.ctx.sampleRate,
      inputLatency: this.ctx.baseLatency || 0, outputLatency: this.ctx.outputLatency || this.ctx.baseLatency || 0, userOffset: this.userOffset,
    })
    return { frame: { t, hz, clarity: rms < 0.004 ? 0 : clarity }, rms }
  }

  close() {
    this.src.disconnect()
    for (const t of this.stream.getTracks()) t.stop()
  }
}
