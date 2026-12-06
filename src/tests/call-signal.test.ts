import { describe, expect, it } from 'vitest';
import {
  CALL_SIGNAL_FRAME_BYTE,
  CALL_SIGNAL_VERSION,
  extractDtlsFingerprint,
  filterRelayCandidates,
  frameCallSignal,
  isCallSignalFrame,
  isRelayCandidate,
  parseCallSignal,
} from '../lib/call-signal';

/**
 * Pure call-signal guard rails: the 0x02 wire frame, the relay-only candidate filter, DTLS
 * fingerprint parsing. The frame is a cross-platform contract (OneHookBackend/docs/voice-video-calls.md
 * §8.1), so these pin the exact bytes. (The 4-emoji safety code was removed from every client: calls
 * only happen between matched members who know each other, so the code proved nothing to them.)
 */

describe('frameCallSignal / parseCallSignal', () => {
  it('frames with the 0x02 byte then the signal JSON, stamping v:1', () => {
    const framed = frameCallSignal({ t: 'offer', callId: 'c1', sdp: 'v=0' });
    expect(framed.charCodeAt(0)).toBe(CALL_SIGNAL_FRAME_BYTE);
    const parsedJson = JSON.parse(framed.slice(1));
    expect(parsedJson.v).toBe(CALL_SIGNAL_VERSION);
    expect(parsedJson.t).toBe('offer');
    expect(parsedJson.sdp).toBe('v=0');
    expect(isCallSignalFrame(framed)).toBe(true);
  });

  it('round-trips offer / answer / ice / restart signals', () => {
    const offer = parseCallSignal(frameCallSignal({ t: 'offer', callId: 'c1', sdp: 'OFFER' }), 'c1');
    expect(offer).toMatchObject({ v: 1, t: 'offer', callId: 'c1', sdp: 'OFFER' });

    const ice = parseCallSignal(
      frameCallSignal({
        t: 'ice',
        callId: 'c1',
        candidates: [{ candidate: 'candidate:3 1 UDP 1 1.2.3.4 1 typ relay', sdpMid: '0', sdpMLineIndex: 0 }],
      }),
      'c1'
    );
    expect(ice?.candidates).toHaveLength(1);
    expect(ice?.candidates?.[0]).toMatchObject({ sdpMid: '0', sdpMLineIndex: 0 });

    for (const t of ['restart-offer', 'restart-answer'] as const) {
      expect(parseCallSignal(frameCallSignal({ t, callId: 'c1', sdp: 'X' }), 'c1')?.t).toBe(t);
    }
  });

  it('drops a signal whose callId does not match the expected call', () => {
    const framed = frameCallSignal({ t: 'offer', callId: 'other-call', sdp: 'X' });
    expect(parseCallSignal(framed, 'my-call')).toBeNull();
    // With no expected call, it parses (the session has not learnt its callId yet).
    expect(parseCallSignal(framed)?.callId).toBe('other-call');
  });

  it('accepts an offer with no callId (it is sealed before startCall assigns one) but no other type', () => {
    const offer = String.fromCharCode(0x02) + JSON.stringify({ v: 1, t: 'offer', sdp: 'S' });
    expect(parseCallSignal(offer)?.sdp).toBe('S');
    expect(parseCallSignal(offer, 'c1')?.callId).toBe('');
    const ice = String.fromCharCode(0x02) + JSON.stringify({ v: 1, t: 'ice', candidates: [] });
    expect(parseCallSignal(ice)).toBeNull();
    expect(parseCallSignal(ice, 'c1')).toBeNull();
  });

  it('returns null for a non-0x02 frame, bad JSON, wrong version and unknown type', () => {
    expect(parseCallSignal('plain chat message', 'c1')).toBeNull();
    expect(parseCallSignal(String.fromCharCode(0x02) + '{not json', 'c1')).toBeNull();
    expect(parseCallSignal(String.fromCharCode(0x02) + JSON.stringify({ v: 2, t: 'offer', callId: 'c1' }), 'c1')).toBeNull();
    expect(
      parseCallSignal(String.fromCharCode(0x02) + JSON.stringify({ v: 1, t: 'bogus', callId: 'c1' }), 'c1')
    ).toBeNull();
  });

  it('ignores unknown fields rather than echoing them', () => {
    const framed = String.fromCharCode(0x02) + JSON.stringify({ v: 1, t: 'offer', callId: 'c1', evil: 'x', sdp: 'S' });
    const parsed = parseCallSignal(framed, 'c1');
    expect(parsed).not.toBeNull();
    expect(parsed as object).not.toHaveProperty('evil');
    expect(parsed?.sdp).toBe('S');
  });

  it('treats an attachment (0x01) frame as not a call signal', () => {
    expect(isCallSignalFrame(String.fromCharCode(0x01) + '{}')).toBe(false);
    expect(parseCallSignal(String.fromCharCode(0x01) + '{}', 'c1')).toBeNull();
  });
});

describe('relay-only candidate filter', () => {
  const host = 'candidate:1 1 UDP 2122252543 192.168.1.5 54321 typ host';
  const srflx = 'candidate:2 1 UDP 1686052607 203.0.113.5 54321 typ srflx raddr 192.168.1.5 rport 54321';
  const relay = 'candidate:3 1 UDP 41885439 198.51.100.7 49152 typ relay raddr 203.0.113.5 rport 54321';

  it('keeps only relay candidates', () => {
    expect(isRelayCandidate({ candidate: relay })).toBe(true);
    expect(isRelayCandidate({ candidate: host })).toBe(false);
    expect(isRelayCandidate({ candidate: srflx })).toBe(false);
  });

  it('drops the empty end-of-candidates marker and null', () => {
    expect(isRelayCandidate({ candidate: '' })).toBe(false);
    expect(isRelayCandidate(null)).toBe(false);
  });

  it('does not match "relay" appearing elsewhere in the candidate string', () => {
    expect(isRelayCandidate({ candidate: 'candidate:9 1 UDP 1 relay.example 1 typ host' })).toBe(false);
  });

  it('filterRelayCandidates returns only the relay entries', () => {
    const filtered = filterRelayCandidates([
      { candidate: host },
      { candidate: relay },
      { candidate: srflx },
    ]);
    expect(filtered).toEqual([{ candidate: relay }]);
  });
});

describe('extractDtlsFingerprint', () => {
  const sdp = [
    'v=0',
    'o=- 1 2 IN IP4 127.0.0.1',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=fingerprint:sha-256 AB:CD:EF:01:23:45:67:89:ab:cd:ef:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89',
    'a=setup:actpass',
  ].join('\r\n');

  it('returns the fingerprint as uppercase hex with colons', () => {
    expect(extractDtlsFingerprint(sdp)).toBe(
      'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89'
    );
  });

  it('returns null when there is no sha-256 fingerprint or no SDP', () => {
    expect(extractDtlsFingerprint('v=0\r\nm=audio 9 UDP 0')).toBeNull();
    expect(extractDtlsFingerprint(null)).toBeNull();
    expect(extractDtlsFingerprint(undefined)).toBeNull();
  });
});
