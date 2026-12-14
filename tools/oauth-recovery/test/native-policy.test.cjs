'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { createHash } = require('node:crypto');
const { proxyChallengeMatches, genuineAuthChallengeObserved, matchClearanceIssuer, callbackRequestAllowed, challengeOperationPassed } = require('../lib/native-policy.cjs');
const fp = value => createHash('sha256').update(value).digest('hex');
test('proxy secret is eligible only for the same HTTP proxy origin, not server auth', () => {
  const proxy = 'http://fake-user:fake-password@127.0.0.1:2260/';
  assert.equal(proxyChallengeMatches({ source: 'Proxy', origin: 'http://127.0.0.1:2260' }, proxy), true);
  for (const challenge of [{ source: 'Server', origin: 'http://127.0.0.1:2260' }, { source: 'Proxy', origin: 'https://127.0.0.1:2260' }, { source: 'Proxy', origin: 'http://127.0.0.1:2261' }, { source: 'Proxy', origin: 'http://outside.invalid:2260' }]) assert.equal(proxyChallengeMatches(challenge, proxy), false);
});
test('ordinary 200, passive script and third-party iframe are never genuine auth challenge evidence', () => {
  const event = { origin: 'https://auth.openai.com', mainFrameDocument: true, methodResource: 'Document', status: 403, cfMitigated: 'challenge' };
  assert.equal(genuineAuthChallengeObserved([event]), true);
  for (const override of [{ origin: 'https://challenges.cloudflare.com' }, { mainFrameDocument: false }, { methodResource: 'Script' }, { status: 200 }, { cfMitigated: '' }]) assert.equal(genuineAuthChallengeObserved([{ ...event, ...override }]), false);
});
test('server clearance acceptance binds value, origin, domain, path, scope and partition', () => {
  const cookie = { name: 'cf_clearance', value: 'synthetic-clearance', domain: '.auth.openai.com', path: '/', secure: true, httpOnly: true, sameSite: 'None', partitionKey: { topLevelSite: 'https://openai.com', hasCrossSiteAncestor: false } };
  const issuer = { origin: 'https://auth.openai.com', responseStatus: 200, domain: 'auth.openai.com', hostOnly: false, path: '/', secure: true, httpOnly: true, sameSite: 'None', partitioned: true, valueFingerprint: fp(cookie.value) };
  assert.equal(matchClearanceIssuer([cookie], [issuer], fp).issuerLinked, true);
  for (const delta of [{ origin: 'https://challenges.cloudflare.com' }, { responseStatus: 403 }, { domain: 'openai.com' }, { hostOnly: true }, { path: '/other' }, { secure: false }, { httpOnly: false }, { partitioned: false }, { valueFingerprint: fp('wrong') }]) assert.equal(matchClearanceIssuer([cookie], [{ ...issuer, ...delta }], fp).issuerLinked, false);
  assert.equal(matchClearanceIssuer([cookie, cookie], [issuer], fp).issuerLinked, false);
});
test('callback handler gate rejects wrong method/Host and a second acceptance', () => {
  assert.equal(callbackRequestAllowed({ method: 'GET', host: 'localhost:1455', alreadyAccepted: false }), true);
  assert.equal(callbackRequestAllowed({ method: 'POST', host: 'localhost:1455', alreadyAccepted: false }), false);
  assert.equal(callbackRequestAllowed({ method: 'GET', host: 'outside.invalid', alreadyAccepted: false }), false);
  assert.equal(callbackRequestAllowed({ method: 'GET', host: 'localhost:1455', alreadyAccepted: true }), false);
});
test('login page or cookie alone cannot satisfy challenge completion', () => {
  const state = { genuineChallengeObserved: true, authClearancePresent: true, clearanceValueServerLinked: true, loginPageReached: true };
  assert.equal(challengeOperationPassed(state), true);
  for (const k of Object.keys(state)) assert.equal(challengeOperationPassed({ ...state, [k]: false }), false);
  assert.equal(challengeOperationPassed({ ...state, error: 'FAILED' }), false);
});
