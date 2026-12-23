'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomBytes } = require('node:crypto');
const { BatchStore } = require('../lib/batch-store.cjs');
const { createBatchHTTPServer } = require('../lib/batch-http-server.cjs');
const credential = email => ({ email, password: 'SYNTHETIC_DELETE_PASSWORD', totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', proxyURL: 'http://proxy.example.invalid:9' });
async function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'account-delete-')), key = randomBytes(32);
  let store = new BatchStore({ directory, key });
  const f = { directory, get store() { return store; }, reopen() { store.close(); store = new BatchStore({ directory, key }); } };
  try { await run(f); } finally { store.close(); key.fill(0); assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir())); fs.rmSync(directory, { recursive: true, force: true }); }
}
function rows(store) { return Object.fromEntries(['accounts','account_trash','account_tasks','tasks','attempts','events'].map(table => [table, store.db.prepare('SELECT * FROM ' + table).all()])); }
function cancelled(f, email) { const [task] = f.store.addTasks([credential(email)]); f.store.cancelQueued(task.id); return task; }

test('purge unused trashed account, preserve shared settings, persist and allow reimport as a new identity', () => fixture(f => {
  const [account] = f.store.importAccounts({ accounts: [credential('unused@example.invalid')] });
  const settings = f.store.updateSettings({ proxyURL: 'http://proxy.example.invalid:9', concurrency: 3 });
  f.store.deleteAccount(account.id);
  assert.deepEqual(f.store.purgeAccount(account.id), { id: account.id, deletedTasks: 0, deletedAttempts: 0, deletedLogs: 0 });
  f.reopen(); assert.equal(f.store.listAccounts().length, 0); assert.deepEqual(f.store.listTrash(), []); assert.deepEqual(f.store.getSettings(), settings);
  const [again] = f.store.importAccounts({ accounts: [credential('unused@example.invalid')] }); assert.notEqual(again.id, account.id);
}));

test('purge all task attempts, logs and local files, not another account; no resurrection on reopen', () => fixture(f => {
  const [a,b] = f.store.importAccounts({ accounts: [credential('remove@example.invalid'), credential('keep@example.invalid')] });
  const [first] = f.store.addTasks([credential(a.email)]), work = f.store.claimNext();
  f.store.finishAttempt(first.id, work.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
  f.store.retryTasks([first.id]); f.store.cancelQueued(first.id);
  const second = cancelled(f, a.email), keep = cancelled(f, b.email);
  // Old history can be unlinked; matching email_key must still be removed.
  f.store.db.prepare('DELETE FROM account_tasks WHERE task_id=?').run(second.id);
  for (const task of [first,second,keep]) { const folder = path.join(f.directory, 'attempts', task.id, 'fixture-attempt'); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'lifecycle.json'), '{"synthetic":true}'); }
  const keepLogs = f.store.listLogs({ accountId: b.id }), logs = f.store.listLogs().filter(log => log.email === a.email).length;
  f.store.deleteAccount(a.id);
  assert.deepEqual(f.store.purgeAccount(a.id), { id: a.id, deletedTasks: 2, deletedAttempts: 1, deletedLogs: logs });
  for (const task of [first,second]) {
    assert.equal(f.store.getTask(task.id), null); assert.equal(f.store.listEvents(task.id).length, 0); assert.equal(f.store.listAttempts(task.id).length, 0); assert(!fs.existsSync(path.join(f.directory, 'attempts', task.id)));
    for (const table of ['tasks','account_tasks','attempts','events']) assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE ' + (table === 'tasks' ? 'id' : 'task_id') + '=?').get(task.id).n, 0);
  }
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id=?').get(a.id).n, 0);
  assert.deepEqual(f.store.listTrash(), []); assert.deepEqual(f.store.listLogs({ accountId: b.id }), keepLogs); assert(fs.existsSync(path.join(f.directory, 'attempts', keep.id)));
  assert.equal(f.store.db.prepare('PRAGMA foreign_key_check').all().length, 0);
  f.reopen(); assert.equal(f.store.getAccount(a.id), null); assert.equal(f.store.listAccounts().length, 1); assert.deepEqual(f.store.listTrash(), []); assert.deepEqual(f.store.listLogs({ accountId: b.id }), keepLogs);
}));

test('queued and running accounts cannot be trashed; terminal cancelled accounts can be trashed and purged', () => fixture(f => {
  const [task] = f.store.addTasks([credential('busy@example.invalid')]), account = f.store.listAccounts()[0];
  for (const running of [false,true]) { if (running) f.store.claimNext(); const before = rows(f.store); assert.throws(() => f.store.deleteAccount(account.id), { code: 'BATCH_ACCOUNT_BUSY' }); assert.deepEqual(rows(f.store), before); }
  const work = f.store.getTask(task.id); f.store.finishAttempt(task.id, work.currentAttemptId, { status: 'cancelled' });
  assert.equal(f.store.deleteAccount(account.id).trashed, true);
  assert.equal(f.store.purgeAccount(account.id).deletedTasks, 1);
}));

test('bad IDs and repeated trash/purge are rejected without changing unrelated records', () => fixture(f => {
  const [account] = f.store.importAccounts({ accounts: [credential('one@example.invalid')] }); const before = rows(f.store);
  for (const id of [null, '', '../attempts', 'x'.repeat(81), 1]) {
    assert.throws(() => f.store.deleteAccount(id), { code: 'BATCH_INPUT_REJECTED' });
    assert.throws(() => f.store.purgeAccount(id), { code: 'BATCH_INPUT_REJECTED' });
  }
  assert.throws(() => f.store.deleteAccount('missing'), { code: 'BATCH_ACCOUNT_NOT_FOUND' });
  assert.throws(() => f.store.purgeAccount('missing'), { code: 'BATCH_ACCOUNT_NOT_FOUND' }); assert.deepEqual(rows(f.store), before);
  f.store.deleteAccount(account.id); assert.throws(() => f.store.deleteAccount(account.id), { code: 'BATCH_ACCOUNT_NOT_FOUND' });
  f.store.purgeAccount(account.id); assert.throws(() => f.store.purgeAccount(account.id), { code: 'BATCH_ACCOUNT_NOT_FOUND' });
}));

test('SQL failure rolls back every purge table before touching task files', () => fixture(f => {
  const task = cancelled(f, 'sql@example.invalid'), account = f.store.listAccounts()[0];
  f.store.deleteAccount(account.id); const before = rows(f.store);
  const folder = path.join(f.directory, 'attempts', task.id); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'fixture.log'), 'preserve');
  f.store.db.exec("CREATE TRIGGER reject_delete BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_DELETE_FAILURE'); END");
  assert.throws(() => f.store.purgeAccount(account.id), /SYNTHETIC_DELETE_FAILURE/); assert.deepEqual(rows(f.store), before); assert.equal(fs.readFileSync(path.join(folder, 'fixture.log'), 'utf8'), 'preserve');
}));

test('purge rejects linked task directories and preserves records and out-of-tree files', () => fixture(f => {
  const task = cancelled(f, 'links@example.invalid'), account = f.store.listAccounts()[0];
  f.store.deleteAccount(account.id); const before = rows(f.store);
  const outside = path.join(f.directory, 'unrelated'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep'), 'preserve');
  fs.mkdirSync(path.join(f.directory, 'attempts')); fs.symlinkSync(outside, path.join(f.directory, 'attempts', task.id), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => f.store.purgeAccount(account.id), { code: 'BATCH_RESULT_PATH_REJECTED' }); assert.deepEqual(rows(f.store), before); assert.equal(fs.readFileSync(path.join(outside, 'keep'), 'utf8'), 'preserve');
}));

test('API trash/purge requires token, rejects foreign origins/busy tasks and clears historical endpoints', () => fixture(async f => {
  const task = cancelled(f, 'api@example.invalid'), account = f.store.listAccounts()[0], token = 'SYNTHETIC_DELETE_ACCESS_TOKEN_123456789';
  const api = createBatchHTTPServer({ store: f.store, scheduler: { getState: () => ({ running: false, concurrency: 2 }) }, token });
  const endpoint = await api.listen(), route = '/api/accounts/' + account.id, purgeRoute = '/api/trash/' + account.id;
  const request = (url, method = 'GET', auth = true, origin) => fetch(endpoint + url, { method, headers: { ...(auth ? { authorization: 'Bearer ' + token } : {}), ...(origin ? { origin } : {}) } });
  try {
    assert.equal((await request(route, 'DELETE', false)).status, 401); assert.equal((await request(route, 'DELETE', true, 'http://evil.invalid')).status, 401); assert(f.store.getAccount(account.id));
    const queued = f.store.addTasks([credential(account.email)])[0]; assert.equal((await request(route, 'DELETE')).status, 409); f.store.cancelQueued(queued.id);
    const logs = f.store.listLogs({ accountId: account.id }).length;
    const response = await request(route, 'DELETE'); assert.equal(response.status, 200); const soft = (await response.json()).deleted;
    assert.deepEqual(soft, { id: account.id, trashed: true, deletedAt: soft.deletedAt }); assert(Number.isFinite(Date.parse(soft.deletedAt)));
    assert.equal((await request(route, 'DELETE')).status, 404); assert.equal((await request('/api/tasks/' + task.id)).status, 404); assert.equal((await request('/api/tasks/' + task.id + '/download')).status, 404);
    assert.deepEqual((await (await request('/api/logs?accountId=' + account.id)).json()).logs, []); assert.deepEqual((await (await request('/api/state')).json()).accounts, []);
    assert.equal((await request(purgeRoute, 'DELETE', false)).status, 401); assert.equal((await request(purgeRoute, 'DELETE', true, 'http://evil.invalid')).status, 401); assert.equal(f.store.listTrash().length, 1);
    const purged = await request(purgeRoute, 'DELETE'); assert.equal(purged.status, 200);
    assert.deepEqual(await purged.json(), { deleted: { id: account.id, deletedTasks: 2, deletedAttempts: 0, deletedLogs: logs } });
    assert.equal((await request(purgeRoute, 'DELETE')).status, 404); assert.deepEqual((await (await request('/api/state')).json()).trashAccounts, []);
  } finally { await api.close(); }
}));