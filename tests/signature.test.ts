import { describe, expect, it } from 'vitest'
import { base64url, canonicalString, sha256Hex, signedHeaders } from '../src/data/http'

const subtle = globalThis.crypto.subtle
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

describe('Signatur-Kanonisierung (Vertrag: METHOD\\nPATH\\nQUERY\\nTIMESTAMP\\nNONCE\\nSHA256_HEX(body))', () => {
  it('Aufbau der kanonischen Zeichenkette', () => {
    const url = new URL('https://tess.example.ts.net/chor/v1/changes?since=12&limit=500')
    expect(canonicalString('GET', url, '1765400000', 'abc', 'ff')).toBe('GET\n/chor/v1/changes\nsince=12&limit=500\n1765400000\nabc\nff')
  })
  it('leere Query bleibt leer, Pfad ohne Host', () => {
    const url = new URL('https://x.ts.net/chor/v1/status')
    expect(canonicalString('GET', url, '1', 'n', 'h')).toBe('GET\n/chor/v1/status\n\n1\nn\nh')
  })
  it('SHA-256 des Bodys (leer und mit Inhalt)', async () => {
    expect(await sha256Hex(null)).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
  it('Header: X-Chor-*, Signatur ist raw r||s (64 Byte) und prüft mit dem öffentlichen Schlüssel', async () => {
    const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair
    const url = new URL('https://x.ts.net/chor/v1/push')
    const body = new TextEncoder().encode('{"ops":[]}')
    const nonce = new Uint8Array(16).fill(7)
    const h = await signedHeaders({ token: 'tok', privateKey: pair.privateKey }, 'POST', url, body, 1_765_400_000_500, nonce)
    expect(h.Authorization).toBe('Bearer tok')
    expect(h['X-Chor-Timestamp']).toBe('1765400000')
    expect(h['X-Chor-Nonce']).toBe(base64url(nonce))
    expect(Object.keys(h).some((k) => /werkstatt/i.test(k))).toBe(false)
    const sig = fromB64u(h['X-Chor-Signature'])
    expect(sig).toHaveLength(64)
    const msg = new TextEncoder().encode(canonicalString('POST', url, '1765400000', h['X-Chor-Nonce'], await sha256Hex(body)))
    expect(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, sig, msg)).toBe(true)
    // anderer Body → Signatur passt nicht mehr
    const other = new TextEncoder().encode(canonicalString('POST', url, '1765400000', h['X-Chor-Nonce'], await sha256Hex(new TextEncoder().encode('{}'))))
    expect(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, sig, other)).toBe(false)
  })
})
