import { describe, expect, it } from 'vitest';
import { webcrypto } from 'node:crypto';
import { unwrapWithDeviceKey, wrapToDeviceKey, type WrapContext } from '../lib/ahk-wrap';

/**
 * Wrapping the account-history private key.
 *
 * These run the REAL primitives — Node exposes the same Web Crypto API the browser does, so ECDH,
 * HKDF and AES-GCM are exercised rather than mocked.
 *
 * The cases that matter are the negative ones. Every wrap binds its slot identity (userId, epoch,
 * method, wrapId) into the AEAD, so a wrap cannot be replayed into a different slot. Without that, a
 * server able to reorder or relabel rows could hand a client the wrong wrap and have it succeed.
 */

if (!globalThis.crypto?.subtle) {
  (globalThis as unknown as { crypto: Crypto }).crypto = webcrypto as unknown as Crypto;
}

const HISTORY_KEY = new Uint8Array(64).map((_, i) => (i * 7 + 3) & 0xff);

function context(overrides: Partial<WrapContext> = {}): WrapContext {
  return { userId: 'user-1', epoch: 1, method: 'DEVICE', wrapId: 'device-1', ...overrides };
}

async function deviceKeyPair() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
    'deriveKey',
  ])) as CryptoKeyPair;
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  let binary = '';
  for (const byte of new Uint8Array(spki)) binary += String.fromCharCode(byte);
  return { pair, spki: btoa(binary) };
}

describe('device-key wraps', () => {
  it('round-trips the history key through a device public key', async () => {
    const { pair, spki } = await deviceKeyPair();

    const envelope = await wrapToDeviceKey(HISTORY_KEY, spki, context());
    const opened = await unwrapWithDeviceKey(envelope, pair.privateKey, context());

    expect(Array.from(opened)).toEqual(Array.from(HISTORY_KEY));
  });

  it('needs only the target public key to seal, never its private half', async () => {
    // This is what lets one device grant another access without the two ever sharing a secret.
    const { pair, spki } = await deviceKeyPair();
    const envelope = await wrapToDeviceKey(HISTORY_KEY, spki, context());
    expect(envelope.length).toBeGreaterThan(0);
    await expect(unwrapWithDeviceKey(envelope, pair.privateKey, context())).resolves.toBeDefined();
  });

  it('cannot be opened by a different device', async () => {
    const target = await deviceKeyPair();
    const attacker = await deviceKeyPair();

    const envelope = await wrapToDeviceKey(HISTORY_KEY, target.spki, context());

    await expect(unwrapWithDeviceKey(envelope, attacker.pair.privateKey, context())).rejects.toThrow();
  });

  it.each([
    ['a different epoch', { epoch: 2 }],
    ['a different wrapId', { wrapId: 'device-2' }],
    ['a different user', { userId: 'user-2' }],
  ])('refuses a wrap replayed into %s', async (_label, overrides) => {
    const { pair, spki } = await deviceKeyPair();
    const envelope = await wrapToDeviceKey(HISTORY_KEY, spki, context());

    await expect(
      unwrapWithDeviceKey(envelope, pair.privateKey, context(overrides))
    ).rejects.toThrow();
  });

  it('rejects an envelope with no ephemeral key (the removed symmetric format)', async () => {
    const raw = new Uint8Array(1 + 2 + 12 + 32);
    raw[0] = 0x01;
    let binary = '';
    for (const byte of raw) binary += String.fromCharCode(byte);
    const { pair } = await deviceKeyPair();
    await expect(unwrapWithDeviceKey(btoa(binary), pair.privateKey, context())).rejects.toThrow(/not sealed to a device key/i);
  });
});

describe('envelope validation', () => {
  it('rejects malformed and truncated envelopes rather than guessing', async () => {
    const { pair } = await deviceKeyPair();
    for (const bad of ['', 'AAAA', btoa('short')]) {
      await expect(unwrapWithDeviceKey(bad, pair.privateKey, context())).rejects.toThrow();
    }
  });

  it('rejects an unknown version byte', async () => {
    const raw = new Uint8Array(1 + 2 + 12 + 16);
    raw[0] = 0x7f;
    let binary = '';
    for (const byte of raw) binary += String.fromCharCode(byte);

    const { pair } = await deviceKeyPair();
    await expect(unwrapWithDeviceKey(btoa(binary), pair.privateKey, context())).rejects.toThrow(/version/i);
  });

  it('requires a usable slot identity', async () => {
    const { spki } = await deviceKeyPair();
    await expect(wrapToDeviceKey(HISTORY_KEY, spki, context({ userId: '' }))).rejects.toThrow(/userId/i);
    await expect(wrapToDeviceKey(HISTORY_KEY, spki, context({ epoch: 0 }))).rejects.toThrow(/epoch/i);
    await expect(wrapToDeviceKey(HISTORY_KEY, spki, context({ wrapId: '' }))).rejects.toThrow(/wrapId/i);
  });
});
