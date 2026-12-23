'use strict';
const fs = require('node:fs'), path = require('node:path');
const { createHash } = require('node:crypto');
const { launchNativeBrowser } = require('./lib/native-cdp.cjs');
const { createProgressReporter } = require('./lib/progress.cjs');
const { explainError } = require('./lib/errors-zh.cjs');
const { writeCheckpoint, rotateAuthenticator } = require('./lib/mfa-rotation.cjs');
const { createMFAPage } = require('./lib/mfa-browser.cjs');
async function main() {
  let input = '', size = 0; for await (const b of process.stdin) { size += b.length; if (size > 65536) throw Error('INPUT_LIMIT'); input += b.toString('utf8'); } input = JSON.parse(input);
  if (process.platform !== 'linux' || process.env.OAUTH_CONTAINER_RUNTIME !== '1' || !fs.existsSync('/.dockerenv')) throw Error('LINUX_CONTAINER_REQUIRED');
  if (input.mode !== 'rotate-mfa' || !/^[a-f0-9]{64}$/.test(input.rotationKey || '') || !/^[A-Za-z0-9_-]{1,80}$/.test(input.attemptId || '') || !Number.isInteger(input.timeoutMS) || input.timeoutMS < 10000 || input.timeoutMS > 300000) throw Error('WORKER_INPUT_INVALID');
  const directory = path.resolve(input.outputDirectory || '/output'), progress = createProgressReporter(), controller = new AbortController();
  const report = { schema: 'docker-mfa-rotation-v1', operation: 'rotate-mfa', rotationVerified: false, fixture: false, jsonGenerated: false };
  const diagnostics = {}, timer = setTimeout(() => controller.abort(Error('OAUTH_TIMEOUT')), input.timeoutMS), cancel = () => controller.abort(Error('USER_CANCELLED')); process.once('SIGTERM', cancel); process.once('SIGINT', cancel);
  report.diagnostics = diagnostics;
  let browser, changed = false, verifiedFile;
  const onProgress = (...args) => progress.emit(...args);
  try {
    input.proxyURL = require('./web/proxy-template.js').expandProxyTemplate(input.proxyURL, input.email);
    browser = await launchNativeBrowser({ navigationOrigins: ['https://auth.openai.com', 'https://chatgpt.com'], chromePath: input.chromePath || '/usr/bin/chromium', proxyURL: input.proxyURL, noSandbox: input.noSandbox === true, report: diagnostics, signal: controller.signal, onProgress });
    const page = createMFAPage({ browser, signal: controller.signal, onProgress, timeoutMS: input.timeoutMS });
    await rotateAuthenticator({ page, email: input.email, password: input.password, totpSecret: input.totpSecret, signal: controller.signal, onProgress,
      checkpoint: async state => { const file = writeCheckpoint(directory, input.rotationKey, { ...state, email: input.email, attemptId: input.attemptId }); if (state.phase === 'disable_requested') changed = true; if (state.phase === 'verified') { verifiedFile = file; report.rotationVerified = true; } }
    });
    onProgress('export_verify', 'started');
    const artifact = path.join(directory, 'account.json');
    const verified = require('./lib/mfa-rotation.cjs').openCheckpoint(fs.readFileSync(verifiedFile), input.rotationKey, { email: input.email, attemptId: input.attemptId });
    const output = { type: 'sub2api-mfa-rotation', version: 1, rotated_at: new Date().toISOString(), accounts: [{ credentials: { email: input.email, totp_secret: verified.totpSecret } }] };
    fs.writeFileSync(artifact, JSON.stringify(output, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    const bytes = fs.readFileSync(artifact); report.artifact = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }; report.jsonGenerated = true;
    onProgress('export_verify', 'succeeded');
  } catch (e) { report.error = changed ? 'MFA_RECOVERY_REQUIRED' : explainError(e.message).code; report.failureStage = progress.currentStage; onProgress(report.failureStage, 'failed', {}, report.error); }
  finally {
    clearTimeout(timer); process.removeListener('SIGTERM', cancel); process.removeListener('SIGINT', cancel);
    onProgress('cleanup', 'started'); try { await browser?.close(); report.cleanup = { passed: !browser || diagnostics.browser?.ownedProcessGroupExited === true && diagnostics.browser?.profileDeleted === true && diagnostics.upstreamProxyConnectRelayCleanup?.closed === true }; } catch { report.cleanup = { passed: false }; }
    if (!report.cleanup.passed) report.error ||= 'MFA_RECOVERY_REQUIRED';
    onProgress('cleanup', report.cleanup.passed ? 'succeeded' : 'failed', {}, report.error);
    input.password = ''; input.totpSecret = ''; input.rotationKey = ''; input.proxyURL = '';
  }
  report.operationSucceeded = report.rotationVerified && report.jsonGenerated && report.cleanup.passed && !report.error;
  report.failureEvidence = { available: false, redacted: true, reasonCode: 'SCREENSHOT_NOT_AVAILABLE' };
  fs.writeFileSync(path.join(directory, 'verification.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (report.operationSucceeded) onProgress('completed', 'succeeded');
  process.stdout.write(JSON.stringify({ operationSucceeded: report.operationSucceeded, error: report.error || null }) + '\n'); process.exitCode = report.operationSucceeded ? 0 : 1;
}
if (require.main === module) main().catch(() => { process.stdout.write(JSON.stringify({ operationSucceeded: false, error: 'WORKER_INPUT_INVALID' }) + '\n'); process.exitCode = 1; });
module.exports = { main };
