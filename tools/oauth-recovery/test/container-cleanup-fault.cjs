'use strict';
// Container-local fault injection: no network, accounts or real Cookie state.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { launchNativeBrowser } = require('../lib/native-cdp.cjs');
(async () => {
  if (process.platform !== 'linux' || process.env.OAUTH_CONTAINER_RUNTIME !== '1') throw Error('CONTAINER_REQUIRED');
  const output = process.argv[2] || '/output', file = path.join(output, 'container-cleanup-fault.json');
  if (!path.isAbsolute(output) || !fs.statSync(output).isDirectory() || fs.existsSync(file)) throw Error('FRESH_REPORT_REQUIRED');
  const report = { scope: 'Local about:blank browser profile-deletion fault only, no external/account requests' };
  const existing = new Set(fs.readdirSync(os.tmpdir()));
  const originalRemove = fs.rmSync;
  let browser, faultObserved = false;
  try {
    browser = await launchNativeBrowser({ chromePath: '/usr/bin/chromium', proxyURL: 'http://127.0.0.1:9', noSandbox: process.env.ALLOW_NO_SANDBOX_CONTAINER === '1', report });
    fs.rmSync = function (target, options) { if (path.dirname(String(target)) === os.tmpdir() && path.basename(String(target)).startsWith('oauth-native-chrome-')) throw Error('SYNTHETIC_PROFILE_REMOVE_FAILURE'); return originalRemove(target, options); };
    try { await browser.close(); } catch (e) { faultObserved = e.message === 'SYNTHETIC_PROFILE_REMOVE_FAILURE'; }
  } catch { report.error = 'FAULT_FIXTURE_SETUP_FAILED'; }
  finally {
    fs.rmSync = originalRemove;
    const profiles = fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('oauth-native-chrome-') && !existing.has(name));
    for (const name of profiles) { const absolute = path.resolve(os.tmpdir(), name); if (path.dirname(absolute) !== os.tmpdir() || !path.basename(absolute).startsWith('oauth-native-chrome-')) throw Error('FAULT_PROFILE_IDENTITY_REJECTED'); originalRemove(absolute, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
    report.injectedFaultObserved = faultObserved;
    report.relayClosedDespiteProfileFailure = report.upstreamProxyConnectRelayCleanup?.closed === true && report.upstreamProxyConnectRelayCleanup?.socketsRemaining === 0;
    report.ownedBrowserAndGroupExited = report.browser?.processExited === true && report.browser?.ownedProcessGroupExited === true;
    report.fixtureRecoveredOwnProfiles = profiles.every(name => !fs.existsSync(path.join(os.tmpdir(), name)));
    report.passed = !report.error && report.injectedFaultObserved && report.relayClosedDespiteProfileFailure && report.ownedBrowserAndGroupExited && report.fixtureRecoveredOwnProfiles;
    fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); console.log(JSON.stringify(report, null, 2)); if (!report.passed) process.exitCode = 1;
  }
})().catch(() => { console.error('LOCAL_CLEANUP_FAULT_FIXTURE_FAILED'); process.exitCode = 1; });
