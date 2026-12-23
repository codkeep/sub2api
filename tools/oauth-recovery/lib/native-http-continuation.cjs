'use strict';
// Explicit same-container HTTP protocol continuation. Browser network remains
// native; this client is used only after a real server-linked challenge result.
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { projectBrowserCookies } = require('./cookie-projection.cjs');
const { parseCallback, generateTOTP } = require('./native-oauth.cjs');
const AUTH = 'https://auth.openai.com';
const stageByLabel = Object.freeze({ authorize: 'login_page', continue: 'email_submit', password: 'password_verify', mfa_issue: 'mfa_issue', mfa_verify: 'mfa_verify', workspace: 'workspace_select' });
function createNativeHTTPContinuation({ work, proxyURL, userAgent, browserCookies, report, fingerprint, signal, onProgress = () => {} }) {
  const progress = (stage, state, details = {}, errorCode) => onProgress(stage, state, details, errorCode);
  progress('http_handover', 'started');
  if (process.platform !== 'linux' || process.env.OAUTH_CONTAINER_RUNTIME !== '1') throw Error('CONTAINER_HTTP_REQUIRED');
  const proxy = new URL(proxyURL); if (proxy.protocol !== 'http:') throw Error('HTTP_PROXY_REQUIRED');
  const jar = path.join(work, 'protocol-cookie-jar'), context = { topLevelSite: 'https://openai.com', hasCrossSiteAncestor: false }, tuples = new Set(), selected = [], meta = [];
  for (const c of browserCookies) {
    if (!['auth.openai.com', 'openai.com'].includes(c.domain.replace(/^\./, ''))) continue;
    const one = projectBrowserCookies({ cookies: [c], requestURL: AUTH + (c.path || '/'), ...context, method: 'GET', topLevelNavigation: true }).cookies;
    if (!one.length) continue;
    const p = one[0], tuple = p.domain + '\n' + p.path + '\n' + p.name;
    if (tuples.has(tuple)) throw Error('HTTP_COOKIE_EXPORT_AMBIGUOUS');
    tuples.add(tuple); selected.push(p);
    meta.push({ name: c.name, domain: c.domain, path: c.path, hostOnly: !c.domain.startsWith('.'), secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite || null, expires: c.expires, session: c.session, partitionKey: c.partitionKey || null, valueFingerprint: fingerprint(c.value) });
  }
  if (selected.filter(c => c.name === 'cf_clearance' && c.domain.replace(/^\./, '') === 'auth.openai.com').length !== 1) throw Error('HTTP_CLEARANCE_EXPORT_REQUIRED');
  const serialize = cookies => Buffer.from('# Netscape HTTP Cookie File\n' + cookies.map(c => [`${c.httpOnly ? '#HttpOnly_' : ''}${c.domain}`, c.includeSubdomains ? 'TRUE' : 'FALSE', c.path, c.secure ? 'TRUE' : 'FALSE', Math.max(0, Math.floor(c.expires || 0)), c.name, c.value].join('\t')).join('\n') + '\n');
  fs.writeFileSync(jar, serialize(selected), { flag: 'wx', mode: 0o600 });
  report.protocolContinuation = { enabled: true, scope: 'Same original OAuth URL/state/PKCE and server Cookie value; explicit switch from native browser document headers to standard HTTP GET without Sec-Fetch. No claim that browser natural navigation or clearance necessity was proved.', processPlatform: process.platform, allExecutionInsideContainer: true, source: 'Fresh native Linux Chromium Storage', cookieContext: context, cookies: meta, cookieExportFingerprint: fingerprint(fs.readFileSync(jar)), userAgent, documentFetchMetadataSynthesized: false, events: [] };
  progress('http_handover', 'succeeded');
  let sequence = 0;
  async function request({ url, method = 'GET', headers = {}, body, follow = false, label }) {
    const stage = stageByLabel[label] || 'login_page'; progress(stage, 'started');
    if (signal?.aborted) throw Error('ABORTED');
    const destination = new URL(url); if (destination.origin !== AUTH || destination.username || destination.password || destination.hash) throw Error('HTTP_AUTH_TARGET_REJECTED');
    const prefix = 'protocol-' + (++sequence), output = path.join(work, prefix + '.body'), headerFile = path.join(work, prefix + '.headers'), bodyFile = path.join(work, prefix + '.input'), before = fs.readFileSync(jar);
    const base = { 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': userAgent, ...headers };
    const cfg = ['silent', 'show-error', 'http1.1', 'connect-timeout = 10', 'max-time = 40', 'max-filesize = 2097152', 'proto-redir = "=https"', `proxy = ${JSON.stringify(proxy.origin)}`, 'noproxy = ""', ...(proxy.username || proxy.password ? [`proxy-user = ${JSON.stringify(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password))}`] : []), `url = ${JSON.stringify(url)}`, `request = ${JSON.stringify(method)}`, `cookie = ${JSON.stringify(jar)}`, `cookie-jar = ${JSON.stringify(jar)}`, `dump-header = ${JSON.stringify(headerFile)}`, `output = ${JSON.stringify(output)}`, 'write-out = "%{http_code}\\n%{url_effective}"', ...Object.entries(base).map(([name, value]) => { if (!/^[A-Za-z0-9-]+$/.test(name) || /[\r\n\x00]/.test(value)) throw Error('HTTP_HEADER_REJECTED'); return 'header = ' + JSON.stringify(name + ': ' + value); })];
    if (follow) cfg.push('location', 'max-redirs = 12');
    if (body !== undefined) { fs.writeFileSync(bodyFile, body, { flag: 'wx', mode: 0o600 }); cfg.push(`data-binary = ${JSON.stringify('@' + bodyFile)}`); }
    let stderrBytes = 0, stdout = '';
    const result = await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/curl', ['--disable', '--config', '-'], { stdio: ['pipe', 'pipe', 'pipe'] }); let killTimer;
      const abort = () => { child.kill('SIGTERM'); if (!killTimer) killTimer = setTimeout(() => child.kill('SIGKILL'), 1500); };
      const timer = setTimeout(abort, 43000); signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
      child.stdout.on('data', b => { stdout += b; if (stdout.length > 16384) child.kill('SIGKILL'); }); child.stderr.on('data', b => stderrBytes += b.length);
      child.stdin.on('error', () => {}); child.stdin.end(cfg.join('\n') + '\n');
      const cleanup = () => { clearTimeout(timer); if (killTimer) clearTimeout(killTimer); signal?.removeEventListener('abort', abort); };
      child.once('error', () => { cleanup(); progress(stage, 'failed', {}, 'HTTP_CURL_START_FAILED'); reject(Error('HTTP_CURL_START_FAILED')); });
      child.once('close', exit => { cleanup(); resolve({ exit }); });
    });
    const response = fs.existsSync(output) ? fs.readFileSync(output) : Buffer.alloc(0), header = fs.existsSync(headerFile) ? fs.readFileSync(headerFile, 'latin1') : '', blocks = header.split(/\r?\n\r?\n/).filter(s => s.startsWith('HTTP/')), last = blocks.at(-1) || '';
    const status = Number(stdout.split(/\r?\n/)[0]), finalURL = stdout.slice(stdout.indexOf('\n') + 1).trim(), isChallenge = /^cf-mitigated:\s*challenge/im.test(last) || response.subarray(0, 8192).includes(Buffer.from('window._cf_chl_opt')), after = fs.readFileSync(jar);
    report.protocolContinuation.events.push({ label, method, path: destination.pathname, status, curlExit: result.exit, stderrBytes, challenge: isChallenge, cookieInputFingerprint: fingerprint(before), cookieOutputFingerprint: fingerprint(after), bodyBytes: response.length, responseSHA256: createHash('sha256').update(response).digest('hex'), sameOriginalURL: label === 'authorize' ? report.protocolOriginalURLFingerprint === fingerprint(url) : undefined });
    for (const file of [output, headerFile, bodyFile]) if (fs.existsSync(file)) { if (path.dirname(file) !== work) throw Error('HTTP_FILE_CLEANUP_IDENTITY'); fs.unlinkSync(file); }
    const details = { ...(status >= 100 && status <= 599 ? { httpStatus: status } : {}), ...(Number.isInteger(result.exit) ? { exitCode: result.exit } : {}), requestCount: sequence };
    const fail = code => { progress(stage, 'failed', details, code); throw Error(code); };
    if (signal?.aborted) fail('ABORTED');
    if (result.exit !== 0) fail([35, 51, 58, 60].includes(result.exit) ? 'TLS_ERROR' : result.exit === 28 ? 'HTTP_REQUEST_TIMEOUT' : 'HTTP_PROTOCOL_TRANSPORT_FAILED');
    if (status === 407) fail('PROXY_AUTH_FAILED');
    if (status === 429) fail('RATE_LIMITED');
    if (isChallenge) fail('HTTP_PROTOCOL_CHALLENGED');
    if (status < 200 || status >= 300) {
      if (response.subarray(0, 8192).includes(Buffer.from('unsupported_country_region_territory'))) fail('UNSUPPORTED_COUNTRY_REGION_TERRITORY');
      if (status === 401 && label === 'password') fail('INVALID_CREDENTIALS');
      if (status === 401 && label === 'mfa_verify') fail('INVALID_TOTP');
      fail(status === 401 ? 'HTTP_UNAUTHORIZED' : status === 403 ? 'HTTP_FORBIDDEN' : 'HTTP_PROTOCOL_REJECTED');
    }
    if (new URL(finalURL).origin !== AUTH) fail('HTTP_FINAL_ORIGIN_REJECTED');
    // Completion is emitted only after the expected business body is checked.
    return { body: response, finalURL, status, details, stage };
  }
  async function bootstrap(authorizationURL) {
    report.protocolOriginalURLFingerprint = fingerprint(authorizationURL);
    const r = await request({ url: authorizationURL, label: 'authorize', headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Upgrade-Insecure-Requests': '1' }, follow: true });
    if (!r.body.includes(Buffer.from('bootstrap-inert-script'))) { progress('login_page', 'failed', r.details, 'HTTP_PROTOCOL_NOT_BUSINESS_PAGE'); throw Error('HTTP_PROTOCOL_NOT_BUSINESS_PAGE'); }
    report.protocolContinuation.businessBootstrapVerified = true; progress('login_page', 'succeeded', r.details); return r;
  }
  async function login({ authorizationURL, expectedState, email, password, totpSecret }) {
    const first = await bootstrap(authorizationURL), match = first.body.toString().match(/documentNavigationId["':\\]+([0-9a-f-]{36})/i), navigationID = match?.[1] || randomUUID(), sentinel = '{"e":"k9d4s6v3b2"}';
    const post = async (endpoint, referer, value, label, withSentinel = false) => {
      const r = await request({ url: AUTH + '/api/accounts/' + endpoint, method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: AUTH, Referer: referer, 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin', 'x-access-flow-invocation-id': randomUUID(), 'x-openai-document-navigation-id': navigationID, ...(withSentinel ? { 'OpenAI-Sentinel-Token': sentinel } : {}) }, body: Buffer.from(JSON.stringify(value)), label });
      let continuation; try { continuation = JSON.parse(r.body.toString()); } catch { progress(r.stage, 'failed', r.details, 'HTTP_PROTOCOL_NOT_JSON'); throw Error('HTTP_PROTOCOL_NOT_JSON'); }
      progress(r.stage, 'succeeded', r.details); return continuation;
    };
    let c = await post('authorize/continue', first.finalURL, { username: { kind: 'email', value: email } }, 'continue', true); report.submittedLoginSteps.push('email');
    c = await post('password/verify', c.continue_url, { password }, 'password', true); report.submittedLoginSteps.push('password');
    const factors = [...(c.page?.payload?.factors || []), ...(c['oai-client-auth-session']?.mfa_factors || [])], factorID = c.page?.payload?.factor_id || factors.find(f => f.factor_type === 'totp')?.id;
    if (!factorID) throw Error('HTTP_MFA_STEP_UNSUPPORTED');
    const referer = AUTH + '/mfa-challenge/' + encodeURIComponent(factorID);
    await post('mfa/issue_challenge', referer, { id: factorID, type: 'totp', force_fresh_challenge: false }, 'mfa_issue');
    const remaining = 30 - Math.floor(Date.now() / 1000) % 30;
    if (remaining < 5) { progress('totp_wait', 'started'); progress('totp_wait', 'waiting', { retryAfterSeconds: remaining + 1 }); await new Promise(resolve => setTimeout(resolve, (remaining + 1) * 1000)); if (signal?.aborted) throw Error('ABORTED'); progress('totp_wait', 'succeeded'); }
    else progress('totp_wait', 'skipped');
    if (signal?.aborted) throw Error('ABORTED');
    c = await post('mfa/verify', referer, { id: factorID, type: 'totp', code: generateTOTP(totpSecret) }, 'mfa_verify'); report.submittedLoginSteps.push('totp');
    let workspaceObserved = false;
    for (let i = 0; i < 4; i++) {
      if (c.continue_url) { const u = new URL(c.continue_url); if (u.origin === 'http://localhost:1455') { if (!workspaceObserved) progress('workspace_select', 'skipped'); progress('callback_validate', 'started'); try { const result = parseCallback(u.href, expectedState); report.protocolContinuation.stateValidatedBySameCaller = true; progress('callback_validate', 'succeeded'); return result; } catch (e) { progress('callback_validate', 'failed', {}, e.message); throw e; } } }
      if (c.page?.type === 'sign_in_with_chatgpt_codex_consent') { workspaceObserved = true; const s = c['oai-client-auth-session'] || {}, workspace = s.current_workspace_id || s.workspaces?.[0]?.id; if (!workspace) throw Error('HTTP_WORKSPACE_MISSING'); c = await post('workspace/select', AUTH + '/sign-in-with-chatgpt/codex/consent', { workspace_id: workspace }, 'workspace'); continue; }
      throw Error('HTTP_FINAL_STEP_UNSUPPORTED');
    }
    throw Error('HTTP_PROTOCOL_STEP_LIMIT');
  }
  return { bootstrap, login, close() { if (path.dirname(jar) !== work) throw Error('HTTP_JAR_CLEANUP_IDENTITY'); if (fs.existsSync(jar)) fs.unlinkSync(jar); report.protocolContinuation.jarDeleted = !fs.existsSync(jar); } };
}
module.exports = { createNativeHTTPContinuation };
