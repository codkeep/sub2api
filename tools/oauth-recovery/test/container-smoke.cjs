'use strict';
// Run INSIDE the built browser container. Loopback-only synthetic form test.
const fs = require('node:fs'), http = require('node:http'), path = require('node:path');
const { launchNativeBrowser, delay } = require('../lib/native-cdp.cjs');
(async () => {
  if (process.platform !== 'linux' || process.env.OAUTH_CONTAINER_RUNTIME !== '1') throw Error('CONTAINER_REQUIRED');
  const out = process.argv[2] || '/output'; if (!path.isAbsolute(out) || !fs.statSync(out).isDirectory()) throw Error('NEW_OUTPUT_DIRECTORY_REQUIRED');
  const file = path.join(out, 'container-smoke.json'); if (fs.existsSync(file)) throw Error('FRESH_SMOKE_REPORT_REQUIRED');
  let received = null, browser;
  const report = { scope: 'Pure Linux-container loopback fake form and local browser state only; not real Cloudflare or account evidence', startedAt: new Date().toISOString() };
  const server = http.createServer((req, res) => { if (req.url === '/submit') { let b = ''; req.on('data', chunk => b += chunk); req.on('end', () => { received = b; res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>LOCAL SUBMIT ACCEPTED</h1>'); }); } else { res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', 'set-cookie': 'fixture_native=fake-value; Path=/; HttpOnly' }).end('<form action="/submit" method="post"><input type="email" name="email"><button type="submit">Continue local fixture</button></form>'); } });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await launchNativeBrowser({ chromePath: '/usr/bin/chromium', proxyURL: 'http://127.0.0.1:9', noSandbox: process.env.ALLOW_NO_SANDBOX_CONTAINER === '1', report });
    await browser.send('Page.navigate', { url: origin + '/' }, browser.rootSession);
    let ready = false; for (let i = 0; i < 30; i++) { await delay(100); if (await browser.evaluate('!!document.querySelector("input[type=email]")')) { ready = true; break; } }
    if (!ready) throw Error('LOCAL_FORM_NOT_READY');
    report.chromiumJSIsLinux = (await browser.evaluate('navigator.platform')).includes('Linux');
    report.nativeHttpCookiePresent = (await browser.cookies()).some(c => c.name === 'fixture_native' && c.value === 'fake-value');
    await browser.evaluate(`(()=>{const e=document.querySelector('input');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(e,'fixture@example.invalid');e.dispatchEvent(new Event('input',{bubbles:true}));e.form.requestSubmit();return true;})()`);
    for (let i = 0; i < 30 && !received; i++) await delay(100);
    report.standardFormPostReceived = received === 'email=fixture%40example.invalid';
    report.uidIsNonRoot = process.getuid() === 1000;
  } catch (e) { report.error = /^[A-Z0-9_]+$/.test(e.message) ? e.message : 'LOCAL_BROWSER_ERROR'; }
  finally {
    if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); report.localServerClosed = !server.listening;
    report.passed = !report.error && report.chromiumJSIsLinux && report.nativeHttpCookiePresent && report.standardFormPostReceived && report.uidIsNonRoot && report.browser?.processExited && report.browser?.profileDeleted && report.localServerClosed;
    report.finishedAt = new Date().toISOString(); fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); console.log(JSON.stringify(report, null, 2)); if (!report.passed) process.exitCode = 1;
  }
})().catch(e => { console.error(/^[A-Z0-9_]+$/.test(e.message) ? e.message : 'SMOKE_HARNESS_ERROR'); process.exitCode = 1; });
