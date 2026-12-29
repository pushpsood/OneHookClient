import assert from 'node:assert/strict';
import { test } from 'vitest';
import { isGammaFixture } from '../../scripts/gamma-pair.mjs';

// Local claim objects only. No Identity calls, phone registrations or stored members.
const match = 'a2972100-b327-4df1-97dd-c3ebd96109d3';
const member = {
  exp: 3600,
  iss: 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_7cHT1Kxr6',
  token_use: 'id',
  'cognito:username': 'b'.repeat(64),
  phone_number_verified: true,
  phone_number: '+155501086' + '00',
};

test('only the Mr OneHook series is eligible, separate from all Backend test ranges', () => {
  for (let n = 0; n < 10000; n++) {
    const phone_number = '+1555010' + String(n).padStart(4, '0');
    assert.equal(isGammaFixture({ ...member, phone_number }, { match }, 0), n >= 8600 && n < 8700);
  }
});

test('matchmaking refuses direct QA users, Backend probes, other issuers and unverified numbers', () => {
  for (const invalid of [
    { 'cognito:username': 'mr-onehook-qa-' + 'a'.repeat(26) },
    { 'cognito:username': 'zz-matching-probe-' + 'a'.repeat(20) },
    { iss: 'https://example.invalid' },
    { token_use: 'access' },
    { phone_number_verified: false },
    { phone_number_verified: 'false' },
    { phone_number: undefined },
  ])
    assert.equal(isGammaFixture({ ...member, ...invalid }, { match }, 0), false);
});

test('an expired token or a malformed or mixed fixture cannot start a connected run', () => {
  assert.equal(isGammaFixture(member, { match }, member.exp * 1000), false);
  for (const fixture of [
    {},
    { match: 'a'.repeat(36) },
    { match, target: match },
    { match, feedbackOnly: true },
  ]) {
    assert.equal(isGammaFixture(member, fixture, 0), false);
  }
});

test('standalone search and feedback keep separate fixture owners', () => {
  const qa = { ...member, 'cognito:username': 'mr-onehook-qa-' + 'a'.repeat(26) };
  const probe = { ...member, 'cognito:username': 'zz-matching-probe-' + 'a'.repeat(20) };
  const target = match;
  assert.ok(isGammaFixture(qa, { feedbackOnly: true }, 0));
  assert.ok(isGammaFixture(qa, { target }, 0));
  assert.ok(isGammaFixture(probe, { target }, 0));
  assert.equal(isGammaFixture({ ...probe, sub: target }, { target }, 0), false);
  assert.equal(isGammaFixture(probe, { feedbackOnly: true }, 0), false);
  assert.equal(isGammaFixture(qa, { feedbackOnly: true, target }, 0), false);
  assert.equal(isGammaFixture(member, { feedbackOnly: true }, 0), false);
  assert.equal(isGammaFixture(member, { target }, 0), false);
});
