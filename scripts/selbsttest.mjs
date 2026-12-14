// Selbsttest: startet die App im Demo-Modus, klickt sich durch alle Ansichten und speichert Screenshots in selbsttest/.
// Gedacht für Claude (und jeden, der Layoutfehler sehen will), ohne echte Lieder: nur die Demo-Übung und eine selbst geschriebene
// Silbenübung mit schnellen Noten. Aufruf: npm run selbsttest  (optional: SELBSTTEST_SIZES="1900x900,390x844")
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRequire } from 'node:module'

// Playwright wird nicht mit installiert (groß); vorhanden in Claudes Umgebung, sonst: npx playwright install chromium && npm i -D playwright
let chromium
try { ({ chromium } = createRequire(import.meta.url)('playwright')) } catch { console.error('Playwright fehlt: npm i -D playwright && npx playwright install chromium'); process.exit(1) }

const PORT = 5199
const OUT = new URL('../selbsttest/', import.meta.url).pathname
const SIZES = (process.env.SELBSTTEST_SIZES ?? '1900x900,1280x800,390x844').split(',').map((s) => s.split('x').map(Number))

// Selbst geschriebene Übung (kein echtes Lied): schnelle Sechzehntel mit Text, Sopran im gleichen Rhythmus ohne Text.
function silbenUebung() {
  const words = [
    ['Wir', 'lau-', 'fen', 'schnell', 'durch', 'vie-', 'le', 'klei-', 'ne'],
    ['Sil-', 'ben', 'hin', 'und', 'her', 'und', 'im-', 'mer', 'wei-'],
    ['ter', 'bis', 'zum', 'En-', 'de', 'die-', 'ser', 'Ü-', 'bung'],
    ['und', 'dann', 'ist', 'Ruh.'],
  ]
  // je Takt: neun Noten (sieben Sechzehntel, zwei Achtel, eine Halbe) bzw. vier Viertel
  const fast = [[0, 0.25], [0.25, 0.25], [0.5, 0.25], [0.75, 0.25], [1, 0.25], [1.25, 0.25], [1.5, 0.25], [1.75, 0.25], [2, 2]]
  const slow = [[0, 1], [1, 1], [2, 1], [3, 1]]
  const bass = [48, 50, 52, 53, 55, 53, 52, 50, 48]
  const notes = { S: [], B: [] }
  words.forEach((w, bi) => {
    const bar = bi + 1
    const rh = w.length === 9 ? fast : slow
    rh.forEach(([beat, dur], i) => {
      const midi = bass[i % bass.length] + (bi % 2 ? 2 : 0)
      notes.B.push({ bar, beat, dur, midi, lyric: w[i], lyrics: [w[i]] })
      notes.S.push({ bar, beat, dur, midi: midi + 12 })
    })
  })
  return {
    title: 'Silbenübung (Selbsttest)', composer: 'Selbsttest', time_signature: '4/4', tempo_bpm: 70, bars: 4, my_voice: 'B',
    voices: [{ id: 'S', name: 'Sopran', clef: 'treble', melody: true }, { id: 'B', name: 'Bass', clef: 'bass' }],
    chords: [], notes, review_state: 'entwurf',
  }
}

const sleepMs = (ms) => sleep(ms)
const T0 = Date.now()
const GESAMT_MS = 170_000 // harte Obergrenze für den ganzen Lauf
const log = (m) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`)

async function main() {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
  // eigene Prozessgruppe, damit Vite samt npx-Kindprozessen sicher beendet wird
  const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, VITE_TESS_URL: '' } })
  const stopVite = () => { try { process.kill(-vite.pid, 'SIGKILL') } catch { /* schon beendet */ } }
  process.on('exit', stopVite)
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopVite(); process.exit(1) })
  const watchdog = setTimeout(() => { console.error('Gesamtzeit überschritten, Abbruch.'); stopVite(); process.exit(2) }, GESAMT_MS + 15_000)
  let ready = false
  vite.stdout.on('data', (d) => { if (/Local:/.test(String(d))) ready = true })
  vite.on('exit', () => { ready = ready || false })
  for (let i = 0; i < 150 && !ready; i++) await sleep(100)
  if (!ready) { stopVite(); throw new Error('Vite startet nicht') }
  log('Vite läuft')
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  const errors = []
  const shots = []
  const failed = []
  try {
    for (const [w, h] of SIZES) {
      if (Date.now() - T0 > GESAMT_MS) { log(`Zeitlimit erreicht, ${w}x${h} übersprungen`); failed.push(`${w}x${h}: übersprungen (Zeit)`); continue }
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, permissions: ['microphone'] })
      // künstliches Mikrofon: Sinuston wie ein gesungener Basston (C3), damit die Auswertung etwas zu zeigen hat
      await ctx.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => {
          const ac = new AudioContext()
          const osc = ac.createOscillator(); osc.frequency.value = 130.81
          const g = ac.createGain(); g.gain.value = 0.4
          const dest = ac.createMediaStreamDestination()
          osc.connect(g); g.connect(dest); osc.start()
          return dest.stream
        }
      })
      const page = await ctx.newPage()
      page.setDefaultTimeout(8000)
      page.setDefaultNavigationTimeout(15000)
      page.on('console', (m) => {  if (m.type() === 'error') errors.push(`${w}x${h}: ${m.text()}`) })
      page.on('pageerror', (e) => errors.push(`${w}x${h}: ${e.message}`))
      // Ein Schritt: Fehler werden gemeldet, der Lauf geht weiter.
      const step = async (name, fn) => {
        if (Date.now() - T0 > GESAMT_MS) { failed.push(`${w}x${h} ${name}: Zeitlimit`); return false }
        try { await fn(); log(`${w}x${h} ${name}: ok`); return true }
        catch (e) { const msg = String(e.message ?? e).split('\n')[0]; failed.push(`${w}x${h} ${name}: ${msg}`); log(`${w}x${h} ${name}: FEHLER ${msg}`); return false }
      }
      const shot = async (name) => { const f = `${OUT}${w}x${h}-${name}.png`; await page.waitForTimeout(300); await page.screenshot({ path: f }); shots.push(f) }
      const tab = (label) => page.locator('nav button', { hasText: label }).click()
      const settings = (p) => page.evaluate((p) => { const k = 'chor.settings'; const s = JSON.parse(localStorage.getItem(k) ?? '{}'); localStorage.setItem(k, JSON.stringify({ ...s, ...p })) }, p)
      const reload = async () => { await page.reload(); await page.locator('.brand').waitFor() }
      const open = async (title) => {
        await tab('Lieder')
        const row = page.locator('li.songrow', { hasText: title }).first()
        await row.locator('button', { hasText: 'Üben' }).click()
        await page.locator('.notation, canvas').first().waitFor()
        // Kopfhörer-Dialog, falls er trotzdem erscheint
        const ok = page.getByRole('button', { name: /Verstanden/ })
        if (await ok.isVisible().catch(() => false)) await ok.click()
        await page.waitForTimeout(600)
      }

      if (!await step('start', async () => { await page.goto(`http://localhost:${PORT}/`); await page.locator('.brand').waitFor() })) { await ctx.close(); continue }
      await step('Silbenübung anlegen', async () => {
        await page.evaluate((song) => {
          const st = JSON.parse(localStorage.getItem('chor-demo-server'))
          if (st.docs.some((d) => d.id === 'selbsttest-silben')) return
          st.rev += 1
          st.docs.push({ id: 'selbsttest-silben', entity: 'song', rev: st.rev, updated_at: new Date().toISOString(), deleted: false, origin: 'import', data: song })
          localStorage.setItem('chor-demo-server', JSON.stringify(st))
        }, silbenUebung())
        await settings({ headphonesAck: true, view: 'scroll', lyricsAll: false })
        await reload()
        await page.locator('li.songrow', { hasText: 'Silbenübung' }).first().waitFor()
      })
      await step('01-lieder', async () => { await tab('Lieder'); await shot('01-lieder') })
      await step('02-laufband-silben', async () => { await open('Silbenübung'); await shot('02-ueben-laufband-silben') })
      await step('03-zeile-silben', async () => { await settings({ view: 'line' }); await reload(); await open('Silbenübung'); await shot('03-ueben-zeile-silben') })
      await step('04-text-alle', async () => { await settings({ lyricsAll: true }); await reload(); await open('Silbenübung'); await shot('04-ueben-zeile-text-alle') })

      let demoTitle = null
      await step('Demo-Titel', async () => { demoTitle = await page.evaluate(() => JSON.parse(localStorage.getItem('chor-demo-server')).docs.find((d) => d.entity === 'song' && d.id !== 'selbsttest-silben')?.data.title); if (!demoTitle) throw new Error('keine Demo-Übung') })
      if (demoTitle) {
        await step('05-zeile-demo', async () => { await open(demoTitle); await shot('05-ueben-zeile-demo') })
        await step('05b-cursor-tempo', async () => {
          // Zeilenansicht läuft: Cursor-x (längste dunkle Spalte im Canvas) in festem Zeitabstand messen; die Geschwindigkeit muss konstant sein
          await page.locator('main').click({ position: { x: 5, y: 5 } }).catch(() => {})
          await page.keyboard.press('Space')
          const samples = []
          for (let i = 0; i < 18; i++) {
            const m = await page.evaluate(() => {
              const cv = document.querySelector('.notation canvas'); const c = cv.getContext('2d')
              const h = cv.height, w = cv.width
              const img = c.getImageData(0, 0, w, h).data
              const cols = new Array(w).fill(0)
              for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; if (img[o] + img[o + 1] + img[o + 2] < 120) cols[x]++ }
              const mx = Math.max(...cols)
              const xs = cols.map((n, x) => (n >= mx * 0.95 ? x : -1)).filter((x) => x >= 0)
              return { t: performance.now(), x: xs.reduce((a, b) => a + b, 0) / xs.length, run: mx }
            })
            samples.push(m)
            await page.waitForTimeout(250)
          }
          await page.keyboard.press('Space')
          const v = []
          for (let i = 1; i < samples.length; i++) { const dx = samples[i].x - samples[i - 1].x; if (dx > 2 && dx < 400) v.push(dx / ((samples[i].t - samples[i - 1].t) / 1000)) }
          v.shift() // das erste Intervall enthält den Start (Einzählen endet irgendwo darin)
          log(`Cursor-Geschwindigkeit px/s (${w}x${h}): ${v.map((x) => x.toFixed(0)).join(' ')}`)
          if (v.length >= 2) {
            const ratio = Math.max(...v) / Math.min(...v)
            log(`  größter/kleinster Wert: ${ratio.toFixed(2)}`)
            if (ratio > 1.25) throw new Error(`Cursor nicht gleichmäßig (Verhältnis ${ratio.toFixed(2)})`)
          } else log('  zu wenige Messwerte (Wiedergabe lief nicht?)')
        })
        await step('06-laufband-demo', async () => { await settings({ view: 'scroll', lyricsAll: false }); await reload(); await open(demoTitle); await shot('06-ueben-laufband-demo') })
        await step('07-durchlauf', async () => { await page.locator('main').click({ position: { x: 5, y: 5 } }).catch(() => {}); await page.keyboard.press('Space'); await page.waitForTimeout(7000); await shot('07-ueben-laeuft') })
        await step('08-auswertung', async () => { await page.keyboard.press('Space'); await page.waitForTimeout(1200); await shot('08-auswertung') })
        await step('09-pruefen', async () => {
          await reload(); await tab('Lieder')
          await page.locator('li.songrow', { hasText: demoTitle }).first().locator('button', { hasText: 'Prüfen' }).click()
          await page.waitForTimeout(500); await shot('09-pruefen')
        })
      }
      await step('10-verlauf', async () => { await tab('Verlauf'); await shot('10-verlauf') })
      await step('11-einstellungen', async () => { await tab('Einstellungen'); await shot('11-einstellungen') })
      await ctx.close().catch(() => {})
    }
  } finally {
    clearTimeout(watchdog)
    await Promise.race([browser.close().catch(() => {}), sleepMs(5000)])
    stopVite()
  }
  console.log(`Screenshots (${shots.length}) in ${OUT}`)
  for (const s of shots) console.log(' ', s)
  if (failed.length) { console.log(`Fehlgeschlagene Schritte (${failed.length}):`); for (const f of failed) console.log(' ', f) }
  if (errors.length) { console.log(`Fehler in der Konsole (${errors.length}):`); for (const e of errors) console.log(' ', e) } else console.log('Keine Fehler in der Konsole.')
  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })
