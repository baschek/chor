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

async function main() {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
  const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VITE_TESS_URL: '' } })
  let ready = false
  vite.stdout.on('data', (d) => { if (/Local:/.test(String(d))) ready = true })
  for (let i = 0; i < 100 && !ready; i++) await sleep(100)
  if (!ready) { vite.kill(); throw new Error('Vite startet nicht') }
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  const errors = []
  const shots = []
  try {
    for (const [w, h] of SIZES) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, permissions: ['microphone'] })
      const page = await ctx.newPage()
      page.on('console', (m) => { if (m.type() === 'error') errors.push(`${w}x${h}: ${m.text()}`) })
      page.on('pageerror', (e) => errors.push(`${w}x${h}: ${e.message}`))
      const shot = async (name) => { const f = `${OUT}${w}x${h}-${name}.png`; await page.waitForTimeout(400); await page.screenshot({ path: f }); shots.push(f) }
      const tab = (label) => page.locator('nav button', { hasText: label }).click()
      const settings = (p) => page.evaluate((p) => { const k = 'chor.settings'; const s = JSON.parse(localStorage.getItem(k) ?? '{}'); localStorage.setItem(k, JSON.stringify({ ...s, ...p })) }, p)
      const open = async (title) => {
        await tab('Lieder')
        const row = page.locator('li.songrow', { hasText: title })
        await row.click({ position: { x: 20, y: 12 } })
        await row.locator('button', { hasText: 'Üben' }).click()
        await page.waitForTimeout(600)
      }

      await page.goto(`http://localhost:${PORT}/`)
      await page.locator('.brand').waitFor()
      // Silbenübung in den Demo-Server legen
      await page.evaluate((song) => {
        const st = JSON.parse(localStorage.getItem('chor-demo-server'))
        if (st.docs.some((d) => d.id === 'selbsttest-silben')) return
        st.rev += 1
        st.docs.push({ id: 'selbsttest-silben', entity: 'song', rev: st.rev, updated_at: new Date().toISOString(), deleted: false, origin: 'import', data: song })
        localStorage.setItem('chor-demo-server', JSON.stringify(st))
      }, silbenUebung())
      await settings({ headphonesAck: true, view: 'scroll', lyricsAll: false })
      await page.reload()
      await page.locator('.brand').waitFor()
      await page.waitForTimeout(800)
      await tab('Lieder'); await shot('01-lieder')

      await open('Silbenübung'); await shot('02-ueben-laufband-silben')
      await settings({ view: 'line' }); await page.reload(); await page.locator('.brand').waitFor()
      await open('Silbenübung'); await shot('03-ueben-zeile-silben')
      await settings({ lyricsAll: true }); await page.reload(); await page.locator('.brand').waitFor()
      await open('Silbenübung'); await shot('04-ueben-zeile-text-alle')

      const demoTitle = await page.evaluate(() => JSON.parse(localStorage.getItem('chor-demo-server')).docs.find((d) => d.entity === 'song' && d.id !== 'selbsttest-silben')?.data.title)
      await open(demoTitle); await shot('05-ueben-zeile-demo')
      await settings({ view: 'scroll', lyricsAll: false }); await page.reload(); await page.locator('.brand').waitFor()
      await open(demoTitle); await shot('06-ueben-laufband-demo')
      // ein kurzer Durchlauf mit (künstlichem) Mikrofon
      await page.keyboard.press('Space')
      await page.waitForTimeout(5000); await shot('07-ueben-laeuft')
      await page.keyboard.press('Space')
      await page.waitForTimeout(1200); await shot('08-auswertung')
      await page.goto(`http://localhost:${PORT}/`); await page.locator('.brand').waitFor()
      await tab('Lieder')
      const demoRow = page.locator('li.songrow', { hasText: demoTitle })
      await demoRow.click({ position: { x: 20, y: 12 } })
      await demoRow.locator('button', { hasText: 'Prüfen' }).click(); await shot('09-pruefen')
      await tab('Verlauf'); await shot('10-verlauf')
      await tab('Einstellungen'); await shot('11-einstellungen')
      await ctx.close()
    }
  } finally {
    await browser.close()
    vite.kill()
  }
  console.log(`Screenshots (${shots.length}) in ${OUT}`)
  for (const s of shots) console.log(' ', s)
  if (errors.length) { console.log(`Fehler in der Konsole (${errors.length}):`); for (const e of errors) console.log(' ', e) } else console.log('Keine Fehler in der Konsole.')
}

main().catch((e) => { console.error(e); process.exit(1) })
