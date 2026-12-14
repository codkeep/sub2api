'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { CLIENT_ID, REDIRECT_URI, createOAuthSession, parseCallback, generateTOTP, createAccountExport } = require('../lib/native-oauth.cjs');

test('fresh container OAuth session uses project client, exact redirect and S256', () => {
  const a = createOAuthSession(), b = createOAuthSession(), u = new URL(a.authorizationURL);
  assert.equal(u.origin, 'https://auth.openai.com'); assert.equal(u.pathname, '/oauth/authorize');
  assert.equal(u.searchParams.get('client_id'), CLIENT_ID); assert.equal(u.searchParams.get('redirect_uri'), REDIRECT_URI);
  assert.equal(u.searchParams.get('code_challenge'), createHash('sha256').update(a.verifier).digest('base64url'));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256'); assert.equal(u.searchParams.get('state'), a.state);
  assert.notEqual(a.state, b.state); assert.notEqual(a.verifier, b.verifier); assert(!u.href.includes(a.verifier));
});
test('callback validates exact origin and matching single state/code', () => {
  const a = createOAuthSession(); const url = REDIRECT_URI + '?state=' + a.state + '&code=synthetic-code';
  assert.deepEqual(parseCallback(url, a.state), { code: 'synthetic-code', stateValidated: true });
  assert.throws(() => parseCallback(url.replace('localhost:1455', 'outside.invalid'), a.state), /ORIGIN_REJECTED/);
  assert.throws(() => parseCallback(url.replace('/auth/callback', '/other'), a.state), /ORIGIN_REJECTED/);
  assert.throws(() => parseCallback(url + '#fragment', a.state), /ORIGIN_REJECTED/);
  assert.throws(() => parseCallback(url + '&state=other', a.state), /AMBIGUOUS/);
  assert.throws(() => parseCallback(url, 'wrong'), /STATE_MISMATCH/);
  assert.throws(() => parseCallback('/auth/callback?error=denied', a.state), /CALLBACK_ERROR/);
});
test('TOTP follows RFC6238 synthetic SHA1 vectors, not real account material', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [t, value] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037']]) assert.equal(generateTOTP(secret, t, 8), value);
  assert.throws(() => generateTOTP('bad!secret', 59), /ENCODING_REJECTED/);
});
test('export matches account and requires all real-token-response fields', () => {
  const claims = { email: 'fixture@example.invalid', 'https://api.openai.com/auth': { chatgpt_account_id: 'synthetic-account', chatgpt_user_id: 'synthetic-user', chatgpt_plan_type: 'synthetic-plan' } };
  const token = { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', id_token: 'synthetic.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.synthetic', expires_in: 3600 };
  const exported = createAccountExport(token, claims.email, 1700000000000);
  assert.equal(exported.type, 'sub2api-data'); assert.equal(exported.version, 1); assert.equal(exported.accounts[0].credentials.email, claims.email);
  assert.equal(exported.accounts[0].credentials.expires_at, new Date(1700003600000).toISOString());
  assert.throws(() => createAccountExport(token, 'other@example.invalid'), /ACCOUNT_MISMATCH/);
  assert.throws(() => createAccountExport({ ...token, refresh_token: '' }, claims.email), /FIELDS_MISSING/);
});
