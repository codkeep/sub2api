'use strict';
const { randomBytes, createHash, createHmac, timingSafeEqual } = require('node:crypto');
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const REDIRECT_URI = 'http://localhost:1455/auth/callback';
function createOAuthSession() {
  const verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL('https://auth.openai.com/oauth/authorize');
  for (const [key, value] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, scope: 'openid profile email offline_access', state, code_challenge: challenge, code_challenge_method: 'S256', id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true' })) url.searchParams.set(key, value);
  return { verifier, state, challenge, authorizationURL: url.href };
}
function parseCallback(rawURL, expectedState) {
  const url = new URL(rawURL, REDIRECT_URI), expected = new URL(REDIRECT_URI);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname || url.hash) throw Error('CALLBACK_ORIGIN_REJECTED');
  if (url.searchParams.get('error')) throw Error('OAUTH_CALLBACK_ERROR');
  if (url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length !== 1) throw Error('CALLBACK_PARAMETERS_AMBIGUOUS');
  const received = Buffer.from(url.searchParams.get('state') || ''), wanted = Buffer.from(expectedState);
  if (received.length !== wanted.length || !timingSafeEqual(received, wanted)) throw Error('OAUTH_STATE_MISMATCH');
  const code = url.searchParams.get('code'); if (!code || code.length > 8192 || /[\r\n\x00]/.test(code)) throw Error('OAUTH_CODE_REJECTED');
  return { code, stateValidated: true };
}
function generateTOTP(secret, unixSeconds = Date.now() / 1000, digits = 6) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '';
  for (const c of secret.toUpperCase().replace(/[\s=]/g, '')) { const n = alphabet.indexOf(c); if (n < 0) throw Error('TOTP_ENCODING_REJECTED'); bits += n.toString(2).padStart(5, '0'); }
  const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  if (bytes.length < 10 || bytes.length > 128) throw Error('TOTP_LENGTH_REJECTED');
  const count = Buffer.alloc(8); count.writeBigUInt64BE(BigInt(Math.floor(unixSeconds / 30)));
  const h = createHmac('sha1', Buffer.from(bytes)).update(count).digest(), offset = h[h.length - 1] & 15;
  return ((h.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits)).toString().padStart(digits, '0');
}
function createAccountExport(token, expectedEmail, now = Date.now()) {
  if (!token.access_token || !token.refresh_token || !token.id_token || !Number.isFinite(token.expires_in) || token.expires_in < 1) throw Error('TOKEN_RESPONSE_FIELDS_MISSING');
  let claims; try { claims = JSON.parse(Buffer.from(token.id_token.split('.')[1], 'base64url').toString('utf8')); } catch { throw Error('ID_TOKEN_SHAPE_REJECTED'); }
  if (typeof claims.email !== 'string' || claims.email.toLowerCase() !== expectedEmail.toLowerCase()) throw Error('TOKEN_ACCOUNT_MISMATCH');
  const auth = claims['https://api.openai.com/auth'] || {};
  const credentials = { access_token: token.access_token, refresh_token: token.refresh_token, id_token: token.id_token, client_id: CLIENT_ID, email: claims.email, expires_at: new Date(now + token.expires_in * 1000).toISOString() };
  for (const [key, value] of Object.entries({ chatgpt_account_id: auth.chatgpt_account_id, chatgpt_user_id: auth.chatgpt_user_id, plan_type: auth.chatgpt_plan_type, organization_id: auth.organizations?.find(x => x.is_default)?.id })) if (value) credentials[key] = value;
  return { type: 'sub2api-data', version: 1, exported_at: new Date(now).toISOString(), proxies: [], accounts: [{ name: claims.email, platform: 'openai', type: 'oauth', credentials, concurrency: 1, priority: 50, rate_multiplier: 1 }] };
}
module.exports = { CLIENT_ID, REDIRECT_URI, createOAuthSession, parseCallback, generateTOTP, createAccountExport };
