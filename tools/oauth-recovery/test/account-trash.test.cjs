'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomBytes } = require('node:crypto');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { BatchStore } = require('../lib/batch-store.cjs');
const { createBatchHTTPServer } = require('../lib/batch-http-server.cjs');

// All stores, keys, credentials and results are disposable synthetic fixtures.
// The scheduler below only writes to this store; HTTP requests use loopback only.
const PASSWORD = 'SYNTHETIC_TRASH_PASSWORD', SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const ROTATED_SECRET = 'KRSXG5DSNFXGOZLQ', RESULT_TOKEN = 'SYNTHETIC_TRASH_RESULT_TOKEN';
const PROXY = 'http://synthetic-user:SYNTHETIC_PROXY_PASSWORD@proxy.example.invalid:9/';
const credential = email => ({ email, password: PASSWORD, totpSecret: SECRET, proxyURL: PROXY });
const tables = ['meta', 'accounts', 'account_trash', 'account_tasks', 'tasks', 'attempts', 'events'];
const rows = store => Object.fromEntries(tables.map(table => [table, store.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()]));
function safe(value, directory) {
  const json = JSON.stringify(value);
  for (const secret of [PASSWORD, SECRET, ROTATED_SECRET, PROXY, 'SYNTHETIC_PROXY_PASSWORD', RESULT_TOKEN, directory].filter(Boolean)) assert(!json.includes(secret), 'public response exposed a synthetic secret or local path');
}
function softResult(result, id) {
  assert.deepEqual(result, { id, trashed: true, deletedAt: result.deletedAt });
  assert.equal(typeof result.deletedAt, 'string');
  assert.equal(new Date(result.deletedAt).toISOString(), result.deletedAt);
}
async function fixture(run) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'account-trash-'))), key = randomBytes(32);
  let store = new BatchStore({ directory, key });
  const f = { directory, get store() { return store; }, reopen() { store.close(); store = new BatchStore({ directory, key }); } };
  try { await run(f); } finally { store.close(); key.fill(0); assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir())); fs.rmSync(directory, { recursive: true, force: true }); }
}
function history(f, email, { success = false, rotation = false } = {}) {
  const [task] = f.store.addTasks([credential(email)], rotation ? { operation: 'rotate-mfa' } : {});
  const work = f.store.claimNext(); assert.equal(work.task.id, task.id);
  const file = path.join(f.directory, 'attempts', task.id, work.attempt.id, success ? 'account.json' : 'fixture.log');
  const contents = success ? JSON.stringify({ synthetic: true, access_token: RESULT_TOKEN }) : 'SYNTHETIC_TRASH_HISTORY_LOG';
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, contents, { flag: 'wx', mode: 0o600 });
  f.store.finishAttempt(task.id, work.attempt.id, success ? { status: 'succeeded', resultPath: file, ...(rotation ? { newTotpSecret: ROTATED_SECRET } : {}) } : { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
  return { task: f.store.getTask(task.id), attempt: work.attempt, file, contents };
}
async function withAPI(f, run) {
  const calls = [], token = 'SYNTHETIC_TRASH_API_TOKEN_12345678901234567890';
  const scheduler = {
    getState: () => ({ running: false, concurrency: 2, activeCount: 0 }),
    enqueue(entries, runtime) { calls.push('enqueue'); return f.store.addTasks(entries, runtime); },
    retry(ids, options) { calls.push('retry'); return f.store.retryTasks(ids, options); }
  };
  const api = createBatchHTTPServer({ store: f.store, scheduler, token });
  const endpoint = await api.listen(); assert.equal(new URL(endpoint).hostname, '127.0.0.1');
  const request = (route, { method = 'GET', body, auth = true, headers = {} } = {}) => {
    assert(route.startsWith('/api/'));
    // Native HTTP preserves an explicit Host header; fetch may discard it.
    return new Promise((resolve, reject) => {
      const req = http.request(endpoint + route, { method, headers: { ...(auth ? { authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } }, res => {
        const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
        res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })));
      });
      req.on('error', reject); req.setTimeout(5000, () => req.destroy(new Error('synthetic loopback request timed out')));
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  };
  try { await run({ request, calls }); } finally { await api.close(); }
}
async function errorResponse(response, status, code) {
  assert.equal(response.status, status); const value = await response.json(); assert.equal(value.error.code, code); safe(value); return value;
}

test('schema 3 has an account_trash primary key, timestamp and enforced account foreign key', () => fixture(f => {
  assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version, 3);
  const columns = f.store.db.prepare('PRAGMA table_info(account_trash)').all();
  assert.equal(columns.find(column => column.name === 'account_id').pk, 1);
  assert.equal(columns.find(column => column.name === 'deleted_at').notnull, 1);
  assert(f.store.db.prepare('PRAGMA foreign_key_list(account_trash)').all().some(fk => fk.table === 'accounts' && fk.from === 'account_id' && fk.to === 'id'));
  assert.throws(() => f.store.db.prepare('INSERT INTO account_trash(account_id,deleted_at) VALUES(?,?)').run('missing', new Date().toISOString()), /FOREIGN KEY/);
  const [account] = f.store.importAccounts({ accounts: [credential('schema@example.invalid')] });
  f.store.deleteAccount(account.id); const before = rows(f.store);
  assert.throws(() => f.store.db.prepare('INSERT INTO account_trash(account_id,deleted_at) VALUES(?,?)').run(account.id, new Date().toISOString()), /UNIQUE/);
  assert.deepEqual(rows(f.store), before); assert.deepEqual(f.store.db.prepare('PRAGMA foreign_key_check').all(), []);
}));

test('unused account can be trashed and restored with the same identity and credentials without enqueueing', () => fixture(f => {
  const [account] = f.store.importAccounts({ accounts: [credential('unused@example.invalid')] });
  const settings = f.store.updateSettings({ proxyURL: PROXY, concurrency: 3 }), original = rows(f.store);
  const deleted = f.store.deleteAccount(account.id); softResult(deleted, account.id);
  assert.equal(f.store.getAccount(account.id), null); assert.deepEqual(f.store.listAccounts(), []);
  assert.deepEqual(f.store.listTrash(), [{ ...account, deletedAt: deleted.deletedAt }]); safe(f.store.listTrash(), f.directory);
  f.reopen(); assert.equal(f.store.getAccount(account.id), null); assert.equal(f.store.listTrash()[0].deletedAt, deleted.deletedAt);
  assert.deepEqual(f.store.restoreAccount(account.id), account); assert.deepEqual(f.store.listTrash(), []);
  assert.deepEqual(f.store.accountsForRun([account.id]), [credential(account.email)]);
  assert.deepEqual(f.store.listTasks(), []); assert.equal(f.store.claimNext(), null);
  assert.deepEqual(f.store.getSettings(), settings); assert.deepEqual(rows(f.store), original);
  f.reopen(); assert.deepEqual(f.store.getAccount(account.id), account); assert.deepEqual(f.store.listTrash(), []);
}));

test('trash hides all history reads; restart and restore retain credentials, attempts, events, task files and other accounts', () => fixture(f => {
  const failed = history(f, 'history@example.invalid'), success = history(f, failed.task.email, { success: true });
  const other = history(f, 'other@example.invalid');
  const account = f.store.listAccounts().find(a => a.email === failed.task.email), keep = f.store.getAccount(other.task.accountId);
  const settings = f.store.updateSettings({ proxyURL: PROXY, concurrency: 4 });
  const original = rows(f.store), tasks = f.store.listTasks(), logs = f.store.listLogs();
  const events = f.store.listEvents(failed.task.id), attempts = f.store.listAttempts(failed.task.id);
  assert(events.length > 0); assert.equal(attempts.length, 1);
  const deleted = f.store.deleteAccount(account.id); softResult(deleted, account.id);
  const trash = [{ ...account, deletedAt: deleted.deletedAt }];
  for (const table of tables.filter(t => t !== 'account_trash')) assert.deepEqual(rows(f.store)[table], original[table], table + ' changed during soft-delete');
  for (const reopen of [false, true]) {
    if (reopen) f.reopen();
    assert.equal(f.store.getAccount(account.id), null); assert.deepEqual(f.store.listAccounts(), [keep]); assert.deepEqual(f.store.listTrash(), trash); safe(f.store.listTrash(), f.directory);
    assert.deepEqual(f.store.listTasks(), [other.task]);
    for (const item of [failed, success]) {
      assert.equal(f.store.getTask(item.task.id), null); assert.deepEqual(f.store.listAttempts(item.task.id), []);
      assert.deepEqual(f.store.listEvents(item.task.id), []); assert.deepEqual(f.store.listEvents(item.task.id, { attemptId: item.attempt.id }), []);
      assert.deepEqual(f.store.listLogs({ taskId: item.task.id }), []); assert.deepEqual(f.store.listLogs({ attemptId: item.attempt.id }), []);
      assert.equal(fs.readFileSync(item.file, 'utf8'), item.contents);
    }
    assert.deepEqual(f.store.listLogs({ accountId: account.id }), []);
    assert.deepEqual(f.store.listLogs(), logs.filter(log => log.accountId === keep.id));
    assert.equal(f.store.claimNext(), null); assert.deepEqual(f.store.getSettings(), settings);
  }
  assert.deepEqual(f.store.restoreAccount(account.id), account);
  assert.deepEqual(f.store.accountsForRun([account.id]), [credential(account.email)]);
  assert.deepEqual(f.store.listTasks(), tasks); assert.deepEqual(f.store.listLogs(), logs);
  assert.deepEqual(f.store.listEvents(failed.task.id), events); assert.deepEqual(f.store.listAttempts(failed.task.id), attempts);
  assert.equal(f.store.getResultPath(success.task.id), success.file);
  assert.deepEqual(rows(f.store), original); assert.equal(f.store.claimNext(), null);
  for (const item of [failed, success, other]) assert.equal(fs.readFileSync(item.file, 'utf8'), item.contents);
  f.reopen(); assert.deepEqual(f.store.getAccount(account.id), account); assert.deepEqual(f.store.listLogs(), logs); assert.deepEqual(f.store.getSettings(), settings);
}));

test('legacy unlinked task history is hidden by case-normalized email and remains recoverable after restart', () => fixture(f => {
  const item = history(f, 'Legacy@example.invalid'), account = f.store.getAccount(item.task.accountId);
  const logs = f.store.listEvents(item.task.id), attempts = f.store.listAttempts(item.task.id);
  f.store.db.prepare('DELETE FROM account_tasks WHERE task_id=?').run(item.task.id);
  f.store.deleteAccount(account.id);
  for (const reopen of [false, true]) {
    if (reopen) f.reopen();
    assert.equal(f.store.getTask(item.task.id), null); assert.deepEqual(f.store.listTasks(), []);
    assert.deepEqual(f.store.listEvents(item.task.id), []); assert.deepEqual(f.store.listAttempts(item.task.id), []);
    assert.deepEqual(f.store.listLogs(), []); assert.equal(f.store.getAccount(account.id), null); assert.equal(f.store.listTrash()[0].id, account.id);
  }
  f.store.restoreAccount(account.id); assert.equal(f.store.getTask(item.task.id).id, item.task.id);
  assert.deepEqual(f.store.listEvents(item.task.id), logs); assert.deepEqual(f.store.listAttempts(item.task.id), attempts); assert.equal(fs.readFileSync(item.file, 'utf8'), item.contents);
}));

test('trashed identities reject import, task creation, retries, MFA rotation and export atomically', t => fixture(async f => {
  const failed = history(f, 'blocked@example.invalid'), rotated = history(f, failed.task.email, { success: true, rotation: true });
  const other = history(f, 'allowed@example.invalid'), account = f.store.getAccount(failed.task.accountId);
  assert(f.store.rotationExport([rotated.task.id]).includes(ROTATED_SECRET));
  f.store.deleteAccount(account.id); const before = rows(f.store);
  const changed = { ...credential(account.email.toUpperCase()), password: 'SYNTHETIC_REPLACEMENT_PASSWORD' };
  const operations = [
    ['JSON import', () => f.store.importAccounts({ accounts: [changed] })],
    ['text import', () => f.store.importAccounts({ text: [changed.email, changed.password, changed.totpSecret].join('----') })],
    ['atomic mixed import', () => f.store.importAccounts({ accounts: [credential('new@example.invalid'), changed] })],
    ['task creation', () => f.store.addTasks([changed])],
    ['atomic mixed task creation', () => f.store.addTasks([credential(other.task.email), changed])],
    ['rotation task creation', () => f.store.addTasks([changed], { operation: 'rotate-mfa' })],
    ['old task retry', () => f.store.retryTasks([failed.task.id])],
    ['retry with replacement credentials', () => f.store.retryTasks([failed.task.id], { credentials: { [failed.task.id]: changed } })],
    ['atomic mixed retry', () => f.store.retryTasks([other.task.id, failed.task.id])],
    ['rotation by historical task', () => f.store.rotationAccounts({ taskIds: [failed.task.id] })],
    ['verified rotation export', () => f.store.rotationExport([rotated.task.id])]
  ];
  for (const [label, operation] of operations) await t.test(label, () => { try { assert.throws(operation, { code: 'BATCH_ACCOUNT_IN_TRASH' }, label); } finally { assert.deepEqual(rows(f.store), before, label + ' changed records'); } });
  assert.throws(() => f.store.accountsForRun([account.id]), { code: 'BATCH_TASK_NOT_FOUND' });
  assert.throws(() => f.store.rotationAccounts({ accountIds: [account.id] }), { code: 'BATCH_TASK_NOT_FOUND' });
  assert.deepEqual(rows(f.store), before); assert.equal(f.store.claimNext(), null);
  f.store.restoreAccount(account.id); assert.equal(f.store.rotationExport([rotated.task.id]).includes(ROTATED_SECRET), true);
  assert.equal(f.store.accountsForRun([account.id])[0].password, PASSWORD);
}));

test('active accounts cannot be purged; restore/purge missing or malformed IDs preserve all records', () => fixture(f => {
  const item = history(f, 'active@example.invalid'), account = f.store.getAccount(item.task.accountId), before = rows(f.store);
  assert.throws(() => f.store.purgeAccount(account.id), { code: 'BATCH_ACCOUNT_NOT_IN_TRASH' });
  for (const method of ['restoreAccount', 'purgeAccount']) {
    for (const id of [null, '', '../attempts', 'x'.repeat(81), 1]) assert.throws(() => f.store[method](id), { code: 'BATCH_INPUT_REJECTED' });
    assert.throws(() => f.store[method]('missing'), { code: 'BATCH_ACCOUNT_NOT_FOUND' });
  }
  assert.deepEqual(rows(f.store), before); assert.equal(fs.readFileSync(item.file, 'utf8'), item.contents);
}));

test('failed soft-delete and restore SQL transactions preserve all data, files and trash membership', () => fixture(f => {
  const item = history(f, 'rollback@example.invalid'), account = f.store.getAccount(item.task.accountId);
  let before = rows(f.store);
  f.store.db.exec("CREATE TRIGGER reject_trash BEFORE INSERT ON account_trash BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_TRASH_FAILURE'); END");
  assert.throws(() => f.store.deleteAccount(account.id), /SYNTHETIC_TRASH_FAILURE/); assert.deepEqual(rows(f.store), before);
  f.store.db.exec('DROP TRIGGER reject_trash'); f.store.deleteAccount(account.id); before = rows(f.store);
  f.store.db.exec("CREATE TRIGGER reject_restore BEFORE DELETE ON account_trash BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_RESTORE_FAILURE'); END");
  assert.throws(() => f.store.restoreAccount(account.id), /SYNTHETIC_RESTORE_FAILURE/); assert.deepEqual(rows(f.store), before);
  assert.equal(fs.readFileSync(item.file, 'utf8'), item.contents); assert.equal(f.store.getAccount(account.id), null);
}));

for (const version of [0, 1, 2]) test('schema ' + version + ' without account_trash migrates to 3 and retains encrypted history and files', () => fixture(f => {
  const item = history(f, 'migration@example.invalid'), task = f.store.getTask(item.task.id), events = f.store.listEvents(item.task.id), attempts = f.store.listAttempts(item.task.id);
  const encrypted = Buffer.from(f.store.db.prepare('SELECT credential FROM tasks WHERE id=?').get(task.id).credential);
  f.store.db.exec('DROP TABLE account_trash');
  // Versions before durable accounts exercise the real history backfill path.
  if (version < 2) f.store.db.exec('DROP TABLE account_tasks; DROP TABLE accounts');
  f.store.db.exec('PRAGMA user_version=' + version); f.reopen();
  assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version, 3); assert.deepEqual(f.store.listTrash(), []);
  const account = f.store.listAccounts()[0]; assert.equal(account.email, task.email);
  assert.deepEqual(f.store.accountsForRun([account.id]), [credential(task.email)]);
  assert.deepEqual(f.store.getTask(task.id), { ...task, accountId: account.id }); assert.deepEqual(f.store.listEvents(task.id), events); assert.deepEqual(f.store.listAttempts(task.id), attempts);
  assert.deepEqual(Buffer.from(f.store.db.prepare('SELECT credential FROM tasks WHERE id=?').get(task.id).credential), encrypted);
  assert.equal(fs.readFileSync(item.file, 'utf8'), item.contents); assert.deepEqual(f.store.db.prepare('PRAGMA foreign_key_check').all(), []);
  const deleted = f.store.deleteAccount(account.id); f.reopen(); assert.equal(f.store.getTask(task.id), null); assert.equal(f.store.listTrash()[0].deletedAt, deleted.deletedAt);
  assert.equal(f.store.restoreAccount(account.id).id, account.id); assert.equal(f.store.claimNext(), null);
}));

test('unsupported future schema fails closed and releases the store lock', () => fixture(f => {
  const [account] = f.store.importAccounts({ accounts: [credential('future@example.invalid')] }); const before = rows(f.store);
  f.store.db.exec('PRAGMA user_version=4'); assert.throws(() => f.reopen(), { code: 'BATCH_SCHEMA_UNSUPPORTED' });
  const db = new DatabaseSync(path.join(f.directory, 'batch.sqlite'));
  try { assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4); db.exec('PRAGMA user_version=3'); } finally { db.close(); }
  f.reopen(); assert.deepEqual(rows(f.store), before); assert.deepEqual(f.store.getAccount(account.id), account);
}));

test('trash list, restore and purge APIs enforce token, Origin and Host checks without mutation', () => fixture(async f => {
  const item = history(f, 'auth@example.invalid'); f.store.deleteAccount(item.task.accountId); const before = rows(f.store);
  await withAPI(f, async ({ request, calls }) => {
    for (const [route, method] of [['/api/trash', 'GET'], ['/api/trash/' + item.task.accountId + '/restore', 'POST'], ['/api/trash/' + item.task.accountId, 'DELETE']]) {
      for (const options of [{ auth: false }, { headers: { authorization: 'Bearer WRONG_SYNTHETIC_TOKEN' } }, { headers: { origin: 'http://evil.invalid' } }, { headers: { Host: 'evil.invalid' } }]) {
        await errorResponse(await request(route, { method, ...options }), 401, 'API_UNAUTHORIZED'); assert.deepEqual(rows(f.store), before);
      }
    }
    assert.deepEqual(calls, []);
  });
}));

test('API state, trash, restore and purge round trip hides history and downloads until explicit restoration', () => fixture(async f => {
  const success = history(f, 'api-roundtrip@example.invalid', { success: true }), other = history(f, 'api-keep@example.invalid');
  const account = f.store.getAccount(success.task.accountId), keep = f.store.getAccount(other.task.accountId), settings = f.store.getSettings();
  const logs = f.store.listLogs({ accountId: account.id }), original = rows(f.store);
  await withAPI(f, async ({ request, calls }) => {
    assert.deepEqual((await (await request('/api/state')).json()).trashAccounts, []); assert.deepEqual(await (await request('/api/trash')).json(), { accounts: [] });
    await errorResponse(await request('/api/trash/' + account.id, { method: 'DELETE' }), 409, 'BATCH_ACCOUNT_NOT_IN_TRASH');
    for (const [route, method] of [['/api/trash/missing/restore', 'POST'], ['/api/trash/missing', 'DELETE']]) await errorResponse(await request(route, { method }), 404, 'BATCH_ACCOUNT_NOT_FOUND');
    const initialDownload = await request('/api/tasks/' + success.task.id + '/download'); assert.equal(initialDownload.status, 200); assert.equal(await initialDownload.text(), success.contents);
    let response = await request('/api/accounts/' + account.id, { method: 'DELETE' }); assert.equal(response.status, 200);
    const deleted = (await response.json()).deleted; softResult(deleted, account.id);
    const expectedTrash = [{ ...account, deletedAt: deleted.deletedAt }];
    response = await request('/api/trash'); assert.equal(response.status, 200); const trash = await response.json(); assert.deepEqual(trash, { accounts: expectedTrash }); safe(trash, f.directory);
    const state = await (await request('/api/state')).json(); assert.deepEqual(state.accounts, [keep]); assert.deepEqual(state.tasks, [other.task]); assert.deepEqual(state.trashAccounts, expectedTrash); safe(state, f.directory);
    assert.deepEqual(await (await request('/api/accounts')).json(), { accounts: [keep] });
    for (const route of ['/api/tasks/' + success.task.id, '/api/tasks/' + success.task.id + '/download', '/api/tasks/' + success.task.id + '/attempts/' + success.attempt.id + '/screenshot']) await errorResponse(await request(route), 404, 'BATCH_TASK_NOT_FOUND');
    for (const query of ['accountId=' + account.id, 'taskId=' + success.task.id, 'attemptId=' + success.attempt.id]) assert.deepEqual((await (await request('/api/logs?' + query)).json()).logs, []);
    response = await request('/api/trash/' + account.id + '/restore', { method: 'POST', body: {} }); assert.equal(response.status, 200); assert.deepEqual(await response.json(), { account });
    assert.deepEqual(calls, []); assert.deepEqual(rows(f.store), original); assert.equal(f.store.claimNext(), null);
    assert.equal((await request('/api/tasks/' + success.task.id)).status, 200); response = await request('/api/tasks/' + success.task.id + '/download'); assert.equal(response.status, 200); assert.equal(await response.text(), success.contents);
    assert.deepEqual((await (await request('/api/logs?accountId=' + account.id)).json()).logs, logs);
    await errorResponse(await request('/api/trash/' + account.id + '/restore', { method: 'POST' }), 404, 'BATCH_ACCOUNT_NOT_FOUND');
    await request('/api/accounts/' + account.id, { method: 'DELETE' });
    response = await request('/api/trash/' + account.id, { method: 'DELETE' }); assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { deleted: { id: account.id, deletedTasks: 1, deletedAttempts: 1, deletedLogs: logs.length } });
    assert(!fs.existsSync(path.join(f.directory, 'attempts', success.task.id))); assert.equal(fs.readFileSync(other.file, 'utf8'), other.contents); assert.deepEqual(f.store.getSettings(), settings);
    await errorResponse(await request('/api/trash/' + account.id + '/restore', { method: 'POST' }), 404, 'BATCH_ACCOUNT_NOT_FOUND');
    assert.deepEqual((await (await request('/api/state')).json()).trashAccounts, []); assert.deepEqual(calls, []);
  });
  f.reopen(); assert.equal(f.store.getAccount(account.id), null); assert.deepEqual(f.store.listTrash(), []); assert.deepEqual(f.store.getAccount(keep.id), keep); assert.deepEqual(f.store.getSettings(), settings);
}));

test('API import, task creation, rotation and export cannot reactivate a trashed identity', t => fixture(async f => {
  const failed = history(f, 'api-blocked@example.invalid'), rotated = history(f, failed.task.email, { success: true, rotation: true });
  const account = f.store.getAccount(failed.task.accountId); f.store.deleteAccount(account.id); const before = rows(f.store);
  await withAPI(f, async ({ request }) => {
    const routes = [
      ['/api/accounts/import', { accounts: [credential(account.email.toUpperCase())] }],
      ['/api/tasks', { accounts: [credential(account.email.toUpperCase())] }],
      ['/api/mfa/rotate', { taskIds: [failed.task.id] }],
      ['/api/mfa/rotate', { accounts: [credential(account.email.toUpperCase())] }],
      ['/api/mfa/export', { taskIds: [rotated.task.id] }],
      ['/api/tasks/' + failed.task.id + '/retry', {}]
    ];
    for (const [route, body] of routes) await t.test(route + ' ' + Object.keys(body).join(','), async () => { try { await errorResponse(await request(route, { method: 'POST', body }), 409, 'BATCH_ACCOUNT_IN_TRASH'); } finally { assert.deepEqual(rows(f.store), before); } });
    await errorResponse(await request('/api/accounts/run', { method: 'POST', body: { accountIds: [account.id] } }), 404, 'BATCH_TASK_NOT_FOUND');
    const retry = await request('/api/retry-failed', { method: 'POST', body: {} }); assert.equal(retry.status, 200); assert.deepEqual((await retry.json()).tasks, []);
    assert.deepEqual(rows(f.store), before); assert.equal(f.store.claimNext(), null);
  });
}));