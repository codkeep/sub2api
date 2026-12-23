'use strict';
// Native Linux Chromium networking, scoped process ownership, no stealth or
// response replacement. CDP is bound only inside the owning container.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomBytes, createHmac } = require('node:crypto');
const { createAuthenticatedConnectRelay } = require('./authenticated-connect-relay.cjs');
const { validationErrorSummary } = require('./validation-error-summary.cjs');
const { proxyChallengeMatches } = require('./native-policy.cjs');
const { locateCheckbox, clickOnce } = require('./checkbox.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const accountStages = Object.freeze({ '/api/accounts/authorize/continue': 'email_submit', '/api/accounts/password/verify': 'password_verify', '/api/accounts/mfa/issue_challenge': 'mfa_issue', '/api/accounts/mfa/verify': 'mfa_verify', '/api/accounts/workspace/select': 'workspace_select' });
const safePath = p => p.startsWith('/cdn-cgi/challenge-platform/') ? '/cdn-cgi/challenge-platform/[opaque]' : p.startsWith('/turnstile/') ? '/turnstile/[opaque]' : p;

async function launchNativeBrowser({ navigationOrigins = ['https://auth.openai.com'], chromePath, proxyURL, email, noSandbox = false, transport = 'native', report, signal, onProgress = () => {} }) {
  if (!Array.isArray(navigationOrigins) || navigationOrigins.some(origin => !['https://auth.openai.com', 'https://chatgpt.com'].includes(origin))) throw Error('START_ORIGIN_REJECTED');
  const allowed = new Set(['https://auth.openai.com', 'https://challenges.cloudflare.com', ...navigationOrigins]);
  const allowedHosts = [...new Set([...allowed].map(origin => new URL(origin).hostname).concat('cdn.oaistatic.com'))];
  const progress = (stage, state, details = {}, errorCode) => onProgress(stage, state, details, errorCode);
  progress('browser_start', 'started');
  let observedProxyConnected = false;
  if (!['native', 'http1'].includes(transport)) throw Error('TRANSPORT_MODE_REJECTED');
  if (process.platform !== 'linux') throw Error('LINUX_CONTAINER_REQUIRED');
  if (process.env.OAUTH_CONTAINER_RUNTIME !== '1') throw Error('EXPLICIT_CONTAINER_RUNTIME_REQUIRED');
  if (!path.isAbsolute(chromePath) || !fs.statSync(chromePath).isFile()) throw Error('CHROMIUM_EXECUTABLE_REQUIRED');
  proxyURL = require('../web/proxy-template.js').expandProxyTemplate(proxyURL, email);
  const proxy = new URL(proxyURL);
  if (proxy.protocol !== 'http:' || !proxy.hostname || proxy.pathname !== '/' || proxy.search || proxy.hash) throw Error('HTTP_PROXY_REQUIRED');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-native-chrome-'));
  fs.chmodSync(profile, 0o700);
  fs.mkdirSync(path.join(profile, 'Default'), { mode: 0o700 });
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ credentials_enable_service: false, profile: { password_manager_enabled: false } }), { flag: 'wx', mode: 0o600 });
  const relay = createAuthenticatedConnectRelay({ proxyURL, allowedHosts });
  const relayURL = await relay.listen();
  const args = ['--headless=new', '--window-size=1280,720', '--disable-dev-shm-usage', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-quic', `--user-data-dir=${profile}`, `--proxy-server=${relayURL}`, '--proxy-bypass-list=localhost;127.0.0.1', 'about:blank'];
  if (transport === 'http1') args.unshift('--disable-http2');
  if (noSandbox) args.unshift('--no-sandbox');
  const child = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  let processCloseObserved = false, observedExitSignal = null;
  child.once('close', (_code, signalName) => { processCloseObserved = true; observedExitSignal = signalName || null; });
  const launchError = { code: null };
  child.once('error', e => { launchError.code = e.code; });
  const diagnostics = createHash('sha256'); let diagnosticBytes = 0, browserSandboxDenied = false;
  child.stderr.on('data', b => { diagnosticBytes += b.length; diagnostics.update(b); if (/No usable sandbox|Failed to move to new namespace|SUID sandbox helper/.test(b.toString('utf8'))) browserSandboxDenied = true; });
  report.upstreamProxyConnectRelay = relay.metrics;
  report.browser = { engine: 'Linux Chromium', headless: true, processPlatform: process.platform, processArch: process.arch, nodeVersion: process.version, uid: process.getuid(), browserPID: child.pid, containerRuntime: true, nativeBrowserNetworking: true, requestedTransport: transport, WindowsHostBrowserUsed: false, responseInterceptionUsed: false, sandboxDisabled: noSandbox, sandboxLimit: noSandbox ? 'Explicit container-only no-sandbox mode; browser sandbox unavailable under tested Docker policy, container isolation remains' : null };
  const sessions = new Map(), owners = new Map(), tasks = new Set(), pending = new Map();
  const documentRequests = new Set();
  const authAttempts = new Map(), requestOrigins = new Map(), earlyExtraInfo = new Map(); let socket, sequence = 0, rootSession = '', closed = false, transportClosed = false, rootTarget = '', browserURL = '';
  const hmacKey = randomBytes(32), fp = b => createHmac('sha256', hmacKey).update(b).digest('hex');
  report.network = []; report.targetCoverage = []; report.proxyAuthentication = { configured: !!(proxy.username || proxy.password), challengeCount: 0, suppliedOnlyToProxy: true };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) { reject(Error('CDP_CLOSED')); return; }
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); const e = Error('CDP_TIMEOUT'); e.cdpMethod = method; reject(e); }, 10000);
    pending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); }, method });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const track = promise => { tasks.add(promise); promise.catch(() => {}).finally(() => tasks.delete(promise)); };
  const responseHeaders = headers => Object.entries(headers || {});
  const readHeader = (headers, name) => responseHeaders(headers).find(([key]) => key.toLowerCase() === name)?.[1] || '';
  const observeSetCookies = (headers, url, sessionId, requestId, responseStatus) => {
    let u; try { u = new URL(url); } catch { return; }
    if (!allowed.has(u.origin)) return;
    const values = responseHeaders(headers).filter(([name]) => name.toLowerCase() === 'set-cookie').flatMap(([, value]) => String(value).split('\n'));
    for (const value of values) {
      if (!/^cf_clearance=/i.test(value)) continue;
      const parts = value.split(';'), pair = parts.shift(), offset = pair.indexOf('=');
      const attrs = Object.fromEntries(parts.map(item => { const i = item.indexOf('='); return i < 0 ? [item.trim().toLowerCase(), true] : [item.slice(0, i).trim().toLowerCase(), item.slice(i + 1).trim()]; }));
      report.clearanceIssuance = report.clearanceIssuance || [];
      const observation = { origin: u.origin, responseStatus: Number(responseStatus) || null, domain: String(attrs.domain || u.hostname).replace(/^\./, ''), hostOnly: !attrs.domain, path: String(attrs.path || '/'), valueFingerprint: fp(pair.slice(offset + 1)), secure: attrs.secure === true, httpOnly: attrs.httponly === true, sameSite: attrs.samesite || null, partitioned: attrs.partitioned === true, responseIdentity: fp(sessionId + ':' + requestId) };
      if (!report.clearanceIssuance.some(e => e.responseIdentity === observation.responseIdentity && e.valueFingerprint === observation.valueFingerprint)) { report.clearanceIssuance.push(observation); if (u.origin === 'https://auth.openai.com') progress('clearance_verify', 'started', { ...(Number(responseStatus) >= 100 && Number(responseStatus) <= 599 ? { httpStatus: Number(responseStatus) } : {}) }); }
    }
  };
  function throwIfFailed() {
    if (report.browserSetupFailure || report.proxyAuthentication?.handlerFailed) throw Error('BROWSER_SESSION_SETUP_FAILED');
    if (report.navigationFailureCode || report.accountFailureCode) throw Error(report.navigationFailureCode || report.accountFailureCode);
  }
  function navigationFailed(value) {
    report.documentFailures ||= [];
    if (report.documentFailures.length < 40) report.documentFailures.push({ category: /^net::ERR_[A-Z_]+$/.test(value) ? value : 'OTHER', canceled: false });
    if (!report.navigationFailureCode) {
      report.navigationFailureCode = /PROXY_AUTH/.test(value) || relay.metrics.upstreamConnectStatuses.at(-1) === 407 ? 'PROXY_AUTH_FAILED' : /CERT_|SSL_|TLS_/.test(value) ? 'TLS_ERROR' : 'PROXY_CONNECT_FAILED';
      progress('authorize', 'failed', {}, report.navigationFailureCode);
    }
  }
  const filter = [{ type: 'page' }, { type: 'iframe' }, { type: 'worker' }, { type: 'shared_worker' }, { type: 'service_worker' }, { exclude: true }];
  function onMessage(event) {
    const m = JSON.parse(event.data);
    if (m.id) {
      const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
      if (m.error) { const e = Error('CDP_METHOD_ERROR'); e.cdpMethod = p.method; e.cdpCode = m.error.code; p.reject(e); } else p.resolve(m.result);
      return;
    }
    const sid = m.sessionId;
    if (m.method === 'Target.attachedToTarget') {
      const s = m.params.sessionId, info = m.params.targetInfo;
      if (owners.has(info.targetId)) { track(send('Target.detachFromTarget', { sessionId: s }).catch(() => {})); return; }
      owners.set(info.targetId, s); sessions.set(s, { type: info.type, targetId: info.targetId, parentSession: sid || null, ready: false });
      track((async () => {
        const coverage = { type: info.type, network: false, proxyAuthInterception: false };
        try {
          await send('Network.enable', {}, s); coverage.network = true;
          try { await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }], handleAuthRequests: true }, s); coverage.proxyAuthInterception = true; }
          catch (e) { if (info.type !== 'worker' || e.cdpCode !== -32601) throw e; coverage.workerNativeNetworkOnly = true; }
          await send('Runtime.enable', {}, s);
          if (['page', 'iframe'].includes(info.type)) { await send('Page.enable', {}, s); const ownFrame = (await send('Page.getFrameTree', {}, s)).frameTree.frame; sessions.get(s).ownFrameId = ownFrame.id; await send('DOM.enable', {}, s); await send('Accessibility.enable', {}, s); }
          await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter }, s).catch(e => { if (info.type === 'page' || info.type === 'iframe') throw e; });
          sessions.get(s).ready = true;
          if (info.targetId === rootTarget) rootSession = s;
          await send('Runtime.runIfWaitingForDebugger', {}, s);
        } catch (e) { coverage.setupError = { method: e.cdpMethod || null, code: e.cdpCode ?? null }; report.browserSetupFailure = true; }
        report.targetCoverage.push(coverage);
      })()); return;
    }
    if (m.method === 'Target.detachedFromTarget') { const info = sessions.get(m.params.sessionId); if (info) info.ready = false; return; }
    if (m.method === 'Fetch.requestPaused') { track(send('Fetch.continueRequest', { requestId: m.params.requestId }, sid).catch(e => { report.requestContinueFailures = (report.requestContinueFailures || 0) + 1; })); return; }
    if (m.method === 'Fetch.authRequired') {
      const p = m.params, key = sid + ':' + p.requestId, count = (authAttempts.get(key) || 0) + 1; authAttempts.set(key, count);
      const isProxy = p.authChallenge.source === 'Proxy';
      report.proxyAuthentication.challengeCount++;
      const matchingOrigin = proxyChallengeMatches(p.authChallenge, proxyURL);
      const response = isProxy && matchingOrigin && count <= 2 && (proxy.username || proxy.password) ? { response: 'ProvideCredentials', username: decodeURIComponent(proxy.username), password: decodeURIComponent(proxy.password) } : { response: 'CancelAuth' };
      if (!isProxy || !matchingOrigin) report.proxyAuthentication.originRejected = true;
      track(send('Fetch.continueWithAuth', { requestId: p.requestId, authChallengeResponse: response }, sid).catch(() => { report.proxyAuthentication.handlerFailed = true; })); return;
    }
    if (m.method === 'Network.requestWillBeSent') {
      let target; try { target = new URL(m.params.request.url); } catch { return; }
      if (m.params.type === 'Document' && sid === rootSession && m.params.frameId === sessions.get(rootSession)?.ownFrameId && navigationOrigins.includes(target.origin)) documentRequests.add(sid + ':' + m.params.requestId);
      if (target.origin === 'https://auth.openai.com' && accountStages[target.pathname]) progress(accountStages[target.pathname], 'started');
      return;
    }
    if (m.method === 'Network.responseReceived') {
      const r = m.params.response; let u; try { u = new URL(r.url); } catch { return; }
        if (allowed.has(u.origin)) {
        if (!observedProxyConnected && relay.metrics.upstreamConnectStatuses.includes(200)) { observedProxyConnected = true; progress('proxy_connect', 'succeeded', { httpStatus: 200, requestCount: relay.metrics.upstreamConnectsWithAuthentication }); }
        const isRootDocument = m.params.type === 'Document' && sid === rootSession && m.params.frameId === sessions.get(rootSession)?.ownFrameId;
        if (isRootDocument && navigationOrigins.includes(u.origin)) {
          progress('authorize', r.status === 429 || r.status === 407 ? 'failed' : 'succeeded', { httpStatus: r.status }, r.status === 429 ? 'RATE_LIMITED' : r.status === 407 ? 'PROXY_AUTH_FAILED' : undefined);
          if (r.status === 429) report.navigationFailureCode = 'RATE_LIMITED';
          if (r.status === 407) report.navigationFailureCode = 'PROXY_AUTH_FAILED';
          if (r.status === 403 && readHeader(r.headers, 'cf-mitigated') === 'challenge') progress('challenge_wait', 'waiting');
        }
        if (u.origin === 'https://auth.openai.com' && accountStages[u.pathname]) {
          const stage = accountStages[u.pathname];
          if (r.status >= 200 && r.status < 300) progress(stage, 'succeeded', { httpStatus: r.status });
          else if (r.status >= 400) { const code = r.status === 429 ? 'RATE_LIMITED' : r.status === 407 ? 'PROXY_AUTH_FAILED' : r.status === 401 && stage === 'password_verify' ? 'INVALID_CREDENTIALS' : r.status === 401 && stage === 'mfa_verify' ? 'INVALID_TOTP' : r.status === 401 ? 'HTTP_UNAUTHORIZED' : 'HTTP_PROTOCOL_REJECTED'; report.accountFailureCode = code; progress(stage, 'failed', { httpStatus: r.status }, code); }
        }
        const event = { at: new Date().toISOString(), origin: u.origin, path: safePath(u.pathname), methodResource: m.params.type, mainFrameDocument: m.params.type === 'Document' && sid === rootSession && m.params.frameId === sessions.get(rootSession)?.ownFrameId, status: r.status, protocol: r.protocol, cfMitigated: readHeader(r.headers, 'cf-mitigated'), responseIdentity: fp(sid + ':' + m.params.requestId) };
        if (m.params.type === 'Document' || u.pathname.startsWith('/api/accounts/') || u.pathname.includes('/challenge-platform/') || event.cfMitigated) report.network.push(event);
        requestOrigins.set(sid + ':' + m.params.requestId, { origin: u.origin, path: u.pathname, status: r.status });
        observeSetCookies(r.headers, r.url, sid, m.params.requestId, r.status);
      } return;
    }
    if (m.method === 'Network.responseReceivedExtraInfo') {
      const key = sid + ':' + m.params.requestId, source = requestOrigins.get(key);
      if (source) observeSetCookies(m.params.headers, source.origin + '/', sid, m.params.requestId, m.params.statusCode || source.status);
      else if (earlyExtraInfo.size < 100) earlyExtraInfo.set(key, { headers: m.params.headers, status: m.params.statusCode });
      return;
    }
    if (m.method === 'Network.loadingFinished') {
      documentRequests.delete(sid + ':' + m.params.requestId);
      const source = requestOrigins.get(sid + ':' + m.params.requestId);
      if (source && source.status >= 400 && source.status < 500 && source.path.includes('/challenge-platform/')) track((async () => {
        try {
          const r = await send('Network.getResponseBody', { requestId: m.params.requestId }, sid);
          const bytes = Buffer.from(r.body || '', r.base64Encoded ? 'base64' : 'utf8');
          const entry = { origin: source.origin, path: safePath(source.path), status: source.status, ...validationErrorSummary(bytes) };
          report.validationErrors = report.validationErrors || []; if (report.validationErrors.length < 40) report.validationErrors.push(entry);
        } catch { report.validationErrorBodyUnavailable = true; }
      })());
      return;
    }
    if (m.method === 'Network.loadingFailed' && m.params.type === 'Document' && documentRequests.has(sid + ':' + m.params.requestId)) {
      documentRequests.delete(sid + ':' + m.params.requestId);
      if (!m.params.canceled) navigationFailed(String(m.params.errorText || ''));
    }
  }
  async function cookies() {
    const { cookies: values = [] } = await send('Storage.getCookies');
    for (const [key, entry] of earlyExtraInfo) { const source = requestOrigins.get(key); if (source) { const i = key.indexOf(':'); observeSetCookies(entry.headers, source.origin + '/', key.slice(0, i), key.slice(i + 1), entry.status || source.status); earlyExtraInfo.delete(key); } }
    report.cookieMetadata = values.filter(c => c.domain.replace(/^\./, '').endsWith('openai.com') || c.domain.replace(/^\./, '').endsWith('cloudflare.com')).map(c => ({ name: c.name, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite || null, partitionKey: c.partitionKey || null, valueFingerprint: fp(c.value) }));
    return values;
  }
  const ownedGroupPIDs = () => fs.readdirSync('/proc').filter(n => /^\d+$/.test(n)).flatMap(n => { try { const stat = fs.readFileSync('/proc/' + n + '/stat', 'utf8'), fields = stat.slice(stat.lastIndexOf(')') + 2).split(' '); return Number(fields[2]) === child.pid ? [Number(n)] : []; } catch { return []; } });
  const signalOwnedGroup = name => { try { process.kill(-child.pid, name); } catch (e) { if (e.code !== 'ESRCH') report.browser.groupSignalError = e.code || 'SIGNAL_ERROR'; } };
  async function close() {
    if (closed) return; closed = true;
    try {
    if (socket?.readyState === WebSocket.OPEN) { try { await send('Browser.close'); report.browser.closeRequested = true; } catch {} socket.close(); }
    const start = Date.now(); while (!processCloseObserved && !launchError.code && Date.now() - start < 5000) await delay(100);
    if (!processCloseObserved && !launchError.code) { signalOwnedGroup('SIGTERM'); await delay(500); }
    if (!processCloseObserved && !launchError.code) { signalOwnedGroup('SIGKILL'); await delay(300); }
    if (ownedGroupPIDs().length) { signalOwnedGroup('SIGTERM'); await delay(300); }
    if (ownedGroupPIDs().length) { signalOwnedGroup('SIGKILL'); await delay(300); }
    report.browser.ownedProcessGroupRemainingPIDs = ownedGroupPIDs(); report.browser.ownedProcessGroupExited = report.browser.ownedProcessGroupRemainingPIDs.length === 0;
    await Promise.allSettled([...tasks]);
    for (const p of pending.values()) p.reject(Error('CDP_CLOSED')); pending.clear();
    transportClosed = processCloseObserved || !!launchError.code;
    report.browser.exitCode = child.exitCode; report.browser.exitSignal = observedExitSignal; report.browser.closeEventObserved = processCloseObserved; report.browser.processExited = transportClosed;
    report.browser.stderrBytes = diagnosticBytes; report.browser.stderrSHA256 = diagnostics.digest('hex');
    if (path.dirname(profile) !== os.tmpdir() || !path.basename(profile).startsWith('oauth-native-chrome-')) throw Error('PROFILE_CLEANUP_IDENTITY');
    if (transportClosed) { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); report.browser.profileDeleted = !fs.existsSync(profile); }
    } finally {
      try {
        if (!processCloseObserved && !launchError.code) { signalOwnedGroup('SIGKILL'); await delay(300); }
        const relayCleanup = await relay.close(); report.upstreamProxyConnectRelayCleanup = relayCleanup;
      } finally { requestOrigins.clear(); earlyExtraInfo.clear(); authAttempts.clear(); documentRequests.clear(); }
    }
  }
  try {
    const activePort = path.join(profile, 'DevToolsActivePort');
    const startupFailure = () => browserSandboxDenied || ['SIGABRT', 'SIGTRAP'].includes(observedExitSignal) ? 'BROWSER_SANDBOX_UNAVAILABLE' : 'CHROMIUM_START_FAILED';
    for (let i = 0; i < 100 && !fs.existsSync(activePort); i++) { if (launchError.code || child.exitCode !== null || processCloseObserved) throw Error(startupFailure()); if (signal?.aborted) throw Error('ABORTED'); await delay(100); }
    if (!fs.existsSync(activePort)) throw Error(processCloseObserved ? startupFailure() : 'CHROMIUM_CDP_UNAVAILABLE');
    const port = fs.readFileSync(activePort, 'utf8').split(/\r?\n/)[0];
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); report.browser.product = version.Browser; report.browser.userAgent = version['User-Agent']; browserURL = version.webSocketDebuggerUrl;
    socket = new WebSocket(browserURL); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    socket.addEventListener('message', onMessage);
    const targets = await send('Target.getTargets'), target = targets.targetInfos.find(t => t.type === 'page' && t.url === 'about:blank');
    if (!target) throw Error('OWNED_BLANK_PAGE_MISSING'); rootTarget = target.targetId;
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter });
    for (let i = 0; i < 100 && !rootSession && !report.browserSetupFailure; i++) await delay(50);
    if (!rootSession || report.browserSetupFailure) throw Error('ROOT_CDP_SETUP_FAILED');
    progress('browser_start', 'succeeded');
    return { send, sessions, rootSession, fp, cookies, close, throwIfFailed,
      async navigate(url) {
        if (!navigationOrigins.includes(new URL(url).origin)) throw Error('START_ORIGIN_REJECTED');
        throwIfFailed(); progress('proxy_connect', 'started'); progress('authorize', 'started');
        const result = await send('Page.navigate', { url }, rootSession);
        if (result.errorText && result.errorText !== 'net::ERR_ABORTED') navigationFailed(result.errorText);
        throwIfFailed(); return result;
      },
      async evaluate(expression) { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, rootSession); if (r.exceptionDetails) throw Error('PAGE_EVALUATION_ERROR'); return r.result.value; },
      async clickChallenge(state) { const target = await locateCheckbox({ send, sessions, rootSession, allowedOrigins: new Set(['https://challenges.cloudflare.com']), namePattern: /^(verify you are human|确认您是人类|验证您是人类)$/i }); if (target.status !== 'located') return { performed: false, status: target.status }; progress('challenge_interaction', 'started'); try { const interaction = await clickOnce({ send, rootSession, location: target, state }); progress('challenge_interaction', 'succeeded'); return interaction; } catch (e) { progress('challenge_interaction', 'failed', {}, e.message); throw e; } },
      async screenshot(file) { const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, rootSession); fs.writeFileSync(file, Buffer.from(r.data, 'base64'), { flag: 'wx', mode: 0o600 }); }
    };
  } catch (e) { await close(); throw e; }
}
module.exports = { launchNativeBrowser, delay, safePath };
