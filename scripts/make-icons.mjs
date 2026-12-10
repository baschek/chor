// Erzeugt public/icon-192.png und icon-512.png (einfaches Notensystem mit zwei Noten), ohne Abhängigkeiten.
// Aufruf: node scripts/make-icons.mjs
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
function chunk(type, data) {
  const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data])))
  return Buffer.concat([len, t, data, c])
}
function png(size) {
  const px = new Uint8Array(size * size * 3)
  const set = (x, y, [r, g, b]) => { if (x >= 0 && y >= 0 && x < size && y < size) { const i = (y * size + x) * 3; px[i] = r; px[i + 1] = g; px[i + 2] = b } }
  const s = size / 64
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) set(x, y, [0x14, 0x20, 0x2b])
  for (const ly of [20, 28, 36, 44]) for (let x = 8 * s; x < 56 * s; x++) for (let t = 0; t < Math.max(1, s); t++) set(Math.round(x), Math.round(ly * s) + t, [0x8f, 0xb4, 0xd9])
  const ell = (cx, cy, rx, ry, col) => { for (let y = (cy - ry - 8) * s; y < (cy + ry + 8) * s; y++) for (let x = (cx - rx - 8) * s; x < (cx + rx + 8) * s; x++) {
    const a = -20 * Math.PI / 180; const dx = x / s - cx; const dy = y / s - cy
    const u = dx * Math.cos(a) - dy * Math.sin(a); const v = dx * Math.sin(a) + dy * Math.cos(a)
    if ((u * u) / (rx * rx) + (v * v) / (ry * ry) <= 1) set(Math.round(x), Math.round(y), col) } }
  ell(26, 40, 7, 5, [0x4a, 0xde, 0x80]); ell(44, 32, 7, 5, [0xf5, 0xf5, 0xf5])
  for (let y = 14 * s; y < 41 * s; y++) for (let x = 31 * s; x < 34 * s; x++) set(Math.round(x), Math.round(y), [0x4a, 0xde, 0x80])
  const raw = Buffer.alloc((size * 3 + 1) * size)
  for (let y = 0; y < size; y++) { raw[y * (size * 3 + 1)] = 0; Buffer.from(px.buffer, y * size * 3, size * 3).copy(raw, y * (size * 3 + 1) + 1) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
for (const n of [192, 512]) writeFileSync(new URL(`../public/icon-${n}.png`, import.meta.url), png(n))
