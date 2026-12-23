'use strict';
// Docker-contained native browser probe/runner. Input JSON is read once from
// stdin. The report contains no passwords, OTP seeds, codes, tokens or cookies.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createProgressReporter } = require('./lib/progress.cjs');
const { explainError } = require('./lib/errors-zh.cjs');
const { captureFailureEvidence } = require('./lib/failure-evidence.cjs');
let activeProgressReporter;
function publicError(code) { return explainError(code); }
const { genuineAuthChallengeObserved, matchClearanceIssuer, callbackRequestAllowed, challengeOperationPassed } = require('./lib/native-policy.cjs');
const { launchNativeBrowser, delay } = require('./lib/native-cdp.cjs');
const { runCleanupSteps } = require('./lib/cleanup.cjs');
const { createNativeHTTPContinuation } = require('./lib/native-http-continuation.cjs');
const { CLIENT_ID, REDIRECT_URI, createOAuthSession, parseCallback, generateTOTP, createAccountExport } = require('./lib/native-oauth.cjs');

async function boundedInput() { const chunks = []; let bytes = 0; for await (const b of process.stdin) { bytes += b.length; if (bytes > 65536) throw Error('INPUT_LIMIT'); chunks.push(b); } const text = Buffer.concat(chunks).toString('utf8'); return JSON.parse(text); }
function outputPath(dir, filename) { const file = path.resolve(dir, filename); if (path.dirname(file) !== path.resolve(dir) || fs.existsSync(file)) throw Error('FRESH_OUTPUT_FILE_REQUIRED'); return file; }
function sanitizeError(e) { return typeof e?.message === 'string' && /^[A-Z0-9_]+$/.test(e.message) ? e.message : 'RUNTIME_OPERATION_FAILED'; }

async function exchangeToken({ code, verifier, proxyURL, work, report, signal, onProgress = () => {} }) {
  onProgress('token_exchange', 'started');
  const proxy = new URL(proxyURL), form = new URLSearchParams({ grant_type: 'authorization_code', client_id: CLIENT_ID, code, redirect_uri: REDIRECT_URI, code_verifier: verifier });
  const bodyFile = path.join(work, 'token-form.once'); fs.writeFileSync(bodyFile, form.toString(), { flag: 'wx', mode: 0o600 });
  const responseFile = path.join(work, 'token-response.once');
  const config = ['silent', 'show-error', 'connect-timeout = 10', 'max-time = 45', 'max-filesize = 131072', 'request = "POST"', 'url = "https://auth.openai.com/oauth/token"', `proxy = ${JSON.stringify(proxy.origin)}`, 'noproxy = ""', ...(proxy.username || proxy.password ? [`proxy-user = ${JSON.stringify(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password))}`] : []), 'header = "Content-Type: application/x-www-form-urlencoded"', 'header = "Accept: application/json"', 'header = "User-Agent: sub2api-container-oauth/1.0"', `output = ${JSON.stringify(responseFile)}`, 'write-out = "%{http_code}"', `data-binary = ${JSON.stringify('@' + bodyFile)}`].join('\n') + '\n';
  return await new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/curl', ['--disable', '--config', '-'], { stdio: ['pipe', 'pipe', 'pipe'] }); let stdout = Buffer.alloc(0), stderrBytes = 0, finished = false;
    let killTimer;
    const abort = () => { child.kill('SIGTERM'); if (!killTimer) killTimer = setTimeout(() => child.kill('SIGKILL'), 1500); };
    const timer = setTimeout(abort, 48000); signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    child.stdout.on('data', b => { stdout = Buffer.concat([stdout, b]); if (stdout.length > 131072) child.kill('SIGKILL'); });
    child.stderr.on('data', b => { stderrBytes += b.length; }); child.stdin.on('error', () => {}); child.stdin.end(config);
    const cleanup = () => { if (finished) return; finished = true; clearTimeout(timer); if (killTimer) clearTimeout(killTimer); signal?.removeEventListener('abort', abort); if (fs.existsSync(bodyFile)) fs.unlinkSync(bodyFile); };
    child.once('error', () => { cleanup(); reject(Error('TOKEN_CURL_START_FAILED')); });
    child.once('close', exit => { cleanup(); const httpStatus = Number(stdout.toString('utf8')); const response = fs.existsSync(responseFile) ? fs.readFileSync(responseFile) : Buffer.alloc(0); if (fs.existsSync(responseFile)) fs.unlinkSync(responseFile); report.tokenExchange = { processPlatform: process.platform, containerRuntime: true, exitCode: exit, httpStatus, stderrBytes, responseBytes: response.length, codeVerifierInCommandLine: false, requestUserAgent: 'sub2api-container-oauth/1.0', sameProxyServer: true, sameExitIPVerified: false }; const details = { ...(httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : {}), ...(Number.isInteger(exit) ? { exitCode: exit } : {}) }; const fail = code => { onProgress('token_exchange', 'failed', details, code); reject(Error(code)); }; if (signal?.aborted) { fail('ABORTED'); return; } if (exit !== 0) { fail([35, 51, 58, 60].includes(exit) ? 'TLS_ERROR' : exit === 28 ? 'HTTP_REQUEST_TIMEOUT' : 'TOKEN_TRANSPORT_FAILED'); return; } if (httpStatus !== 200) { fail(httpStatus === 429 ? 'RATE_LIMITED' : httpStatus === 407 ? 'PROXY_AUTH_FAILED' : 'TOKEN_HTTP_REJECTED'); return; } let token; try { token = JSON.parse(response.toString('utf8')); } catch { fail('TOKEN_RESPONSE_NOT_JSON'); return; } onProgress('token_exchange', 'succeeded', details); resolve(token); });
  });
}
async function main() {
  const progress = createProgressReporter(); activeProgressReporter = progress;
  const onProgress = (stage, state, details, errorCode) => progress.emit(stage, state, details, errorCode);
  onProgress('preparing', 'started');
  let input; try { input = await boundedInput(); } catch (e) { throw Error(e.message === 'INPUT_LIMIT' ? 'INPUT_LIMIT' : 'WORKER_INPUT_INVALID'); }
  if (!['challenge', 'login'].includes(input.mode)) throw Error('MODE_REQUIRED');
  if (process.platform !== 'linux' || process.env.OAUTH_CONTAINER_RUNTIME !== '1' || !fs.existsSync('/.dockerenv')) throw Error('LINUX_CONTAINER_REQUIRED');
  const mode = input.mode, proxyURL = require('./web/proxy-template.js').expandProxyTemplate(input.proxyURL, input.email);
  input.proxyURL = proxyURL;
  const p = new URL(proxyURL); if (p.protocol !== 'http:' || !p.hostname || p.pathname !== '/' || p.search || p.hash) throw Error('HTTP_PROXY_REQUIRED');
  const timeoutMS = input.timeoutMS ?? (mode === 'login' ? 240000 : 100000);
  if (!Number.isInteger(timeoutMS) || timeoutMS < 10000 || timeoutMS > 300000) throw Error('BOUNDED_TIMEOUT_REQUIRED');
  if (mode === 'login' && (typeof input.email !== 'string' || !input.email.includes('@') || typeof input.password !== 'string' || !input.password || typeof input.totpSecret !== 'string')) throw Error('TRANSIENT_LOGIN_FIELDS_REQUIRED');
  const directory = path.resolve(input.outputDirectory || '/output'); if (!fs.statSync(directory).isDirectory()) throw Error('OUTPUT_DIRECTORY_REQUIRED');
  const reportFile = outputPath(directory, 'verification.json'), screenshot = outputPath(directory, 'browser-final.png'), accountFile = outputPath(directory, 'account.json');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-container-run-')); fs.chmodSync(work, 0o700);
  const controller = new AbortController(); let deadlineTriggered = false, manualCancelled = false;
  const timer = setTimeout(() => { deadlineTriggered = true; controller.abort(); }, timeoutMS), onSignal = () => { manualCancelled = true; controller.abort(); }; process.once('SIGTERM', onSignal); process.once('SIGINT', onSignal);
  const session = createOAuthSession();
  const report = { schema: 'docker-native-headless-oauth-v1', objective: 'Docker内真实挑战验证与账号JSON', startedAt: new Date().toISOString(), mode, nodePlatform: process.platform, nodeArch: process.arch, kernel: os.release(), uid: process.getuid(), allExecutionInsideContainer: true, WindowsBrowserUsed: false, hostHTTPBridgeUsed: false, secretInputViaStdin: true, originalPageScriptsModified: false, stealthPluginsUsed: false, navigatorOverridesInstalled: false, pages: [], interactions: [], submittedLoginSteps: [], jsonGenerated: false, challengeCompletionObserved: false };
  report.progressEvents = progress.events;
  onProgress('preparing', 'succeeded');
  const abortError = () => manualCancelled ? 'USER_CANCELLED' : deadlineTriggered && ['authorize', 'challenge_wait', 'challenge_interaction', 'clearance_verify'].includes(progress.currentStage) ? 'CF_CHALLENGE_TIMEOUT' : deadlineTriggered ? 'OAUTH_TIMEOUT' : 'ABORTED';
  let browser, callbackServer, callback = null, protocolContinuation, failureStage = null;
  try {
    if (mode === 'login') {
      callbackServer = http.createServer((req, res) => { if (!callbackRequestAllowed({ method: req.method, host: req.headers.host, alreadyAccepted: !!callback })) { report.callbackRejectedCount = (report.callbackRejectedCount || 0) + 1; res.writeHead(400).end('Callback rejected.'); return; } try { onProgress('callback_validate', 'started'); callback = parseCallback(req.url, session.state); onProgress('callback_validate', 'succeeded'); res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('OAuth callback received.'); } catch (e) { report.callbackRejectedCount = (report.callbackRejectedCount || 0) + 1; res.writeHead(400, { 'content-type': 'text/plain' }).end('Callback rejected.'); } });
      await new Promise((resolve, reject) => { callbackServer.once('error', () => reject(Error('CALLBACK_PORT_UNAVAILABLE'))); callbackServer.listen(1455, '127.0.0.1', resolve); });
    }
    browser = await launchNativeBrowser({ chromePath: input.chromePath || '/usr/bin/chromium', proxyURL, noSandbox: input.noSandbox === true, transport: input.transport || 'native', report, signal: controller.signal, onProgress });
    const initialCookies = await browser.cookies(); report.initialAuthClearanceAbsent = !initialCookies.some(c => c.name === 'cf_clearance' && c.domain.replace(/^\./, '') === 'auth.openai.com');
    if (!report.initialAuthClearanceAbsent) throw Error('STALE_CLEARANCE_PRESENT');
    report.actualNavigatorUA = await browser.evaluate('navigator.userAgent'); report.actualNavigatorMatchesHTTPUA = report.actualNavigatorUA === report.browser.userAgent;
    await browser.navigate(session.authorizationURL);
    const clickState = { attempted: false, completed: false }; let last = '', lastActionAt = 0, loginReady = false;
    const fieldState = () => browser.evaluate(`JSON.stringify({origin:location.origin,path:location.pathname,challenge:!!window._cf_chl_opt,email:!!document.querySelector('input[type="email"],input[name="username"]'),password:!!document.querySelector('input[type="password"]'),otp:!!document.querySelector('input[autocomplete="one-time-code"],input[name="code"],input[name="otp"]'),invalidCredentials:/incorrect password|invalid password|密码不正确|密码错误/i.test(document.body?.innerText||''),invalidCode:/invalid code|incorrect code|验证码无效|验证码不正确/i.test(document.body?.innerText||''),unsupportedRegion:/unsupported_country_region_territory/.test(document.body?.innerText||'')})`);
    const fillAndSubmit = async (selector, value) => { await browser.evaluate(`(()=>{if(location.origin!=='https://auth.openai.com')throw Error('FORM_ORIGIN_REJECTED');const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled||!e.form)throw Error('FORM_UNAVAILABLE');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));e.form.requestSubmit();return true;})()`); };
    const start = Date.now();
    while (!controller.signal.aborted && !callback) {
      await delay(1000); if (controller.signal.aborted) break; if (report.browserSetupFailure || report.proxyAuthentication.handlerFailed) throw Error('BROWSER_SESSION_SETUP_FAILED');
      let page; try { page = JSON.parse(await fieldState()); } catch { continue; }
      const key = JSON.stringify(page); if (key !== last) { report.pages.push({ ...page, at: new Date().toISOString() }); last = key; }
      if (report.navigationFailureCode) throw Error(report.navigationFailureCode);
      if (report.accountFailureCode) throw Error(report.accountFailureCode);
      if (!protocolContinuation && page.challenge) onProgress('challenge_wait', 'waiting', { elapsedMs: Date.now() - start });
      if (page.unsupportedRegion) throw Error('UNSUPPORTED_COUNTRY_REGION_TERRITORY'); if (page.invalidCredentials) throw Error('INVALID_CREDENTIALS_IN_BROWSER'); if (page.invalidCode) throw Error('INVALID_TOTP_IN_BROWSER'); if (report.callbackError) throw Error(report.callbackError);
      if (!clickState.attempted && Date.now() - start >= 6000 && (page.challenge || report.network.some(e => e.cfMitigated === 'challenge'))) {
        const click = await browser.clickChallenge(clickState); if (click.performed) report.interactions.push(click);
      }
      if (input.httpContinuation === true && !protocolContinuation && report.interactions.length === 1 && genuineAuthChallengeObserved(report.network)) {
        const observedCookies = await browser.cookies(), clearance = matchClearanceIssuer(observedCookies, report.clearanceIssuance || [], browser.fp);
        if (clearance.present && clearance.issuerLinked) {
          onProgress('challenge_wait', 'succeeded'); onProgress('clearance_verify', 'succeeded');
          protocolContinuation = createNativeHTTPContinuation({ work, proxyURL, userAgent: report.actualNavigatorUA, browserCookies: observedCookies, report, fingerprint: browser.fp, signal: controller.signal, onProgress });
          report.protocolSwitchVerifiedAfterRealChallenge = true;
          if (mode === 'challenge') { await protocolContinuation.bootstrap(session.authorizationURL); report.loginPageReached = true; report.loginPageReachedBy = 'same-container native HTTP continuation'; break; }
          callback = await protocolContinuation.login({ authorizationURL: session.authorizationURL, expectedState: session.state, email: input.email, password: input.password, totpSecret: input.totpSecret });
          report.callbackSource = 'same-container HTTP accounts continuation; callback URL parsed and exact state checked, not fetched'; break;
        }
      }
      loginReady = page.origin === 'https://auth.openai.com' && page.email && !page.challenge && page.path.startsWith('/log-in');
      if (loginReady) { onProgress('login_page', 'succeeded'); if (!genuineAuthChallengeObserved(report.network)) { onProgress('challenge_wait', 'skipped'); onProgress('challenge_interaction', 'skipped'); onProgress('clearance_verify', 'skipped'); } }
      if (loginReady && mode === 'challenge') { report.loginPageReached = true; break; }
      if (mode !== 'login' || page.origin !== 'https://auth.openai.com' || page.challenge || Date.now() - lastActionAt < 4000) continue;
      if (page.password && report.submittedLoginSteps.includes('email')) onProgress('email_submit', 'succeeded');
      if (page.otp && report.submittedLoginSteps.includes('password')) onProgress('password_verify', 'succeeded');
      if (page.password && !report.submittedLoginSteps.includes('password')) { onProgress('password_verify', 'started'); await fillAndSubmit('input[type="password"]', input.password); report.submittedLoginSteps.push('password'); lastActionAt = Date.now(); }
      else if (page.otp && !report.submittedLoginSteps.includes('totp')) { if (Date.now() / 1000 % 30 > 25) { onProgress('totp_wait', 'waiting', { retryAfterSeconds: 31 - Math.floor(Date.now() / 1000) % 30 }); continue; } onProgress('totp_wait', 'succeeded'); onProgress('mfa_verify', 'started'); await fillAndSubmit('input[autocomplete="one-time-code"],input[name="code"],input[name="otp"]', generateTOTP(input.totpSecret)); report.submittedLoginSteps.push('totp'); lastActionAt = Date.now(); }
      else if (page.email && !page.password && !report.submittedLoginSteps.includes('email')) { onProgress('email_submit', 'started'); await fillAndSubmit('input[type="email"],input[name="username"]', input.email); report.submittedLoginSteps.push('email'); lastActionAt = Date.now(); }
      else if (page.path.includes('/consent') && !report.submittedLoginSteps.includes('consent')) { onProgress('workspace_select', 'started'); const clicked = await browser.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].filter(e=>e.getClientRects().length&&!e.disabled&&/^(Continue|Allow|Authorize|Accept|继续|允许|授权|接受)$/i.test(e.innerText.trim()));if(b.length!==1)return false;b[0].click();return true;})()`); if (clicked) { report.submittedLoginSteps.push('consent'); lastActionAt = Date.now(); } }
    }
    if (controller.signal.aborted) { report.deadlineReached = deadlineTriggered; throw Error(abortError()); }
    const cookies = await browser.cookies();
    const clearance = cookies.filter(c => c.name === 'cf_clearance' && c.domain.replace(/^\./, '') === 'auth.openai.com');
    report.genuineChallengeObserved = genuineAuthChallengeObserved(report.network);
    const issuerMatch = matchClearanceIssuer(cookies, report.clearanceIssuance || [], browser.fp);
    report.authClearancePresent = issuerMatch.present; report.clearanceTupleCount = issuerMatch.tupleCount;
    report.clearanceValueServerLinked = issuerMatch.issuerLinked;
    if (issuerMatch.issuerLinked) { onProgress('challenge_wait', 'succeeded'); onProgress('clearance_verify', 'succeeded'); }
    else if (report.genuineChallengeObserved) onProgress('clearance_verify', 'waiting');
    else onProgress('clearance_verify', 'skipped');
    report.challengeCompletionObserved = report.genuineChallengeObserved && report.authClearancePresent && report.clearanceValueServerLinked && (mode === 'challenge' ? report.loginPageReached === true : !!callback?.stateValidated);
    if (mode === 'login') {
      if (!callback) throw Error('OAUTH_CALLBACK_NOT_REACHED'); report.callbackStateValidated = callback.stateValidated;
      const token = await exchangeToken({ code: callback.code, verifier: session.verifier, proxyURL, work, report, signal: controller.signal, onProgress });
      onProgress('export_verify', 'started');
      const exported = createAccountExport(token, input.email), bytes = Buffer.from(JSON.stringify(exported, null, 2) + '\n');
      if (bytes.includes(Buffer.from(input.password)) || bytes.includes(Buffer.from(input.totpSecret))) throw Error('LOGIN_SECRET_IN_EXPORT');
      fs.writeFileSync(accountFile, bytes, { flag: 'wx', mode: 0o600 }); report.jsonGenerated = true;
      report.jsonChecks = { format: exported.type === 'sub2api-data' && exported.version === 1, oneAccount: exported.accounts.length === 1, emailMatches: exported.accounts[0].credentials.email.toLowerCase() === input.email.toLowerCase(), allTokensPresent: !!token.access_token && !!token.refresh_token && !!token.id_token, futureExpiration: Date.parse(exported.accounts[0].credentials.expires_at) > Date.now(), passwordAbsent: true, TOTPSeedAbsent: true, exportedThisRun: Date.parse(exported.exported_at) >= Date.parse(report.startedAt) };
      report.artifact = { path: accountFile, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      const written = fs.readFileSync(accountFile); if (written.length !== bytes.length || createHash('sha256').update(written).digest('hex') !== report.artifact.sha256 || !Object.values(report.jsonChecks).every(Boolean)) throw Error('WORKER_RESULT_INVALID');
      onProgress('export_verify', 'succeeded');
    }
    if (!report.genuineChallengeObserved && input.requireChallenge !== false) throw Error('CF_CHALLENGE_NOT_OBSERVED');
    if (report.genuineChallengeObserved && !report.challengeCompletionObserved) throw Error('CF_CHALLENGE_NOT_COMPLETED');
  } catch (e) {
    const classified = publicError(controller.signal.aborted ? abortError() : sanitizeError(e));
    failureStage = progress.currentStage; report.failureStage = failureStage;
    report.error = classified.code; report.errorZh = classified.messageZh; report.adviceZh = classified.adviceZh; report.retryable = classified.retryable;
    onProgress(failureStage, 'failed', {}, classified.code);
  }
  finally {
    clearTimeout(timer); process.removeListener('SIGTERM', onSignal); process.removeListener('SIGINT', onSignal);
    if (report.error) report.failureEvidence = await captureFailureEvidence({ browser, report, outputDirectory: directory, stage: failureStage || progress.currentStage, errorCode: report.error, sensitiveValues: [input.password, input.totpSecret] });
    onProgress('cleanup', 'started');
    report.cleanup = await runCleanupSteps([
      { name: 'browser', run: async () => { if (browser) { if (mode === 'challenge' && !report.error) { try { await browser.screenshot(screenshot); report.screenshot = screenshot; } catch { report.screenshotUnavailable = true; } } else report.screenshotSuppressedForSecretSafety = true; await browser.close(); } } },
      { name: 'protocol_cookie_jar', run: () => { if (protocolContinuation) protocolContinuation.close(); } },
      { name: 'callback_server', run: async () => { if (callbackServer?.listening) await new Promise(resolve => { callbackServer.close(resolve); callbackServer.closeAllConnections(); }); report.callbackServerClosed = !callbackServer?.listening; } },
      { name: 'private_work', run: () => { if (path.dirname(work) !== os.tmpdir() || !path.basename(work).startsWith('oauth-container-run-')) throw Error('PRIVATE_RUN_CLEANUP_IDENTITY'); fs.rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); report.runWorkDeleted = !fs.existsSync(work); } }
    ]);
    if (!report.cleanup.passed) {
      report.error = report.error || 'RUNTIME_CLEANUP_FAILED'; const classified = publicError(report.error);
      report.errorZh = classified.messageZh; report.adviceZh = classified.adviceZh; report.retryable = classified.retryable;
      onProgress('cleanup', 'failed', {}, 'RUNTIME_CLEANUP_FAILED');
      if (!report.failureEvidence) report.failureEvidence = { available: false, reasonCode: 'SCREENSHOT_NOT_AVAILABLE', reasonZh: '清理阶段失败时浏览器已关闭，无法安全补拍截图。' };
    } else onProgress('cleanup', 'succeeded');
    report.finishedAt = new Date().toISOString(); report.navigationSucceeded = report.loginPageReached === true && !report.error; report.operationSucceeded = mode === 'challenge' ? challengeOperationPassed(report) : report.jsonGenerated && Object.values(report.jsonChecks || {}).every(Boolean) && !report.error && report.cleanup.passed;
    report.proxyIdentitySuppliedToUpstream = report.upstreamProxyConnectRelay?.preemptiveUpstreamAuthenticationConfigured === true && report.upstreamProxyConnectRelay?.upstreamConnectsWithAuthentication > 0 && report.upstreamProxyConnectRelay?.upstreamConnectStatuses.includes(200);
    report.pureDockerChallengeToJSONVerified = mode === 'login' && report.operationSucceeded && report.challengeCompletionObserved && report.proxyIdentitySuppliedToUpstream && report.upstreamProxyConnectRelayCleanup?.closed === true && report.upstreamProxyConnectRelayCleanup?.socketsRemaining === 0 && report.browser?.containerRuntime === true && report.browser?.processExited === true && report.browser?.ownedProcessGroupExited === true && report.browser?.profileDeleted === true && report.callbackServerClosed && report.runWorkDeleted;
    report.containerOAuthToJSONVerified = mode === 'login' && report.operationSucceeded && (!report.genuineChallengeObserved || report.challengeCompletionObserved) && report.upstreamProxyConnectRelayCleanup?.closed === true && report.upstreamProxyConnectRelayCleanup?.socketsRemaining === 0 && report.browser?.containerRuntime === true && report.browser?.processExited === true && report.browser?.ownedProcessGroupExited === true && report.browser?.profileDeleted === true && report.callbackServerClosed && report.runWorkDeleted;
    report.challengeRequirement = input.requireChallenge === false ? 'only-if-encountered' : 'real-challenge-required';
    const accepted = mode !== 'login' || (input.requireChallenge === false ? report.containerOAuthToJSONVerified : report.pureDockerChallengeToJSONVerified);
    if (report.operationSucceeded && accepted) onProgress('completed', 'succeeded');
    else if (!report.error) { const classified = publicError(!report.genuineChallengeObserved ? 'CF_CHALLENGE_NOT_OBSERVED' : !report.challengeCompletionObserved ? 'CF_CHALLENGE_NOT_COMPLETED' : 'RUNTIME_CLEANUP_FAILED'); report.error = classified.code; report.errorZh = classified.messageZh; report.adviceZh = classified.adviceZh; report.retryable = classified.retryable; onProgress(failureStage || 'cleanup', 'failed', {}, classified.code); }
    const text = JSON.stringify(report, null, 2) + '\n'; for (const v of [input.password, input.totpSecret]) if (typeof v === 'string' && v && text.includes(v)) throw Error('LOGIN_SECRET_IN_REPORT');
    if (text.includes(proxyURL) || text.includes(session.verifier) || text.includes(session.state)) throw Error('PRIVATE_FLOW_IN_REPORT');
    fs.writeFileSync(reportFile, text, { flag: 'wx', mode: 0o600 }); fs.readFileSync(reportFile);
    input.password = ''; input.totpSecret = ''; input.proxyURL = ''; session.verifier = ''; session.state = '';
    console.log(JSON.stringify({ report: reportFile, operationSucceeded: report.operationSucceeded, genuineChallengeObserved: report.genuineChallengeObserved || false, challengeCompletionObserved: report.challengeCompletionObserved, jsonGenerated: report.jsonGenerated, pureDockerChallengeToJSONVerified: report.pureDockerChallengeToJSONVerified, containerOAuthToJSONVerified: report.containerOAuthToJSONVerified, error: report.error || null, errorZh: report.errorZh || null, adviceZh: report.adviceZh || null, retryable: report.retryable ?? false }));
    if (!report.operationSucceeded || !accepted) process.exitCode = 1;
  }
}
main().catch(e => {
  const classified = publicError(sanitizeError(e));
  if (activeProgressReporter) activeProgressReporter.emit(activeProgressReporter.currentStage, 'failed', {}, classified.code);
  console.log(JSON.stringify({ operationSucceeded: false, pureDockerChallengeToJSONVerified: false, error: classified.code, errorZh: classified.messageZh, adviceZh: classified.adviceZh, retryable: classified.retryable }));
  process.exitCode = 1;
});
