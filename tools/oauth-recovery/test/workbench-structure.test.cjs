'use strict';
// Independent workbench acceptance checks. All identities and secrets are
// synthetic; no live workbench, access.token, account DB or external network.
// OAUTH_WORKBENCH_TEST_ROOT can point at a read-only source snapshot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const ROOT = path.resolve(process.env.OAUTH_WORKBENCH_TEST_ROOT || path.join(__dirname, '..'));
const { BatchStore } = require(path.join(ROOT, 'lib/batch-store.cjs'));
const { BatchScheduler } = require(path.join(ROOT, 'lib/batch-scheduler.cjs'));
const { createBatchHTTPServer } = require(path.join(ROOT, 'lib/batch-http-server.cjs'));
const { parseAccountLines } = require(path.join(ROOT, 'web/app.js'));
const EMAIL = 'audit+one@example.invalid';
const PASSWORD = 'AUDIT_SYNTHETIC_PASSWORD_DO_NOT_USE';
const PROXY_PASSWORD = 'AUDIT_SYNTHETIC_PROXY_PASSWORD_DO_NOT_USE';
const OLD_SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const NEW_SEED = 'KRSXG5DSNFXGOZLQKRSXG5DSNFXGOZLQ';
const PRIVATE = [PASSWORD, PROXY_PASSWORD, OLD_SEED, NEW_SEED, 'AUDIT_SYNTHETIC_BEARER_DO_NOT_USE'];
const credential = (email = EMAIL) => ({ email, password: PASSWORD, totpSecret: OLD_SEED,
  proxyURL: 'http://audit-' + encodeURIComponent(email) + ':' + PROXY_PASSWORD + '@127.0.0.1:2260' });
function noSecrets(value, label = 'public/durable surface') {
  const text = Buffer.isBuffer(value) ? value.toString('utf8') : JSON.stringify(value);
  for (const secret of PRIVATE) assert.equal(text.includes(secret), false, label + ' must not contain a synthetic secret');
}
function noUntrustedSubmitted(value, label = 'step log') {
  const text = JSON.stringify(value);
  for (const marker of ['rawBody', 'bearer', 'cookie', 'authorization', 'forged@example.invalid', 'AUDIT_SYNTHETIC_BEARER_DO_NOT_USE'])
    assert.equal(text.includes(marker), false, label + ' must not contain untrusted submission data');
}
function assertEncryptedColumns(store) {
  const values = [
    ...store.db.prepare('SELECT credential FROM tasks').all().map(row => row.credential),
    ...store.db.prepare('SELECT credential FROM accounts').all().map(row => row.credential),
    ...store.db.prepare("SELECT value FROM meta WHERE key='workbench_settings'").all().map(row => row.value)
  ];
  assert.equal(values.length > 0, true, 'encrypted credential/settings columns must exist');
  for (const value of values) {
    const bytes = Buffer.from(value);
    for (const secret of PRIVATE.slice(0, 4)) assert.equal(bytes.includes(Buffer.from(secret)), false, 'encrypted column contains plaintext secret');
  }
}
async function fixture(run, executor) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-workbench-audit-'));
  const key = randomBytes(32), token = randomBytes(32).toString('base64url');
  let store = new BatchStore({ directory, key }), scheduler, api;
  const context = {
    directory, get store() { return store; }, get scheduler() { return scheduler; },
    async reopen() { if (api) { await api.close(); api = null; } if (scheduler) { await scheduler.stop(); scheduler = null; }
      store.close(); store = new BatchStore({ directory, key }); return store; },
    async serve() {
      const concurrency = typeof store.getSettings === 'function' ? store.getSettings().concurrency ?? 2 : 2;
      scheduler = new BatchScheduler({ store, concurrency, executor: executor || (async () => { throw Error('SYNTHETIC_EXECUTOR_MUST_NOT_RUN'); }) });
      api = createBatchHTTPServer({ store, scheduler, token });
      const endpoint = await api.listen();
      return async (route, { method = 'GET', body, authenticated = true, headers = {} } = {}) => {
        const response = await fetch(endpoint + route, { method,
          headers: { ...(authenticated ? { authorization: 'Bearer ' + token } : {}),
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
          body: body !== undefined ? JSON.stringify(body) : undefined });
        return response;
      };
    }
  };
  try { await run(context); }
  finally { if (api) await api.close(); if (scheduler) await scheduler.stop(); store.close(); key.fill(0);
    // Only the unique test-owned temp directory may be removed.
    assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true }); }
}
function finishFailure(store, task, code = 'INVALID_CREDENTIALS') {
  const work = store.claimNext(); assert.equal(work.task.id, task.id);
  store.finishAttempt(task.id, work.attempt.id, { status: 'failed', errorCode: code }); return work;
}
function artifact(directory, work) {
  const filename = path.join(directory, 'attempts', work.task.id, work.attempt.id, 'account.json');
  fs.mkdirSync(path.dirname(filename), { recursive: true }); fs.writeFileSync(filename, '{"synthetic":true}\n', { flag: 'wx', mode: 0o600 });
  return filename;
}
async function settled(store, id) {
  for (let i = 0; i < 200; i++) { const current = store.getTask(id);
    if (!['queued', 'running'].includes(current.status)) return current;
    await new Promise(resolve => setTimeout(resolve, 5)); }
  throw Error('SYNTHETIC_TASK_TIMEOUT');
}

test('workbench categories are distinct accessible sections, not duplicate MFA import panels', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
  for (const [name, label] of [['accounts', /(?:账户|账号)列表/], ['proxy', /代理/], ['configuration', /配置/], ['history', /处理记录/]]) {
    const headings = [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)];
    assert.equal(headings.some(match => label.test(match[1].replace(/<[^>]+>/g, ''))), true, 'missing ' + name + ' category heading');
  }
  assert.equal(/<textarea\b[^>]*\bid=["']mfa-accounts-input["']/i.test(html), false, 'MFA must act on saved accounts, not maintain a second credential-import form');
});

test('account add button opens a multiline credentials dialog; proxy entry is configured once', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
  const dialogs = [...html.matchAll(/<dialog\b[^>]*>([\s\S]*?)<\/dialog>/gi)];
  assert.equal(dialogs.some(match => /<textarea\b[^>]*\bid=["']accounts-input["']/i.test(match[1])), true,
    'multiline account input belongs inside the add-account dialog');
  assert.match(html, /<button\b[^>]*>[\s\S]*?(?:添加账户|添加账号)[\s\S]*?<\/button>/);
  const proxyInputs = [...html.matchAll(/<input\b[^>]*>/gi)].filter(match => {
    const id = match[0].match(/\bid=["']([^"']+)["']/i)?.[1] || '';
    return /proxy/i.test(id) && !/\btype=["'](?:checkbox|hidden)["']/i.test(match[0]);
  });
  assert.equal(proxyInputs.length, 1, 'there must be one proxy credential entry, not per-import/MFA/retry entries');
});

test('multiline parser preserves exact password bytes, skips blanks and rejects duplicate/bad rows atomically', () => {
  const rows = parseAccountLines('\r\n' + EMAIL + '----' + PASSWORD + '----' + OLD_SEED + '\r\n\r\naudit.two@example.invalid----  SYNTHETIC_SPACES  ----' + OLD_SEED + '\r\n');
  assert.equal(rows.length, 2); assert.equal(rows[1].password, '  SYNTHETIC_SPACES  ');
  const invalid = [EMAIL + '----' + PASSWORD,
    EMAIL + '----' + PASSWORD + '----' + OLD_SEED + '\n' + EMAIL.toUpperCase() + '----' + PASSWORD + '----' + OLD_SEED,
    Array.from({ length: 101 }, (_, i) => 'audit' + i + '@example.invalid----' + PASSWORD + '----' + OLD_SEED).join('\n')];
  for (const input of invalid) assert.throws(() => parseAccountLines(input), error => { noSecrets(error, 'parser error'); return !!error; });
});

test('legacy task API remains authenticated and sandbox opt-in; summaries never return credentials', () => fixture(async f => {
  const request = await f.serve();
  assert.equal((await request('/api/state', { authenticated: false })).status, 401);
  assert.equal((await request('/api/tasks', { method: 'POST', body: { accounts: [credential()] }, headers: { origin: 'https://untrusted.example.invalid' } })).status, 401);
  assert.equal(f.store.listTasks().length, 0);
  const response = await request('/api/tasks', { method: 'POST', body: { accounts: [credential()] } });
  assert.equal(response.status, 201); const added = await response.json(); noSecrets(added);
  const work = f.store.claimNext(); assert.equal(work.runtime.noSandbox, false);
  assert.equal(work.runtime.operation || 'login', 'login');
  f.store.finishAttempt(work.task.id, work.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
  noSecrets(await (await request('/api/state')).json());
  const firstDetail = await (await request('/api/tasks/' + work.task.id)).json();
  noSecrets({ task: firstDetail.task, attempts: firstDetail.attempts }); noUntrustedSubmitted(firstDetail.events);
  const rotated = await request('/api/mfa/rotate', { method: 'POST', body: { taskIds: [work.task.id], runtime: { operation: 'login', httpContinuation: true } } });
  assert.equal(rotated.status, 201); const task = (await rotated.json()).tasks[0];
  const rotation = f.store.claimNext(); assert.equal(rotation.task.id, task.id);
  assert.equal(rotation.runtime.operation, 'rotate-mfa'); assert.equal(rotation.runtime.httpContinuation, false);
  const rotationDetail = await (await request('/api/tasks/' + task.id)).json();
  noSecrets({ task: rotationDetail.task, attempts: rotationDetail.attempts }); noUntrustedSubmitted(rotationDetail.events);
}));

test('invalid batched import and invalid saved-account selection never partially enqueue tasks', () => fixture(async f => {
  const request = await f.serve();
  const rejected = await request('/api/tasks', { method: 'POST', body: { accounts: [credential(), { ...credential('audit.bad@example.invalid'), totpSecret: '!' }] } });
  assert.equal(rejected.status, 400); noSecrets(await rejected.json()); assert.equal(f.store.listTasks().length, 0);
  const [old] = f.store.addTasks([credential()]); finishFailure(f.store, old);
  const before = f.store.listTasks().length;
  const selected = await request('/api/mfa/rotate', { method: 'POST', body: { taskIds: [old.id, 'missing-synthetic-account'] } });
  assert.equal(selected.status, 404); noSecrets(await selected.json()); assert.equal(f.store.listTasks().length, before);
}));

test('durable step history survives store/API restart and cannot persist injected secret payloads', () => fixture(async f => {
  const [task] = f.store.addTasks([credential()]); const work = f.store.claimNext();
  for (const stage of ['proxy_connect', 'email_submit', 'password_verify', 'mfa_secret', 'mfa_confirm']) {
    f.store.appendEvent(task.id, work.attempt.id, { stage, state: 'started', details: { httpStatus: 200,
      password: PASSWORD, proxyURL: credential().proxyURL, totpSecret: OLD_SEED, newTotpSecret: NEW_SEED,
      token: PRIVATE.at(-1) }, submitted: { email: EMAIL, password: PASSWORD, proxyPassword: PROXY_PASSWORD,
      totpSecret: OLD_SEED, newTotpSecret: NEW_SEED, authorization: PRIVATE.at(-1) },
      labelZh: PASSWORD, detailZh: OLD_SEED, errorCode: PROXY_PASSWORD });
  }
  f.store.finishAttempt(task.id, work.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
  const before = f.store.listEvents(task.id); const beforeAttempts = f.store.listAttempts(task.id);
  const injected = before.filter(event => ['proxy_connect', 'email_submit', 'password_verify', 'mfa_secret', 'mfa_confirm'].includes(event.stage) && event.state === 'started');
  assert.equal(injected.length, 5);
  for (const row of injected) {
    assert.deepEqual(row.submitted, { email: EMAIL, password: PASSWORD, totpSecret: OLD_SEED });
    assert.equal(row.details.newTotpSecret, NEW_SEED);
    assert.equal(row.details.password, undefined); assert.equal(row.details.proxyURL, undefined); assert.equal(row.details.token, undefined);
    noUntrustedSubmitted(row.submitted);
  }
  noUntrustedSubmitted(before);
  await f.reopen();
  assert.deepEqual(f.store.listEvents(task.id), before); assert.deepEqual(f.store.listAttempts(task.id), beforeAttempts);
  const request = await f.serve(); const response = await request('/api/tasks/' + task.id);
  assert.equal(response.status, 200); const detail = await response.json(); noSecrets({ task: detail.task, attempts: detail.attempts }); noUntrustedSubmitted(detail.events);
  assert.deepEqual(detail.events, before);
  assertEncryptedColumns(f.store);
}));

test('scheduler logs real submitted account/proxy context, not an untrusted worker-supplied identity', () => fixture(async f => {
  const [task] = f.store.addTasks([credential()], { operation: 'rotate-mfa' });
  await f.serve(); f.scheduler.start(); await settled(f.store, task.id);
  const rows = f.store.listEvents(task.id); noUntrustedSubmitted(rows);
  for (const stage of ['proxy_connect', 'email_submit', 'mfa_secret', 'mfa_confirm']) {
    const event = rows.find(row => row.stage === stage && row.state === 'started'); assert.ok(event, 'expected synthetic stage ' + stage);
    assert.ok(event.submitted && typeof event.submitted === 'object', 'submitted context must survive scheduler/store normalization for ' + stage);
    const expected = {
      proxy_connect: { operation: 'rotate-mfa', email: EMAIL, proxy: { protocol: 'http:', host: '127.0.0.1', port: 2260, authenticated: true, username: 'audit-' + EMAIL, password: PROXY_PASSWORD } },
      email_submit: { operation: 'rotate-mfa', email: EMAIL },
      mfa_secret: { operation: 'rotate-mfa', email: EMAIL, newBinding: { method: 'TOTP', status: 'requested', secret: '', encryptedCredentialUpdated: false } },
      mfa_confirm: { operation: 'rotate-mfa', email: EMAIL, totpSecret: OLD_SEED, newBinding: { method: 'TOTP', status: 'confirmation-submitted', secret: '', encryptedCredentialUpdated: false } }
    }[stage];
    assert.deepEqual(event.submitted, expected, 'step log must contain the exact host-owned input for ' + stage);
  }
}, async ({ onProgress }) => {
  let seq = 0;
  for (const stage of ['proxy_connect', 'email_submit', 'mfa_secret', 'mfa_confirm'])
    onProgress({ seq: ++seq, at: new Date().toISOString(), stage, state: 'started',
      submitted: { email: 'forged@example.invalid', password: PASSWORD, proxyURL: credential().proxyURL, newTotpSecret: NEW_SEED } });
  return { success: false, errorCode: 'MFA_RESULT_INVALID' };
}));

test('confirmed MFA state persists across restart, affects only its account and exports only after verification', () => fixture(async f => {
  const [old] = f.store.addTasks([credential()]); finishFailure(f.store, old);
  const [other] = f.store.addTasks([credential('audit.other@example.invalid')]); finishFailure(f.store, other);
  const selected = f.store.rotationAccounts({ taskIds: [old.id] });
  const [rotation] = f.store.addTasks(selected, { operation: 'rotate-mfa' }); const work = f.store.claimNext();
  assert.throws(() => f.store.rotationExport([rotation.id]), error => error.code === 'RESULT_NOT_AVAILABLE');
  f.store.finishAttempt(rotation.id, work.attempt.id, { status: 'succeeded', resultPath: artifact(f.directory, work), newTotpSecret: NEW_SEED });
  await f.reopen();
  assert.equal(f.store.rotationAccounts({ taskIds: [old.id] })[0].totpSecret, NEW_SEED);
  assert.equal(f.store.rotationAccounts({ taskIds: [other.id] })[0].totpSecret, OLD_SEED);
  assert.equal(f.store.getTask(rotation.id).rotationVerified, true);
  assert.equal(f.store.rotationExport([rotation.id]).split('----')[2].trim(), NEW_SEED);
  noSecrets(f.store.listTasks()); const rotationLogs = f.store.listEvents(rotation.id); noUntrustedSubmitted(rotationLogs);
  const completed = rotationLogs.at(-1); assert.equal(completed.submitted.newBinding.secret, NEW_SEED); assert.equal(completed.submitted.newBinding.status, 'verified');
  const request = await f.serve();
  assert.equal((await request('/api/mfa/export', { method: 'POST', authenticated: false, body: { taskIds: [rotation.id] } })).status, 401);
  const exported = await request('/api/mfa/export', { method: 'POST', body: { taskIds: [rotation.id] } });
  assert.equal(exported.status, 200); assert.equal(exported.headers.get('cache-control'), 'no-store');
  assert.match(exported.headers.get('content-disposition'), /attachment/);
  const exportBody = await exported.text(); assert.equal(exportBody.includes(NEW_SEED), true, 'only explicit authenticated export may reveal a new synthetic seed');
}));

test('HTML control IDs are unique and all label/ARIA references resolve', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate IDs make modal/table bindings ambiguous');
  const existing = new Set(ids);
  for (const match of html.matchAll(/\b(?:for|aria-labelledby|aria-describedby|aria-controls)=["']([^"']+)["']/g))
    for (const id of match[1].split(/\s+/)) assert.equal(existing.has(id), true, 'unresolved accessible control reference: ' + id);
});

test('malformed, oversized and duplicate legacy task batches have no partial side effects or secret echoes', () => fixture(async f => {
  const request = await f.serve();
  const bodies = [null, [], 'AUDIT_SYNTHETIC_BEARER_DO_NOT_USE',
    { accounts: [] }, { accounts: [credential(), credential(EMAIL.toUpperCase())] },
    { accounts: [credential()], runtime: { noSandbox: 'true' } },
    { accounts: [credential()], runtime: { image: 'a'.repeat(257) } },
    { accounts: [credential()], runtime: { timeoutMS: 9999 } },
    { accounts: [credential()], padding: 'x'.repeat(1024 * 1024 + 1) },
    { accounts: Array.from({ length: 101 }, (_, i) => credential('audit.boundary' + i + '@example.invalid')) }];
  for (const body of bodies) {
    const response = await request('/api/tasks', { method: 'POST', body });
    assert.equal(response.status >= 400 && response.status < 500, true, 'invalid batch must produce a client error');
    noSecrets(await response.json(), 'validation API error');
    assert.equal(f.store.listTasks().length, 0, 'invalid batch must not enqueue even its valid prefix');
  }
}));

test('saved-account MFA rejects busy/repeated selections atomically and leaves another account untouched', () => fixture(async f => {
  const request = await f.serve(); const [busy] = f.store.addTasks([credential()]);
  const requestRotation = taskIds => request('/api/mfa/rotate', { method: 'POST', body: { taskIds } });
  for (const ids of [[busy.id], [busy.id, busy.id]]) {
    const response = await requestRotation(ids);
    assert.equal(response.status === 400 || response.status === 409, true); noSecrets(await response.json());
    assert.equal(f.store.listTasks().length, 1);
  }
  finishFailure(f.store, busy);
  const [other] = f.store.addTasks([credential('audit.boundary-other@example.invalid')]);
  const running = f.store.claimNext(); assert.equal(running.task.id, other.id);
  const rejected = await requestRotation([busy.id, other.id]); assert.equal(rejected.status, 409);
  assert.equal(f.store.listTasks().length, 2, 'mixed selection cannot partially queue the idle account');
  assert.equal(f.store.getTask(busy.id).status, 'failed'); assert.equal(f.store.getTask(other.id).status, 'running');
}));

test('attempt-filtered detail cannot mix another account or silently replace an earlier failure after retry', () => fixture(async f => {
  const request = await f.serve(); const [one] = f.store.addTasks([credential()]);
  const first = finishFailure(f.store, one); const oldEvents = f.store.listEvents(one.id, { attemptId: first.attempt.id });
  const [two] = f.store.addTasks([credential('audit.isolation@example.invalid')]);
  const foreign = finishFailure(f.store, two);
  const rejected = await request('/api/tasks/' + one.id + '?attemptId=' + foreign.attempt.id); assert.equal(rejected.status, 404);
  const retried = await request('/api/tasks/' + one.id + '/retry', { method: 'POST', body: { credential: { password: PASSWORD, totpSecret: OLD_SEED, proxyURL: credential().proxyURL } } });
  assert.equal(retried.status, 200); const retry = f.store.claimNext();
  f.store.finishAttempt(one.id, retry.attempt.id, { status: 'failed', errorCode: 'RATE_LIMITED' });
  const detail = await (await request('/api/tasks/' + one.id + '?attemptId=' + first.attempt.id)).json();
  assert.equal(detail.attempts.length, 2); assert.deepEqual(detail.events, oldEvents); noSecrets({ task: detail.task, attempts: detail.attempts }); noUntrustedSubmitted(detail.events);
  assert.equal(detail.events.every(event => event.attemptId === first.attempt.id), true);
  await f.reopen(); assert.deepEqual(f.store.listEvents(one.id, { attemptId: first.attempt.id }), oldEvents);
}));

test('frontend literal DOM bindings resolve after category/modal restructuring', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
  const ids = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]));
  for (const match of app.matchAll(/\$\(\s*["']([^"']+)["']\s*\)/g))
    assert.equal(ids.has(match[1]), true, 'stale frontend DOM binding: ' + match[1]);
  assert.equal(/\b(?:localStorage|sessionStorage)\s*\.\s*setItem\s*\(/.test(app), false,
    'credentials/token-bearing UI state must not be copied to browser storage');
});

test('one shared proxy/runtime configuration is reused by distinct account actions after API/store restart', () => fixture(async f => {
  let request = await f.serve();
  const imported = await request('/api/accounts/import', { method: 'POST', body: { text:
    EMAIL + '----' + PASSWORD + '----' + OLD_SEED + '\r\naudit+two@example.invalid----' + PASSWORD + '----' + OLD_SEED } });
  assert.equal(imported.status, 201); const accounts = (await imported.json()).accounts;
  assert.equal(accounts.length, 2); assert.equal(f.store.listTasks().length, 0, 'import saves credentials but must not initiate a login or rotation');
  const configured = await request('/api/settings', { method: 'PUT', body: {
    proxyURL: 'http://audit-{email}:' + PROXY_PASSWORD + '@127.0.0.1:2260',
    runtime: { timeoutMS: 67000, noSandbox: false, httpContinuation: true }, concurrency: 3 } });
  assert.equal(configured.status, 200); const saved = (await configured.json()).settings; noSecrets(saved);
  assert.equal(saved.concurrency, 3); assert.equal(f.scheduler.concurrency, 3);
  let response = await request('/api/accounts/run', { method: 'POST', body: { accountIds: [accounts[0].id] } });
  assert.equal(response.status, 201); let work = f.store.claimNext();
  assert.equal(work.runtime.timeoutMS, 67000); assert.equal(work.runtime.noSandbox, false);
  assert.equal(decodeURIComponent(new URL(work.credential.proxyURL).username), 'audit-' + EMAIL);
  assert.equal(new URL(work.credential.proxyURL).password, PROXY_PASSWORD);
  f.store.finishAttempt(work.task.id, work.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
  await f.reopen(); request = await f.serve();
  const state = await (await request('/api/state')).json(); assert.deepEqual(state.settings, saved); noSecrets(state); assert.equal(state.scheduler.concurrency, 3);
  response = await request('/api/accounts/run', { method: 'POST', body: { accountIds: [accounts[1].id], operation: 'rotate-mfa' } });
  assert.equal(response.status, 201); work = f.store.claimNext();
  assert.equal(work.runtime.operation, 'rotate-mfa'); assert.equal(work.runtime.timeoutMS, 67000);
  assert.equal(work.runtime.noSandbox, false); assert.equal(work.runtime.httpContinuation, false);
  assert.equal(decodeURIComponent(new URL(work.credential.proxyURL).username), 'audit-audit+two@example.invalid');
  assert.equal(new URL(work.credential.proxyURL).password, PROXY_PASSWORD);
  assert.equal(f.store.listAccounts().length, 2, 'repeated operations append processing history, not duplicate account identities');
  assert.equal(f.store.listTasks().length, 2); noSecrets(await (await request('/api/accounts')).json());
  const legacyConcurrency = await request('/api/concurrency', { method: 'POST', body: { concurrency: 5 } });
  assert.equal(legacyConcurrency.status, 200); assert.equal((await legacyConcurrency.json()).scheduler.concurrency, 5);
  assert.equal(f.store.getSettings().concurrency, 5); assert.equal(f.store.getSettings().runtime.timeoutMS, 67000);
  await f.reopen(); request = await f.serve();
  const restarted = await (await request('/api/state')).json();
  assert.equal(restarted.settings.concurrency, 5); assert.equal(restarted.scheduler.concurrency, 5); noSecrets(restarted);
}));

test('every new workbench API rejects missing auth and cross-origin mutations without changing persistent state', () => fixture(async f => {
  const request = await f.serve(), settings = f.store.getSettings();
  const routes = [['/api/settings', 'GET'], ['/api/settings', 'PUT', { proxyURL: credential().proxyURL }],
    ['/api/accounts', 'GET'], ['/api/accounts/import', 'POST', { accounts: [credential()] }],
    ['/api/accounts/run', 'POST', { accountIds: ['synthetic-missing-id'] }], ['/api/logs', 'GET'],
    ['/api/mfa/rotate', 'POST', { accountIds: ['synthetic-missing-id'] }]];
  for (const [route, method, body] of routes) {
    const response = await request(route, { method, body, authenticated: false });
    assert.equal(response.status, 401, route); noSecrets(await response.json(), 'unauthenticated error');
    if (method !== 'GET') {
      const foreign = await request(route, { method, body, headers: { origin: 'https://untrusted.example.invalid' } });
      assert.equal(foreign.status, 401, route); noSecrets(await foreign.json(), 'cross-origin error');
    }
  }
  assert.equal(f.store.listAccounts().length, 0); assert.equal(f.store.listTasks().length, 0);
  assert.deepEqual(f.store.getSettings(), settings); assert.equal(f.store.listLogs().length, 0);
}));

test('new settings/import HTTP failures are atomic, including invalid suffixes and mixed valid-invalid updates', () => fixture(async f => {
  const request = await f.serve();
  assert.equal((await request('/api/settings', { method: 'PUT', body: { proxyURL: credential().proxyURL, runtime: { timeoutMS: 57000 } } })).status, 200);
  assert.equal((await request('/api/accounts/import', { method: 'POST', body: { accounts: [credential()] } })).status, 201);
  const saved = f.store.getSettings(), accounts = f.store.listAccounts();
  const invalidSettings = [null, [], { unknown: PASSWORD }, { proxyURL: 'http://127.0.0.1:8', runtime: { timeoutMS: 1 } },
    { proxyURL: 'http://127.0.0.1:8', runtime: null }, { proxyURL: 'socks5://127.0.0.1:8', runtime: { timeoutMS: 25000 } },
    { runtime: { noSandbox: 'true' } }, { runtime: { operation: 'rotate-mfa' } },
    ...[0, 9, 2.5, '4', null].map(concurrency => ({ concurrency })),
    { concurrency: 8, proxyURL: 'http://127.0.0.1:8', runtime: { timeoutMS: 1 } }];
  for (const body of invalidSettings) {
    const response = await request('/api/settings', { method: 'PUT', body });
    assert.equal(response.status, 400); noSecrets(await response.json()); assert.deepEqual(f.store.getSettings(), saved);
    assert.equal(f.scheduler.concurrency, saved.concurrency, 'failed persistence must also roll back the live scheduler setting');
  }
  const invalidImports = [{ text: EMAIL + '----' + PASSWORD + '----' + OLD_SEED + '\ninvalid----' + PASSWORD },
    { accounts: [{ ...credential(), password: 'SYNTHETIC_REPLACEMENT_MUST_NOT_SAVE' }, { ...credential('new@example.invalid'), totpSecret: '!' }] },
    { accounts: [credential(), credential(EMAIL.toUpperCase())] }, { text: '', accounts: [credential()] },
    { accounts: Array.from({ length: 101 }, (_, i) => credential('oversize' + i + '@example.invalid')) }];
  for (const body of invalidImports) {
    const response = await request('/api/accounts/import', { method: 'POST', body });
    assert.equal(response.status >= 400 && response.status < 500, true); noSecrets(await response.json());
    assert.deepEqual(f.store.listAccounts(), accounts); assert.equal(f.store.accountsForRun([accounts[0].id])[0].password, PASSWORD);
    assert.equal(f.store.listTasks().length, 0);
  }
  await f.reopen(); assert.deepEqual(f.store.getSettings(), saved); assert.deepEqual(f.store.listAccounts(), accounts);
}));

test('new account-run rejects malformed/mixed selections without queuing a valid prefix or modifying account credentials', () => fixture(async f => {
  const request = await f.serve();
  const imported = await request('/api/accounts/import', { method: 'POST', body: { accounts: [credential(), credential('run.other@example.invalid')].map(({ proxyURL, ...account }) => account) } });
  assert.equal(imported.status, 201); const accounts = (await imported.json()).accounts;
  const noProxy = await request('/api/accounts/run', { method: 'POST', body: { accountIds: [accounts[0].id] } }); assert.equal(noProxy.status, 400);
  assert.equal(f.store.listTasks().length, 0, 'missing shared proxy cannot silently fall back to direct networking');
  assert.equal((await request('/api/settings', { method: 'PUT', body: { proxyURL: credential().proxyURL } })).status, 200);
  const invalid = [[], [null], ['x'.repeat(81)], [accounts[0].id, accounts[0].id], [accounts[0].id, 'unknown-synthetic-id']];
  for (const accountIds of invalid) {
    const response = await request('/api/accounts/run', { method: 'POST', body: { accountIds } });
    assert.equal(response.status === 400 || response.status === 404, true); noSecrets(await response.json()); assert.equal(f.store.listTasks().length, 0);
  }
  for (const body of [{ accountIds: [accounts[0].id], operation: 'delete' }, { accountIds: [accounts[0].id], runtime: null }])
    assert.equal((await request('/api/accounts/run', { method: 'POST', body })).status, 400);
  const run = await request('/api/accounts/run', { method: 'POST', body: { accountIds: [accounts[1].id] } }); assert.equal(run.status, 201);
  const work = f.store.claimNext();
  const mixed = await request('/api/accounts/run', { method: 'POST', body: { accountIds: [accounts[0].id, accounts[1].id], operation: 'rotate-mfa' } });
  assert.equal(mixed.status, 409); noSecrets(await mixed.json()); assert.equal(f.store.listTasks().length, 1);
  assert.equal(f.store.getTask(work.task.id).status, 'running'); assert.equal(f.store.listAccounts()[0].lastTaskId, null);
}));

test('global log cursor reads every persisted step beyond 1000 entries exactly once, including terminal outcome after restart', () => fixture(async f => {
  const [task] = f.store.addTasks([credential()]); const work = f.store.claimNext();
  for (let i = 0; i < 1005; i++) f.store.appendEvent(task.id, work.attempt.id, { stage: 'email_submit', state: 'started', details: { requestCount: i } });
  f.store.finishAttempt(task.id, work.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
  const saved = f.store.listEvents(task.id, { limit: 10000 }); assert.equal(saved.length > 1000, true);
  await f.reopen(); const request = await f.serve(), rows = []; let cursor = 0;
  for (let page = 0; page < 20; page++) {
    const response = await request('/api/logs?taskId=' + task.id + '&limit=137&afterId=' + cursor); assert.equal(response.status, 200);
    const payload = await response.json(); noSecrets({ nextAfterId: payload.nextAfterId, hasMore: payload.hasMore }); noUntrustedSubmitted(payload.logs); assert.equal(Array.isArray(payload.logs), true);
    if (!payload.logs.length) { assert.equal(payload.nextAfterId, cursor); break; }
    assert.equal(payload.logs.every(event => event.id > cursor), true); rows.push(...payload.logs);
    assert.equal(payload.nextAfterId, payload.logs.at(-1).id); cursor = payload.nextAfterId;
  }
  assert.deepEqual(rows.map(row => row.id), saved.map(row => row.id)); assert.equal(rows.at(-1).state, 'failed');
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  const mismatch = await request('/api/logs?taskId=' + task.id + '&attemptId=other-synthetic-attempt');
  assert.equal(mismatch.status, 200); assert.deepEqual((await mismatch.json()).logs, []);
  for (const query of ['afterId=-1', 'afterId=1.2', 'afterId=9007199254740992', 'limit=0', 'limit=10001', 'accountId='])
    assert.equal((await request('/api/logs?' + query)).status, 400, query);
}));
