'use strict';

// Real Linux Chromium + HTTP + SQLite, synthetic records only.
// Run with --network none. This is UI/storage evidence, NOT a real task run.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const { BatchStore } = require('../lib/batch-store.cjs');
const { createBatchHTTPServer } = require('../lib/batch-http-server.cjs');
const { launchNativeBrowser, delay } = require('../lib/native-cdp.cjs');

async function main() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.OAUTH_CONTAINER_RUNTIME, '1');
  assert(fs.existsSync('/.dockerenv'));

  const out = path.resolve(process.argv[2] || '/output');
  assert(fs.statSync(out).isDirectory());
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'records-ui-'));
  const key = randomBytes(32);
  const token = randomBytes(32).toString('base64url');
  const report = {
    scope: 'Real Linux Chromium, SQLite BatchStore and loopback HTTP; synthetic identities only; network none; scheduler stopped; no real task execution',
    startedAt: new Date().toISOString(),
    checks: {},
    screenshots: [],
    layouts: [],
    steps: []
  };

  let store;
  let api;
  let browser;
  let endpoint;
  let realTaskCalls = 0;

  const password = 'SYNTHETIC_RECORDS_PASSWORD_VISIBLE';
  const totpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const emails = {
    shared: 'records.shared@example.invalid',
    trash: 'records.trash@example.invalid'
  };
  const credential = email => ({
    email,
    password,
    totpSecret,
    proxyURL: 'http://synthetic-user:SYNTHETIC_PROXY_PASSWORD@proxy.example.invalid:9'
  });
  const runtime = { image: 'sub2api-oauth-headless:dev-v1', timeoutMS: 120000, noSandbox: true, httpContinuation: true, transport: 'native' };
  const scheduler = {
    getState: () => ({ running: false, concurrency: 2, activeCount: 0, maxConcurrency: 8 }),
    enqueue: async () => { realTaskCalls++; throw Error('REAL_TASK_EXECUTION_FORBIDDEN'); },
    retry: async () => { realTaskCalls++; throw Error('REAL_TASK_EXECUTION_FORBIDDEN'); },
    cancel: async () => { realTaskCalls++; throw Error('REAL_TASK_EXECUTION_FORBIDDEN'); },
    setConcurrency: () => {}
  };

  async function start(port = 0) {
    api = createBatchHTTPServer({ store, scheduler, token });
    endpoint = await api.listen({ port });
    return endpoint;
  }

  const evaluate = source => browser.evaluate(source);
  async function wait(name, predicate, timeout = 20000) {
    const started = Date.now();
    for (;;) {
      try {
        if (await predicate()) {
          report.steps.push({ name, elapsedMS: Date.now() - started });
          return;
        }
      } catch {}
      if (Date.now() - started > timeout) throw Error('UI_TIMEOUT_' + name);
      await delay(80);
    }
  }
  const fill = (id, value) => evaluate(`(() => {
    const e = document.getElementById(${JSON.stringify(id)});
    if (!e || e.disabled) throw Error('FIELD_UNAVAILABLE_' + ${JSON.stringify(id)});
    e.value = ${JSON.stringify(value)};
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const click = id => evaluate(`(() => {
    const e = document.getElementById(${JSON.stringify(id)});
    if (!e || e.disabled || !e.getClientRects().length) throw Error('BUTTON_UNAVAILABLE_' + ${JSON.stringify(id)});
    e.click();
    return true;
  })()`);
  async function connect() {
    await fill('access-token', token);
    await click('connect-button');
    await wait('connected', () => evaluate("document.getElementById('connection-label').textContent.includes('已连接')"));
  }
  async function screenshot(name) {
    const capture = await browser.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, browser.rootSession);
    const bytes = Buffer.from(capture.data, 'base64');
    const file = path.join(out, name + '.png');
    fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
    report.screenshots.push({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), syntheticOnly: true });
  }

  function append(taskId, attemptId, stage, state, details = {}, submitted) {
    return store.appendEvent(taskId, attemptId, {
      stage,
      state,
      details,
      ...(submitted === undefined ? {} : { submitted })
    });
  }
  function finish(taskId, attemptId, status, stage, errorCode) {
    append(taskId, attemptId, stage, status === 'succeeded' ? 'succeeded' : 'failed', {}, {
      operation: 'login',
      email: store.getTask(taskId).email,
      password,
      totpSecret
    });
    return store.finishAttempt(taskId, attemptId, { status, errorCode });
  }
  function makeResult(taskId, attemptId) {
    const file = path.join(directory, 'attempts', taskId, attemptId, 'account.json');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ synthetic: true, taskId, attemptId }) + '\n', { flag: 'wx', mode: 0o600 });
    return file;
  }

  try {
    store = new BatchStore({ directory, key });
    const [sharedAccount, trashAccount] = store.importAccounts({ accounts: [credential(emails.shared), credential(emails.trash)] });

    const [first] = store.addTasks([credential(emails.shared)], runtime);
    const firstWork = store.claimNext();
    assert(firstWork && firstWork.task.id === first.id);
    for (let index = 0; index < 1004; index++) {
      append(first.id, firstWork.attempt.id, 'challenge_wait', index % 3 === 0 ? 'started' : 'waiting', { requestCount: index + 1 });
    }
    append(first.id, firstWork.attempt.id, 'challenge_interaction', 'skipped');
    append(first.id, firstWork.attempt.id, 'email_submit', 'succeeded', {}, { operation: 'login', email: emails.shared });
    append(first.id, firstWork.attempt.id, 'password_verify', 'failed', { httpStatus: 401 }, {
      operation: 'login', email: emails.shared, password, totpSecret,
      runtime: { image: runtime.image, timeoutMS: runtime.timeoutMS, noSandbox: runtime.noSandbox }
    });
    store.finishAttempt(first.id, firstWork.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });

    store.retryTasks([first.id]);
    const secondWork = store.claimNext();
    assert(secondWork && secondWork.task.id === first.id);
    append(first.id, secondWork.attempt.id, 'authorize', 'started');
    append(first.id, secondWork.attempt.id, 'authorize', 'succeeded', {}, { operation: 'login', email: emails.shared });
    append(first.id, secondWork.attempt.id, 'password_verify', 'succeeded', {}, { operation: 'login', email: emails.shared, password });
    append(first.id, secondWork.attempt.id, 'cleanup', 'succeeded');
    store.finishAttempt(first.id, secondWork.attempt.id, {
      status: 'succeeded',
      resultPath: makeResult(first.id, secondWork.attempt.id)
    });

    const [second] = store.addTasks([credential(emails.shared)], runtime);
    const secondTaskWork = store.claimNext();
    assert(secondTaskWork && secondTaskWork.task.id === second.id);
    append(second.id, secondTaskWork.attempt.id, 'authorize', 'started');
    append(second.id, secondTaskWork.attempt.id, 'authorize', 'failed', { httpStatus: 401 }, { operation: 'login', email: emails.shared, password });
    store.finishAttempt(second.id, secondTaskWork.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });

    const [trashTask] = store.addTasks([credential(emails.trash)], runtime);
    const trashWork = store.claimNext();
    assert(trashWork && trashWork.task.id === trashTask.id);
    append(trashTask.id, trashWork.attempt.id, 'authorize', 'succeeded', {}, { operation: 'login', email: emails.trash });
    store.finishAttempt(trashTask.id, trashWork.attempt.id, { status: 'succeeded', resultPath: makeResult(trashTask.id, trashWork.attempt.id) });

    assert.equal(store.listTasks().length, 3);
    assert.equal(store.listEvents(first.id, { limit: 10000 }).length > 1000, true);
    report.seed = { taskIds: [first.id, second.id, trashTask.id], accountIds: [sharedAccount.id, trashAccount.id], firstTaskEvents: store.listEvents(first.id, { limit: 10000 }).length };

    await start();
    browser = await launchNativeBrowser({ chromePath: '/usr/bin/chromium', proxyURL: 'http://127.0.0.1:9', noSandbox: true, report });
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, browser.rootSession);
    await browser.send('Page.navigate', { url: endpoint + '/' }, browser.rootSession);
    await wait('ready', () => evaluate("document.readyState === 'complete' && !!document.getElementById('connect-button')"));
    // The page is fully loaded before submitting the token, avoiding a lost listener.
    await connect();
    await click('tab-records');
    await wait('records_visible', () => evaluate("!document.getElementById('refresh-button').disabled && document.getElementById('tasks-body').querySelectorAll('tr').length === 3"));

    const initialRows = await evaluate("[...document.querySelectorAll('#tasks-body tr')].map(row => ({id: row.dataset.taskId, text: row.textContent}))");
    report.checks.oneRowPerTaskIncludingSameEmail = initialRows.length === 3 && initialRows.filter(row => row.text.includes(emails.shared)).length === 2 && new Set(initialRows.map(row => row.id)).size === 3;

    await evaluate(`(() => {
      const row = document.querySelector('#tasks-body tr[data-task-id="${first.id}"]');
      if (!row) throw Error('FIRST_TASK_ROW_MISSING');
      row.querySelector('td.log-time').click();
      return true;
    })()`);
    await wait('first_detail', () => evaluate(`document.getElementById('detail-email').textContent === ${JSON.stringify(emails.shared)} && document.getElementById('task-detail').hidden === false`));
    report.checks.timeColumnSelectsDetail = await evaluate(`document.getElementById('detail-email').textContent === ${JSON.stringify(emails.shared)} && document.getElementById('attempt-select').value === 'all'`);
    report.checks.defaultAllAttempts = await evaluate(`document.getElementById('stage-timeline').textContent.includes('第 1 次') && document.getElementById('stage-timeline').textContent.includes('第 2 次')`);
    report.checks.nonTerminalAndSkippedHidden = await evaluate(`!document.getElementById('stage-timeline').textContent.includes('等待 Cloudflare 验证') && !document.getElementById('stage-timeline').textContent.includes('执行正常验证交互')`);
    report.checks.oneTerminalPerStageAttempt = await evaluate(`(() => {
      const keys = [...document.querySelectorAll('#stage-timeline .stage-item')].map(item => {
        const title = item.querySelector('.stage-title')?.textContent || '';
        const attempt = item.querySelector('.stage-attempt')?.textContent || '准备阶段';
        return title + '|' + attempt;
      });
      return keys.length === 6 && keys.length === new Set(keys).size && keys.filter(key => key.includes('校验账号密码')).length === 2;
    })()`);
    report.checks.finalSubmittedPasswordVisibleAfterPagination = await evaluate(`document.getElementById('stage-timeline').textContent.includes(${JSON.stringify(password)})`);
    await screenshot('records-detail-desktop');

    const secondAttemptId = store.listAttempts(first.id)[1].id;
    await evaluate(`(() => {
      const select = document.getElementById('attempt-select');
      select.value = ${JSON.stringify(secondAttemptId)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await wait('single_attempt_detail', () => evaluate(`document.getElementById('attempt-select').value === ${JSON.stringify(secondAttemptId)} && document.getElementById('stage-timeline').textContent.includes('第 2 次')`));
    report.checks.singleAttemptFilter = await evaluate(`!document.getElementById('stage-timeline').textContent.includes('第 1 次') && document.getElementById('stage-timeline').textContent.includes('第 2 次') && document.getElementById('stage-timeline').textContent.includes(${JSON.stringify(password)})`);

    await evaluate("document.getElementById('attempt-select').value='all';document.getElementById('attempt-select').dispatchEvent(new Event('change',{bubbles:true}));true");
    await wait('all_attempts_restored', () => evaluate("document.getElementById('attempt-select').value === 'all' && document.getElementById('stage-timeline').textContent.includes('第 1 次')"));
    await fill('record-search', emails.shared);
    await wait('search_shared', () => evaluate("document.querySelectorAll('#tasks-body tr').length === 2"));
    report.checks.emailSearchSeparatesSameEmailTasks = await evaluate(`document.querySelectorAll('#tasks-body tr').length === 2 && [...document.querySelectorAll('#tasks-body tr')].every(row => row.textContent.includes(${JSON.stringify(emails.shared)}))`);
    await fill('record-search', 'trash');
    await wait('search_trash', () => evaluate("document.querySelectorAll('#tasks-body tr').length === 1"));
    report.checks.searchFiltersEmail = await evaluate(`document.querySelector('#tasks-body tr').textContent.includes(${JSON.stringify(emails.trash)})`);
    await fill('record-search', '');
    await evaluate("document.querySelector('[data-filter=failed]').click();true");
    await wait('failed_filter', () => evaluate("document.querySelectorAll('#tasks-body tr').length === 1"));
    report.checks.statusFilter = await evaluate("document.querySelector('#tasks-body tr').textContent.includes('处理失败')");
    await evaluate("document.querySelector('[data-filter=succeeded]').click();true");
    await wait('succeeded_filter', () => evaluate("document.querySelectorAll('#tasks-body tr').length === 2"));
    report.checks.succeededStatusFilter = await evaluate("[...document.querySelectorAll('#tasks-body tr')].every(row => row.textContent.includes('已成功'))");
    await evaluate("document.querySelector('[data-filter=all]').click();true");
    await wait('all_filter', () => evaluate("document.querySelectorAll('#tasks-body tr').length === 3"));

    await browser.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 1000, deviceScaleFactor: 1, mobile: true }, browser.rootSession);
    await wait('narrow_records', () => evaluate("document.querySelectorAll('#tasks-body tr').length === 3"));
    const narrow = await evaluate('({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth })');
    report.layouts.push({ width: 375, section: 'records', ...narrow });
    report.checks.narrow375NoPageOverflow = narrow.documentWidth <= narrow.viewport + 1 && narrow.bodyWidth <= narrow.viewport + 1;
    await screenshot('records-detail-mobile-375');
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, browser.rootSession);

    await click('tab-accounts');
    await wait('accounts_visible', () => evaluate(`document.getElementById('accounts-body').textContent.includes(${JSON.stringify(emails.trash)})`));
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('#accounts-body tr')].find(row => row.dataset.accountId === ${JSON.stringify(trashAccount.id)});
      const button = row && row.querySelector('[data-account-action="delete"]');
      if (!button || button.disabled) throw Error('TRASH_DELETE_BUTTON_MISSING');
      button.click();
      return true;
    })()`);
    await wait('trash_confirm_open', () => evaluate("document.getElementById('delete-account-popover').matches(':popover-open')"));
    await click('delete-account-confirm');
    await wait('account_in_trash', () => !store.getAccount(trashAccount.id) && store.listTrash().some(account => account.id === trashAccount.id));
    report.checks.moveToTrashKeepsSchedulerStopped = realTaskCalls === 0 && !store.getAccount(trashAccount.id) && store.listTrash().some(account => account.id === trashAccount.id);
    await click('open-trash-button');
    await wait('trash_dialog', () => evaluate("document.getElementById('trash-dialog').open && document.getElementById('trash-list').textContent.includes('records.trash@example.invalid')"));
    await evaluate(`document.querySelector('[data-trash-action="restore"][data-account-id="${trashAccount.id}"]').click();true`);
    await wait('restored', () => !!store.getAccount(trashAccount.id) && !store.listTrash().some(account => account.id === trashAccount.id));
    await click('close-trash-dialog');
    await wait('restored_account_row', () => evaluate(`!!document.querySelector('[data-account-action="delete"][data-account-id="${trashAccount.id}"]')`));
    report.checks.restoreReturnsAccountList = !!store.getAccount(trashAccount.id) && !!store.getTask(trashTask.id) && store.listLogs({ accountId: trashAccount.id }).length > 0 && realTaskCalls === 0;
    await click('tab-records');
    await wait('restored_task_row', () => evaluate(`!!document.querySelector('#tasks-body tr[data-task-id="${trashTask.id}"]')`));
    report.checks.restoreReturnsTaskList = await evaluate(`!!document.querySelector('#tasks-body tr[data-task-id="${trashTask.id}"]') && document.querySelectorAll('#tasks-body tr').length === 3`);
    await screenshot('records-restored-desktop');

    assert(Object.entries(report.checks).every(([, value]) => value === true));
    assert.equal(realTaskCalls, 0);
    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.error = { name: error.name, code: error.code || null, message: error.message };
    try {
      report.failureDOM = await evaluate(`({
        title: document.title,
        notice: document.getElementById('notice-text')?.textContent,
        connection: document.getElementById('connection-label')?.textContent,
        rows: [...document.querySelectorAll('#tasks-body tr')].map(row => ({ id: row.dataset.taskId, text: row.textContent })),
        detail: document.getElementById('stage-timeline')?.textContent,
        stageKeys: [...document.querySelectorAll('#stage-timeline .stage-item')].map(item => ({
          title: item.querySelector('.stage-title')?.textContent || '',
          attempt: item.querySelector('.stage-attempt')?.textContent || '准备阶段'
        }))
      })`);
    } catch {}
    process.exitCode = 1;
  } finally {
    try { await browser?.close(); } catch { report.passed = false; process.exitCode = 1; }
    try { if (api) await api.close(); } catch { report.passed = false; process.exitCode = 1; }
    try { if (store) store.close(); } catch { report.passed = false; process.exitCode = 1; }
    key.fill(0);
    assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true });
    report.finishedAt = new Date().toISOString();
    report.realTaskCalls = realTaskCalls;
    fs.writeFileSync(path.join(out, 'verification.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ passed: report.passed, checks: report.checks, passedCount: Object.values(report.checks).filter(Boolean).length, totalChecks: Object.keys(report.checks).length, screenshots: report.screenshots.length, error: report.error || null }));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
