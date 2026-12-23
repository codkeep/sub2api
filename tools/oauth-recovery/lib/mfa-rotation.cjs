'use strict';
const fs = require('node:fs'), path = require('node:path');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { generateTOTP } = require('./native-oauth.cjs');
const PHASES = Object.freeze(['disable_requested', 'disabled', 'secret_received', 'verified']);
function sealCheckpoint(value, key) {
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), nonce);
  cipher.setAAD(Buffer.from('oauth-mfa-state-v1:' + value.attemptId + ':' + value.email.toLowerCase()));
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.from(JSON.stringify({ schema: 'oauth-mfa-sealed-v1', nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'), body: body.toString('base64') }) + '\n');
}
function openCheckpoint(bytes, key, { email, attemptId }) {
  const envelope = JSON.parse(bytes.toString('utf8'));
  if (envelope.schema !== 'oauth-mfa-sealed-v1' || !/^[a-f0-9]{64}$/.test(key)) throw Error('MFA_RESULT_INVALID');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), Buffer.from(envelope.nonce, 'base64'));
  decipher.setAAD(Buffer.from('oauth-mfa-state-v1:' + attemptId + ':' + email.toLowerCase()));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const state = JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.body, 'base64')), decipher.final()]).toString('utf8'));
  if (state.email.toLowerCase() !== email.toLowerCase() || state.attemptId !== attemptId || !PHASES.includes(state.phase) || state.totpSecret !== undefined && !/^[A-Z2-7]{16,256}$/.test(state.totpSecret)) throw Error('MFA_RESULT_INVALID');
  return state;
}
function writeCheckpoint(directory, key, state) {
  if (!PHASES.includes(state.phase) || !/^[a-f0-9]{64}$/.test(key)) throw Error('MFA_RESULT_INVALID');
  const file = path.join(directory, 'mfa-' + state.phase + '.enc'), fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, sealCheckpoint(state, key)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return file;
}
async function rotateAuthenticator({ page, email, password, totpSecret, checkpoint, onProgress = () => {}, signal, clock = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const guard = () => { if (signal?.aborted) throw Error('ABORTED'); };
  guard(); await page.login({ email, password, totpSecret }); guard();
  if ((await page.identity())?.toLowerCase() !== email.toLowerCase()) throw Error('MFA_IDENTITY_UNCONFIRMED');
  onProgress('mfa_settings', 'started'); await page.settings(); guard();
  if (await page.enabled() !== true) throw Error('MFA_UI_UNSUPPORTED');
  onProgress('mfa_settings', 'succeeded'); onProgress('mfa_disable', 'started');
  // Durable before the first remote change; never automatically retry across it.
  await checkpoint({ phase: 'disable_requested' }); guard();
  await page.disable({ password, totpSecret }); guard();
  if (await page.enabled() !== false) throw Error('MFA_RESULT_INVALID');
  await checkpoint({ phase: 'disabled' }); onProgress('mfa_disable', 'succeeded');
  onProgress('mfa_secret', 'started'); guard(); await page.enable(); guard();
  const secret = (await page.secret()).replace(/[\s=]/g, '').toUpperCase();
  if (!/^[A-Z2-7]{16,256}$/.test(secret) || secret === totpSecret.replace(/[\s=]/g, '').toUpperCase()) throw Error('MFA_RESULT_INVALID');
  generateTOTP(secret, clock() / 1000);
  await checkpoint({ phase: 'secret_received', totpSecret: secret }); onProgress('mfa_secret', 'succeeded', { newTotpSecret: secret });
  const remaining = 30 - Math.floor(clock() / 1000) % 30;
  if (remaining <= 5) { onProgress('totp_wait', 'waiting', { retryAfterSeconds: remaining + 1 }); await sleep((remaining + 1) * 1000); }
  const verificationCode = generateTOTP(secret, clock() / 1000);
  guard(); onProgress('mfa_confirm', 'started', { newTotpSecret: secret, verificationCode }); await page.confirm(verificationCode); guard();
  if (await page.verified() !== true) throw Error('MFA_RESULT_INVALID');
  await checkpoint({ phase: 'verified', totpSecret: secret }); onProgress('mfa_confirm', 'succeeded', { newTotpSecret: secret, verificationCode });
  return { totpSecret: secret };
}
module.exports = { PHASES, sealCheckpoint, openCheckpoint, writeCheckpoint, rotateAuthenticator };
