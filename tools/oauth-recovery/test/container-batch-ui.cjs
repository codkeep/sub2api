'use strict';
// Linux-container, network-none UI integration. Every account, credential,
// output token and screenshot below is synthetic. This is NOT real CF proof.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');
const { BatchStore } = require('../lib/batch-store.cjs');
const { BatchScheduler } = require('../lib/batch-scheduler.cjs');
const { createBatchHTTPServer } = require('../lib/batch-http-server.cjs');
const { launchNativeBrowser, delay } = require('../lib/native-cdp.cjs');
const { encodePNG } = require('../lib/png-redaction.cjs');

async function main() {
  if (process.platform !== 'linux' || process.env.OAUTH_CONTAINER_RUNTIME !== '1' || !fs.existsSync('/.dockerenv')) throw Error('LINUX_CONTAINER_REQUIRED');
  const out = path.resolve(process.argv[2] || '/output');
  if (!fs.statSync(out).isDirectory()) throw Error('OUTPUT_DIRECTORY_REQUIRED');
  const reportFile = path.join(out, 'verification.json'); if (fs.existsSync(reportFile)) throw Error('FRESH_REPORT_REQUIRED');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-batch-ui-')); fs.chmodSync(directory, 0o700);
  const key = randomBytes(32), token = randomBytes(32).toString('base64url');
  const oldPassword = 'SYNTHETIC_UI_WRONG_PASSWORD_123', newPassword = 'SYNTHETIC_UI_CORRECTED_PASSWORD_456', otherPassword = 'SYNTHETIC_UI_OTHER_PASSWORD_789';
  const totpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', proxyURL = 'http://fake-user:SYNTHETIC_PROXY_PASSWORD@127.0.0.1:9';
  const failureEmail = 'ui-failure@example.invalid', emails = [failureEmail, 'ui-success-two@example.invalid', 'ui-success-three@example.invalid'];
  const report = { scope: 'Actual headless Linux Chromium UI / SQLite / fake executor / scheduler / local HTTP API closed loop, all synthetic; no external requests, real CF or real account tokens', startedAt: new Date().toISOString(), platform: process.platform, uid: process.getuid(), checks: {}, steps: [], screenshotFiles: [] };
  let store, scheduler, api, browser, endpoint, initialPort, active = 0, maxActive = 0, fakeCalls = 0, correctedCredentialObserved = false;
  const sourcePaths = ['web/index.html', 'web/app.js', 'web/style.css', 'lib/batch-store.cjs', 'lib/batch-scheduler.cjs', 'lib/batch-http-server.cjs', 'lib/native-cdp.cjs', 'lib/png-redaction.cjs'];
  report.sourceIdentities = sourcePaths.map(relative => { const bytes = fs.readFileSync(path.resolve(__dirname, '..', relative)); return { path: 'tools/oauth-recovery/' + relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }; });
  const observedRuntime = [];
  const executor = async ({ taskId, attemptId, credential, runtime, signal, onProgress }) => {
    observedRuntime.push({ taskId, attemptId, ...runtime });
    active++; maxActive = Math.max(maxActive, active); fakeCalls++;
    try {
      let sequence = 0;
      const progress = (stage, state, details = {}) => onProgress({ schema: 'oauth-progress-v1', seq: ++sequence, at: new Date().toISOString(), stage, state, details });
      progress('container_start', 'started'); await delay(200);
      if (signal.aborted) return { success: false, errorCode: 'CANCELLED' };
      progress('container_start', 'succeeded'); progress('browser_start', 'succeeded'); progress('password_verify', 'started', { httpStatus: 200 });
      await delay(550);
      const task = store.getTask(taskId), attemptDirectory = path.join(directory, 'attempts', taskId, attemptId);
      fs.mkdirSync(attemptDirectory, { recursive: true, mode: 0o700 });
      if (credential.email === failureEmail && task.attemptCount === 1) {
        const width = 320, height = 160, pixels = Buffer.alloc(width * height * 4);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const i = (y * width + x) * 4, block = x > 25 && x < 295 && y > 40 && y < 115; pixels[i] = block ? 194 : 245; pixels[i + 1] = block ? 64 : 241; pixels[i + 2] = block ? 64 : 233; pixels[i + 3] = 255; }
        const png = encodePNG({ width, height, pixels });
        fs.writeFileSync(path.join(attemptDirectory, 'failure.png'), png, { flag: 'wx', mode: 0o600 });
        progress('password_verify', 'failed', { httpStatus: 401 });
        return { success: false, errorCode: 'INVALID_CREDENTIALS', failureEvidence: { available: true, redacted: true, filename: 'failure.png', bytes: png.length, sha256: createHash('sha256').update(png).digest('hex'), capturedAt: new Date().toISOString(), stage: 'password_verify' } };
      }
      if (credential.email === failureEmail && task.attemptCount === 2) correctedCredentialObserved = credential.password === newPassword;
      progress('password_verify', 'succeeded', { httpStatus: 200 }); progress('mfa_verify', 'succeeded', { httpStatus: 200 }); progress('export_verify', 'succeeded');
      const resultPath = path.join(attemptDirectory, 'account.json');
      fs.writeFileSync(resultPath, JSON.stringify({ fixture: true, type: 'synthetic-ui-fixture-only', account: credential.email, access_token: 'SYNTHETIC_OUTPUT_TOKEN_NOT_REAL' }) + '\n', { flag: 'wx', mode: 0o600 });
      return { success: true, resultPath };
    } finally { active--; }
  };
  async function startServer(port = 0) {
    store = new BatchStore({ directory, key });
    scheduler = new BatchScheduler({ store, executor, concurrency: 2 }); scheduler.start();
    api = createBatchHTTPServer({ store, scheduler, token }); endpoint = await api.listen({ port });
  }
  async function waitFor(name, predicate, timeoutMS = 16000) {
    const start = Date.now();
    for (;;) { try { if (await predicate()) { report.steps.push({ step: name, completed: true, elapsedMS: Date.now() - start }); return; } } catch {} if (Date.now() - start > timeoutMS) throw Error('UI_STEP_TIMEOUT_' + name.toUpperCase().replace(/[^A-Z0-9]/g, '_')); await delay(100); }
  }
  const evaluate = expression => browser.evaluate(expression);
  const fill = (id, value) => evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e||e.disabled)throw Error('FIXTURE_FIELD_UNAVAILABLE');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
  const click = id => evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e||e.disabled||!e.getClientRects().length)throw Error('FIXTURE_BUTTON_UNAVAILABLE');e.click();return true;})()`);
  async function connect(name) { await fill('access-token', token); await click('connect-button'); await waitFor(name, async () => evaluate(`document.getElementById('connection-label').textContent.includes('已连接')&&!document.getElementById('accounts-input').disabled`)); return evaluate(`document.getElementById('access-token').value===''`); }
  async function safeScreenshot(name) {
    const safe = await evaluate(`['access-token','accounts-input','proxy-template','retry-password','retry-totp','retry-proxy'].every(id=>document.getElementById(id).value==='')`);
    if (!safe) throw Error('UI_SECRET_FIELDS_NOT_CLEARED');
    const file = path.join(out, name + '.png'); if (fs.existsSync(file)) throw Error('SCREENSHOT_COLLISION');
    const metrics = await browser.send('Page.getLayoutMetrics', {}, browser.rootSession);
    const clip = { x: 0, y: 0, width: Math.ceil(metrics.cssContentSize.width), height: Math.min(6000, Math.ceil(metrics.cssContentSize.height)), scale: 1 };
    const captured = await browser.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip }, browser.rootSession);
    const bytes = Buffer.from(captured.data, 'base64'); fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
    report.screenshotFiles.push({ file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), syntheticUIOnly: true, allCredentialInputsConfirmedEmpty: true });
  }
  try {
    await startServer(); initialPort = Number(new URL(endpoint).port);
    browser = await launchNativeBrowser({ chromePath: '/usr/bin/chromium', proxyURL: 'http://127.0.0.1:9', noSandbox: true, report });
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, browser.rootSession);
    await browser.send('Page.navigate', { url: endpoint + '/' }, browser.rootSession);
    await waitFor('ui_dom_ready', async () => evaluate(`document.readyState==='complete'&&!!document.getElementById('connect-button')&&document.title.includes('OAuth')`));
    report.checks.connectedViaRealDOMAndTokenCleared = await connect('first_connect');
    report.checks.nativeLinuxHeadless = report.browser.processPlatform === 'linux' && report.browser.headless && report.browser.uid === 1000;
    report.checks.runtimeNoSandboxDefaultsSafe = await evaluate(`document.getElementById('runtime-no-sandbox').checked===false`);
    await evaluate(`(()=>{document.getElementById('runtime-panel').open=true;return true;})()`);
    await fill('runtime-image', 'sub2api-oauth-headless:dev-v1'); await fill('runtime-timeout', '123');
    await evaluate(`(()=>{for(const [id,value] of [['runtime-no-sandbox',true],['runtime-http-continuation',true]]){const e=document.getElementById(id);if(e.disabled)throw Error('RUNTIME_FIELD_DISABLED');e.checked=value;e.dispatchEvent(new Event('change',{bubbles:true}));}return true;})()`);
    const lines = emails.map((email, i) => [email, i ? otherPassword : oldPassword, totpSecret].join('----')).join('\n');
    await fill('accounts-input', lines); await fill('proxy-template', proxyURL); await click('import-button');
    await waitFor('three_tasks_visible', async () => evaluate(`document.querySelectorAll('#tasks-body tr').length===3`));
    report.checks.importSecretFieldsCleared = await evaluate(`document.getElementById('accounts-input').value===''&&document.getElementById('proxy-template').value===''`);
    report.checks.explicitNoSandboxResetsAfterImport = await evaluate(`document.getElementById('runtime-no-sandbox').checked===false`);
    await waitFor('first_attempts_settled', () => store.listTasks().length === 3 && store.listTasks().every(t => ['failed', 'succeeded'].includes(t.status)));
    await click('refresh-button');
    await waitFor('failed_and_success_counts', async () => evaluate(`document.getElementById('stat-failed').textContent==='1'&&document.getElementById('stat-succeeded').textContent==='2'`));
    const failedTask = store.listTasks().find(t => t.email === failureEmail), firstAttempt = store.listAttempts(failedTask.id)[0];
    report.checks.fakeBoundedConcurrencyObserved = maxActive === 2 && fakeCalls === 3;
    const runtimeMatches = runtime => runtime.image === 'sub2api-oauth-headless:dev-v1' && runtime.timeoutMS === 123000 && runtime.noSandbox === true && runtime.httpContinuation === true && runtime.transport === 'native';
    report.checks.realUIRuntimeReachedAllInitialExecutions = observedRuntime.length === 3 && observedRuntime.every(runtimeMatches);
    await evaluate(`(()=>{const e=document.querySelector('button.account-select[data-task-id="'+${JSON.stringify(failedTask.id)}+'"]');e.click();return true;})()`);
    await waitFor('chinese_reason_and_timeline', async () => evaluate(`document.getElementById('detail-email').textContent===${JSON.stringify(failureEmail)}&&!document.getElementById('failure-panel').hidden&&/密码|凭据/.test(document.getElementById('failure-reason').textContent)&&document.querySelectorAll('#stage-timeline .stage-observation').length>=3`));
    report.failureChineseReason = await evaluate(`document.getElementById('failure-reason').textContent`);
    report.failureChineseAdvice = await evaluate(`document.getElementById('failure-advice').textContent`);
    report.checks.errorReasonExplicitChinese = /密码|凭据/.test(report.failureChineseReason) && /[\u4e00-\u9fff]/.test(report.failureChineseAdvice);
    report.checks.invalidCredentialsRequiresEdit = await evaluate(`document.getElementById('detail-retry-button').disabled&&!document.getElementById('edit-credential-button').disabled`);
    await click('evidence-load-button');
    await waitFor('actual_blob_screenshot_loaded', async () => evaluate(`!document.getElementById('evidence-figure').hidden&&document.getElementById('failure-image').complete&&document.getElementById('failure-image').naturalWidth===320&&document.getElementById('failure-image').src.startsWith('blob:')`));
    report.checks.syntheticFailurePNGDisplayedViaUIAuthenticatedFetch = true;
    await safeScreenshot('ui-failed-attempt');
    await click('edit-credential-button');
    await waitFor('retry_dialog_open', async () => evaluate(`document.getElementById('credential-dialog').open&&document.getElementById('retry-email').value===${JSON.stringify(failureEmail)}`));
    report.checks.retryDoesNotPrefillOldSecrets = await evaluate(`['retry-password','retry-totp','retry-proxy'].every(id=>document.getElementById(id).value==='')`);
    await fill('retry-password', newPassword); await fill('retry-totp', totpSecret); await fill('retry-proxy', proxyURL); await click('save-credential-button');
    await waitFor('second_attempt_success', () => { const t = store.getTask(failedTask.id); return t.status === 'succeeded' && t.attemptCount === 2; });
    await waitFor('retry_dom_settled', async () => evaluate(`!document.getElementById('credential-dialog').open&&document.getElementById('stat-succeeded').textContent==='3'&&document.getElementById('attempt-select').options.length===2&&document.getElementById('detail-status').textContent==='已成功'`));
    const after = store.listAttempts(failedTask.id);
    report.checks.correctedCredentialsReachedFakeExecutor = correctedCredentialObserved;
    report.checks.retryPreservesOriginalTaskRuntime = observedRuntime.length === 4 && runtimeMatches(observedRuntime[3]);
    report.runtimeConfigurationObserved = observedRuntime.map(({ taskId, attemptId, ...runtime }) => runtime);
    report.checks.oldFailedAttemptImmutable = after.length === 2 && after[0].id === firstAttempt.id && after[0].status === 'failed' && after[0].errorCode === 'INVALID_CREDENTIALS' && after[1].status === 'succeeded';
    report.checks.attemptCountIncrementedToTwo = store.getTask(failedTask.id).attemptCount === 2;
    report.checks.retrySecretInputsCleared = await evaluate(`['retry-password','retry-totp','retry-proxy'].every(id=>document.getElementById(id).value==='')`);
    await evaluate(`(()=>{const e=document.getElementById('attempt-select');e.value=${JSON.stringify(firstAttempt.id)};e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
    await waitFor('historical_failure_still_rendered', async () => evaluate(`document.getElementById('detail-status').textContent==='处理失败'&&!document.getElementById('failure-panel').hidden&&/密码|凭据/.test(document.getElementById('failure-reason').textContent)`));
    report.checks.oldFailureSelectableAfterSuccess = true;
    await safeScreenshot('ui-history-after-retry');
    const storedIDs = store.listTasks().map(t => t.id).sort(), attemptsBeforeRestart = after.map(a => ({ id: a.id, number: a.number, status: a.status, errorCode: a.errorCode }));
    report.checks.browserStorageContainsNoSecretPersistence = await evaluate(`localStorage.length===0&&sessionStorage.length===0`);
    await api.close(); await scheduler.stop(); store.close();
    await startServer(initialPort);
    report.checks.recordsSurviveSQLiteCloseAndReopen = JSON.stringify(store.listTasks().map(t => t.id).sort()) === JSON.stringify(storedIDs) && JSON.stringify(store.listAttempts(failedTask.id).map(a => ({ id: a.id, number: a.number, status: a.status, errorCode: a.errorCode }))) === JSON.stringify(attemptsBeforeRestart);
    await browser.send('Page.reload', { ignoreCache: true }, browser.rootSession);
    await waitFor('reload_requires_reauthentication', async () => evaluate(`document.readyState==='complete'&&document.getElementById('connection-label').textContent==='尚未连接'&&document.getElementById('accounts-input').disabled`));
    report.checks.refreshRequiresNewTokenInput = true; report.checks.reconnectedAfterDBRestart = await connect('reconnect_after_restart');
    await waitFor('reloaded_persistent_history_visible', async () => evaluate(`document.querySelectorAll('#tasks-body tr').length===3&&document.getElementById('stat-succeeded').textContent==='3'`));
    await evaluate(`(()=>{document.querySelector('button.account-select[data-task-id="'+${JSON.stringify(failedTask.id)}+'"]').click();return true;})()`);
    await waitFor('persistent_attempt_history_visible', async () => evaluate(`document.getElementById('detail-email').textContent===${JSON.stringify(failureEmail)}&&document.getElementById('attempt-select').options.length===2`));
    report.checks.persistentAttemptHistoryVisibleAfterReconnect = true;
    await safeScreenshot('ui-reloaded-persistent-history');
    const sqlite = fs.readFileSync(path.join(directory, 'batch.sqlite')); const wal = fs.existsSync(path.join(directory, 'batch.sqlite-wal')) ? fs.readFileSync(path.join(directory, 'batch.sqlite-wal')) : Buffer.alloc(0);
    report.checks.sqliteCredentialFieldsAreNotPlaintext = [oldPassword, newPassword, otherPassword, totpSecret, 'SYNTHETIC_PROXY_PASSWORD'].every(v => !sqlite.includes(Buffer.from(v)) && !wal.includes(Buffer.from(v)));
    report.fixtureSummary = { importedTaskCount: 3, fakeExecutionCount: fakeCalls, maximumConcurrentFakeAttempts: maxActive, finalSucceededTasks: store.listTasks().filter(t => t.status === 'succeeded').length, retriedTaskAttemptCount: store.getTask(failedTask.id).attemptCount, historicalFailurePreserved: after[0].status === 'failed', failurePNGWasSynthetic: true };
  } catch (e) { report.error = typeof e.message === 'string' && /^[A-Z0-9_]+$/.test(e.message) ? e.message : 'UI_INTEGRATION_OPERATION_FAILED'; if (browser) { try { report.failureDOM = JSON.parse(await evaluate(`JSON.stringify({readyState:document.readyState,title:document.title,origin:location.origin,path:location.pathname,connection:document.getElementById('connection-label')?.textContent||null,notice:document.getElementById('notice-text')?.textContent||null,taskRows:document.querySelectorAll('#tasks-body tr').length,accessInputEmpty:document.getElementById('access-token')?.value==='',importInputsEmpty:['accounts-input','proxy-template'].every(id=>document.getElementById(id)?.value==='')})`)); } catch { report.failureDOMUnavailable = true; } } }
  finally {
    try { if (browser) await browser.close(); } catch { report.browserCleanupError = true; }
    try { if (api) report.apiCleanup = await api.close(); } catch { report.apiCleanupError = true; }
    try { if (scheduler) await scheduler.stop(); report.schedulerStopped = true; } catch { report.schedulerCleanupError = true; }
    try { if (store) store.close(); report.sqliteClosed = store?.closed === true; } catch { report.sqliteCleanupError = true; }
    key.fill(0);
    if (path.dirname(directory) !== os.tmpdir() || !path.basename(directory).startsWith('oauth-batch-ui-')) throw Error('FIXTURE_CLEANUP_IDENTITY_REJECTED');
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); report.privateFixtureDeleted = !fs.existsSync(directory);
    report.checks.browserProcessAndProfileCleaned = report.browser?.processExited === true && report.browser?.ownedProcessGroupExited === true && report.browser?.profileDeleted === true;
    report.checks.loopbackAndSQLiteFixtureCleaned = report.apiCleanup?.closed === true && report.schedulerStopped === true && report.sqliteClosed === true && report.privateFixtureDeleted === true;
    report.checks.executedReadOnlySourcesStayedStable = report.sourceIdentities.every(entry => createHash('sha256').update(fs.readFileSync(path.resolve(__dirname, '..', entry.path.replace(/^tools\/oauth-recovery\//, '')))).digest('hex') === entry.sha256);
    report.finishedAt = new Date().toISOString();
    report.passed = !report.error && Object.values(report.checks).every(v => v === true) && report.steps.length >= 12;
    const text = JSON.stringify(report, null, 2) + '\n';
    for (const secret of [token, oldPassword, newPassword, otherPassword, totpSecret, 'SYNTHETIC_PROXY_PASSWORD']) if (text.includes(secret)) throw Error('FIXTURE_SECRET_IN_REPORT');
    fs.writeFileSync(reportFile, text, { flag: 'wx', mode: 0o600 }); fs.readFileSync(reportFile);
    console.log(JSON.stringify({ report: reportFile, passed: report.passed, checks: report.checks, completedSteps: report.steps.length, screenshotFiles: report.screenshotFiles, error: report.error || null }, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
}
main().catch(e => { console.error(/^[A-Z0-9_]+$/.test(e.message) ? e.message : 'BATCH_UI_FIXTURE_FAILED'); process.exitCode = 1; });
