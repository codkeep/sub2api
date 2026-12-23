'use strict';
// Real Chromium/HTTP/SQLite in offline Docker. Only disposable synthetic identities.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict'), { randomBytes } = require('node:crypto');
const { BatchStore } = require('../lib/batch-store.cjs');
const { createBatchHTTPServer } = require('../lib/batch-http-server.cjs');
const { launchNativeBrowser, delay } = require('../lib/native-cdp.cjs');
async function main() {
  assert.equal(process.platform, 'linux'); assert.equal(process.env.OAUTH_CONTAINER_RUNTIME, '1'); assert(fs.existsSync('/.dockerenv'));
  const out = path.resolve(process.argv[2] || '/output'), directory = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-ui-'));
  const key = randomBytes(32), token = randomBytes(32).toString('base64url'), report = { scope: 'Offline Docker Chromium, synthetic accounts only; no real executor', checks: {}, screenshots: [] };
  let store = new BatchStore({ directory, key }), api, browser;
  const credential = email => ({ email, password: 'SYNTHETIC_UI_PASSWORD', totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', proxyURL: 'http://proxy.example.invalid:9' });
  const scheduler = { getState: () => ({ running: false, concurrency: 2 }) };
  async function start(port = 0) { api = createBatchHTTPServer({ store, scheduler, token }); return api.listen({ port }); }
  const evaluate = source => browser.evaluate(source);
  async function wait(name, fn) { const start = Date.now(); for (;;) { if (await fn()) return; if (Date.now() - start > 12000) throw Error('UI_TIMEOUT_' + name); await delay(80); } }
  const click = id => evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e||e.disabled)throw Error('UNAVAILABLE_'+${JSON.stringify(id)});e.click();return true;})()`);
  const open = id => evaluate(`(()=>{const b=[...document.querySelectorAll('[data-account-action="delete"]')].find(e=>e.dataset.accountId===${JSON.stringify(id)});if(!b||b.disabled)throw Error('NO_DELETE_TRIGGER');b.scrollIntoView({block:'center',inline:'nearest'});b.click();return true;})()`);
  const isOpen = () => evaluate(`document.getElementById('delete-account-popover').matches(':popover-open')`);
  async function connect() { await evaluate(`(()=>{document.getElementById('access-token').value=${JSON.stringify(token)};document.getElementById('connect-button').click();return true;})()`); await wait('connected', () => evaluate(`document.getElementById('connection-label').textContent.includes('已连接')`)); }
  async function screenshot(name) { const shot = await browser.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, browser.rootSession); const bytes = Buffer.from(shot.data, 'base64'); fs.writeFileSync(path.join(out, name + '.png'), bytes, { flag: 'wx' }); report.screenshots.push(name + '.png'); }
  try {
    const [remove,keep,busy,unused] = store.importAccounts({ accounts: ['remove@example.invalid','keep@example.invalid','busy@example.invalid','unused@example.invalid'].map(credential) });
    const terminal = [];
    for (const account of [remove,keep]) {
      const [task] = store.addTasks([credential(account.email)]), work = store.claimNext();
      store.finishAttempt(task.id, work.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' }); terminal.push(task);
      const folder = path.join(directory, 'attempts', task.id, work.attempt.id); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'fixture.log'), 'SYNTHETIC_ONLY');
    }
    store.addTasks([credential(busy.email)]);
    const endpoint = await start(), port = Number(new URL(endpoint).port);
    browser = await launchNativeBrowser({ chromePath: '/usr/bin/chromium', proxyURL: 'http://127.0.0.1:9', noSandbox: true, report });
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, browser.rootSession);
    await browser.send('Page.navigate', { url: endpoint + '/' }, browser.rootSession);
    await wait('ready', () => evaluate(`document.readyState==='complete'&&!!document.getElementById('connect-button')`)); await connect();
    report.checks.proxyInputPlainText = await evaluate(`document.getElementById('proxy-template').type==='text'`);
    report.checks.activeDeleteDisabled = await evaluate(`document.querySelector('[data-account-action="delete"][data-account-id="${busy.id}"]').disabled`);
    // Populate task detail and log cache, then return to accounts before deletion.
    await evaluate(`document.querySelector('[data-account-action="records"][data-account-id="${remove.id}"]').click();true`);
    await wait('detail_cached', () => evaluate(`document.getElementById('detail-email').textContent==='remove@example.invalid'`)); await click('tab-accounts');
    await open(remove.id); await wait('popover_open', isOpen);
    report.checks.miniNonmodalPopover = await evaluate(`(()=>{const p=document.getElementById('delete-account-popover'),r=p.getBoundingClientRect();return r.width<=296&&r.height<240&&!document.querySelector('dialog[open]')&&document.activeElement.id==='delete-account-cancel'&&p.textContent.includes('可随时恢复');})()`);
    await screenshot('delete-confirm-desktop'); await delay(2300);
    report.checks.pollingKeepsConfirmation = await isOpen();
    await click('delete-account-cancel'); await wait('cancel_closed', async () => !await isOpen());
    report.checks.cancelKeepsEverything = !!store.getAccount(remove.id) && store.listLogs({ accountId: remove.id }).length > 0 && await evaluate(`document.activeElement.dataset.accountAction==='delete'`);
    await open(remove.id); await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, browser.rootSession); await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, browser.rootSession);
    await wait('escape_closed', async () => !await isOpen()); report.checks.escapeCancels = !!store.getAccount(remove.id);
    await open(remove.id);
    const outside = await evaluate(`(()=>{const r=document.getElementById('accounts-heading').getBoundingClientRect();return{x:r.x+5,y:r.y+5};})()`);
    for (const type of ['mousePressed','mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...outside }, browser.rootSession);
    await wait('outside_closed', async () => !await isOpen()); report.checks.outsideClickCancels = !!store.getAccount(remove.id);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 1000, deviceScaleFactor: 1, mobile: true }, browser.rootSession);
    await open(unused.id); await wait('mobile_open', isOpen);
    report.checks.mobilePopoverFitsViewport = await evaluate(`(()=>{const r=document.getElementById('delete-account-popover').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&document.documentElement.scrollWidth<=innerWidth+1;})()`);
    await screenshot('delete-confirm-mobile'); await click('delete-account-confirm'); await wait('unused_deleted', () => !store.getAccount(unused.id));
    report.checks.unusedAccountDeletable = !store.getAccount(unused.id);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, browser.rootSession);
    await wait('delete_enabled', () => evaluate(`!document.querySelector('[data-account-action="delete"][data-account-id="${remove.id}"]').disabled`));
    await evaluate(`(()=>{const original=window.fetch;window.deleteRequests=0;window.fetch=(url,options)=>{if(options?.method==='DELETE')window.deleteRequests++;return original(url,options);};return true;})()`);
    await open(remove.id); await evaluate(`document.getElementById('delete-account-confirm').click();document.getElementById('delete-account-confirm').click();true`);
    await wait('deleted_and_ui_refreshed', () => evaluate(`!document.getElementById('accounts-body').textContent.includes('remove@example.invalid')&&!document.getElementById('delete-account-popover').matches(':popover-open')`));
    report.checks.doubleClickSingleRequest = await evaluate(`window.deleteRequests===1`);
    report.checks.onlyTargetHistoryRemoved = !store.getAccount(remove.id) && !store.getTask(terminal[0].id) && store.listLogs({ accountId: remove.id }).length === 0 && !!store.getAccount(keep.id) && store.listLogs({ accountId: keep.id }).length > 0;
    report.checks.localTaskFilesRetainedForRestore = fs.existsSync(path.join(directory, 'attempts', terminal[0].id)) && fs.existsSync(path.join(directory, 'attempts', terminal[1].id));
    await click('tab-records'); await wait('old_detail_cleared', () => evaluate(`!document.getElementById('tasks-body').textContent.includes('remove@example.invalid')&&document.getElementById('detail-email').textContent!=='remove@example.invalid'`));
    report.checks.staleLogsFilterAndDetailCleared = await evaluate(`document.getElementById('records-account-filter').textContent==='全部账户'`);
    await click('tab-accounts'); await click('open-trash-button');
    await wait('trash_modal_open', () => evaluate("document.getElementById('trash-dialog').open&&document.getElementById('trash-list').textContent.includes('remove@example.invalid')"));
    report.checks.trashContainsRemovedAccounts = store.listTrash().length === 2 && await evaluate("document.getElementById('trash-list').textContent.includes('unused@example.invalid')");
    await screenshot('recycle-bin-desktop');
    await evaluate("document.querySelector('[data-trash-action=restore][data-account-id=\""+remove.id+"\"]').click();true");
    await wait('account_restored', () => !!store.getAccount(remove.id));
    await wait('restored_ui_ready', () => evaluate("!document.querySelector('[data-trash-action=restore][data-account-id=\""+unused.id+"\"]').disabled"));
    report.checks.restoreReturnsHistoryAndFiles = store.listLogs({ accountId:remove.id }).length>0 && !!store.getTask(terminal[0].id) && fs.existsSync(path.join(directory,'attempts',terminal[0].id));
    await click('close-trash-dialog');
    await wait('restored_account_row', () => evaluate("!!document.querySelector('[data-account-action=delete][data-account-id=\""+remove.id+"\"]')"));
    await open(remove.id); await click('delete-account-confirm'); await wait('recycled_again', () => !store.getAccount(remove.id));
    await wait('recycle_count_updated', () => evaluate("document.getElementById('trash-total').textContent==='2'")); await click('open-trash-button');
    const purgeAction = kind => evaluate("document.querySelector('[data-trash-action=\""+kind+"\"][data-account-id=\""+remove.id+"\"]').click();true");
    await purgeAction('purge'); await wait('purge_confirmation', () => evaluate("!!document.querySelector('.trash-purge-confirm')"));
    await delay(2200); report.checks.purgeConfirmationSurvivesPolling = await evaluate("!!document.querySelector('.trash-purge-confirm')");
    await purgeAction('cancel-purge'); report.checks.purgeCancelPreservesAccountAndFiles = store.listTrash().some(a=>a.id===remove.id)&&fs.existsSync(path.join(directory,'attempts',terminal[0].id));
    await purgeAction('purge'); await purgeAction('confirm-purge'); await wait('permanently_deleted', () => !store.listTrash().some(a=>a.id===remove.id));
    report.checks.permanentDeleteCleansLogsAndFiles = !store.db.prepare('SELECT 1 FROM tasks WHERE id=?').get(terminal[0].id) && !fs.existsSync(path.join(directory,'attempts',terminal[0].id)) && store.listLogs({accountId:keep.id}).length>0;
    await click('close-trash-dialog');
    await api.close(); store.close(); store = new BatchStore({ directory, key }); await start(port);
    report.checks.deletionSurvivesRestart = store.listTrash().length === 1 && store.listTrash()[0].id===unused.id && store.listAccounts().length === 2 && !store.getAccount(remove.id) && store.listLogs({ accountId: remove.id }).length === 0 && !!store.getAccount(keep.id);
    assert(Object.values(report.checks).every(Boolean)); report.passed = true;
  } catch (error) {
    report.passed = false; report.error = { name: error.name, message: error.message }; process.exitCode = 1;
    try { report.failure = await evaluate(`({notice:document.getElementById('notice-text')?.textContent,popoverOpen:document.getElementById('delete-account-popover')?.matches(':popover-open'),accounts:document.getElementById('accounts-body')?.textContent})`); } catch {}
  } finally {
    try { await browser?.close(); } catch { report.passed = false; process.exitCode = 1; }
    if (api) await api.close(); store.close(); key.fill(0); assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir())); fs.rmSync(directory, { recursive: true, force: true });
    fs.writeFileSync(path.join(out, 'verification.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify(report));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
