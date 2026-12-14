'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { BatchStore } = require('../lib/batch-store.cjs');
const { BatchScheduler } = require('../lib/batch-scheduler.cjs');
const credential = email => ({ email, password: 'SCHEDULER_FAKE_PASSWORD', totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', proxyURL: 'http://fake-user:FAKE_PROXY_PASSWORD@proxy.example.invalid:2260' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate, timeout = 5000) { const start = Date.now(); while (!predicate()) { if (Date.now() - start > timeout) throw Error('TEST_WAIT_TIMEOUT'); await sleep(5); } }
function fixture() { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-scheduler-test-')), key = randomBytes(32), store = new BatchStore({ directory, key }); return { directory, key, store, async destroy(scheduler) { if (scheduler) await scheduler.stop(); store.close(); fs.rmSync(directory, { recursive: true, force: true }); } }; }
function resultFile(f, taskId, attemptId) { const p = path.join(f.directory, 'attempts', taskId, attemptId, 'account.json'); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify({ synthetic: true }), { flag: 'wx', mode: 0o600 }); return p; }
function progress(stage, seq) { return { schema: 'oauth-progress-v1', seq, at: new Date().toISOString(), stage, state: 'started', details: {}, labelZh: 'UNTRUSTED_SECRET_LABEL', percent: 100 }; }

test('two concurrent accounts are bounded, independently persisted and report ordered Chinese stages', async () => {
  const f = fixture(); let scheduler, count = 0, max = 0; const activeEmails = new Set(), seen = [];
  try {
    scheduler = new BatchScheduler({ store: f.store, concurrency: 2, executor: async ({ taskId, attemptId, credential: c, onProgress }) => {
      assert(!activeEmails.has(c.email.toLowerCase())); activeEmails.add(c.email.toLowerCase()); count++; max = Math.max(max, count); seen.push(taskId);
      onProgress(progress('container_start', 1)); onProgress(progress('browser_start', 2)); onProgress(progress('challenge_wait', 3)); onProgress(progress('completed', 4));
      assert.equal(f.store.getTask(taskId).percent < 100, true); await sleep(30); const file = resultFile(f, taskId, attemptId); count--; activeEmails.delete(c.email.toLowerCase()); return { success: true, resultPath: file };
    } });
    const tasks = scheduler.enqueue(Array.from({ length: 6 }, (_, i) => credential('c' + i + '@example.invalid'))); scheduler.start();
    await waitFor(() => f.store.listTasks().every(t => t.status === 'succeeded')); assert.equal(max, 2); assert.equal(seen.length, 6); assert.equal(scheduler.active.size, 0);
    for (const t of tasks) { const saved = f.store.getTask(t.id), events = f.store.listEvents(t.id); assert.equal(saved.percent, 100); assert.equal(saved.resultAvailable, true); assert(events.some(e => /无头浏览器/.test(e.labelZh))); assert.equal(events.at(-1).stage, 'completed'); assert.equal(events.at(-1).percent, 100); assert(!JSON.stringify(events).includes('UNTRUSTED_SECRET_LABEL')); }
  } finally { await f.destroy(scheduler); }
});
test('lowering concurrency does not abort owned running attempts and gates later starts', async () => {
  const f = fixture(); let scheduler; const releases = new Map(), starts = [], aborts = [];
  try {
    scheduler = new BatchScheduler({ store: f.store, concurrency: 2, executor: ({ taskId, attemptId, signal }) => new Promise(resolve => { starts.push(taskId); signal.addEventListener('abort', () => { aborts.push(taskId); resolve({ success: false, errorCode: 'CANCELLED' }); }); releases.set(taskId, () => resolve({ success: true, resultPath: resultFile(f, taskId, attemptId) })); }) });
    scheduler.enqueue(Array.from({ length: 3 }, (_, i) => credential('lower' + i + '@example.invalid'))); scheduler.start(); await waitFor(() => starts.length === 2);
    scheduler.setConcurrency(1); assert.equal(aborts.length, 0); releases.get(starts[0])(); await waitFor(() => scheduler.active.size === 1); await sleep(20); assert.equal(starts.length, 2);
    releases.get(starts[1])(); await waitFor(() => starts.length === 3); releases.get(starts[2])(); await waitFor(() => f.store.listTasks().every(t => t.status === 'succeeded')); assert.equal(aborts.length, 0);
  } finally { await f.destroy(scheduler); }
});
test('wrong password fails once, explicit retry makes a second attempt and never overlaps the account', async () => {
  const f = fixture(); let scheduler, calls = 0; const usedCredentials = [];
  try {
    scheduler = new BatchScheduler({ store: f.store, executor: async ({ taskId, attemptId, credential: c }) => { calls++; usedCredentials.push(c.password); if (calls === 1) return { success: false, errorCode: 'INVALID_CREDENTIALS' }; return { success: true, resultPath: resultFile(f, taskId, attemptId) }; } });
    const [task] = scheduler.enqueue([credential('manual@example.invalid')]); scheduler.start(); await waitFor(() => f.store.getTask(task.id).status === 'failed'); await sleep(40); assert.equal(calls, 1); const old = f.store.listAttempts(task.id)[0]; assert.equal(f.store.getTask(task.id).lastError.retryable, false);
    scheduler.retry([task.id], { credentials: { [task.id]: { password: 'CORRECTED_SYNTHETIC_PASSWORD' } } }); await waitFor(() => f.store.getTask(task.id).status === 'succeeded'); assert.equal(calls, 2); assert.equal(usedCredentials[1], 'CORRECTED_SYNTHETIC_PASSWORD'); assert.deepEqual(f.store.listAttempts(task.id)[0], old);
  } finally { await f.destroy(scheduler); }
});
test('stop cancels and awaits only owned running attempts, queued tasks stay queued', async () => {
  const f = fixture(); let scheduler, active = 0, observedAbort = 0;
  try {
    scheduler = new BatchScheduler({ store: f.store, concurrency: 2, executor: ({ signal }) => new Promise(resolve => { active++; signal.addEventListener('abort', () => { observedAbort++; setTimeout(() => { active--; resolve({ success: false, errorCode: 'CANCELLED' }); }, 20); }, { once: true }); }) });
    scheduler.enqueue(Array.from({ length: 4 }, (_, i) => credential('stop' + i + '@example.invalid'))); scheduler.start(); await waitFor(() => active === 2); await scheduler.stop();
    assert.equal(active, 0); assert.equal(observedAbort, 2); assert.equal(scheduler.active.size, 0); assert.equal(f.store.listTasks().filter(t => t.status === 'cancelled').length, 2); assert.equal(f.store.listTasks().filter(t => t.status === 'queued').length, 2);
  } finally { await f.destroy(scheduler); }
});
test('single cancel does not cancel another account and queued cancel invents no attempt', async () => {
  const f = fixture(); let scheduler; const pending = new Map();
  try {
    scheduler = new BatchScheduler({ store: f.store, concurrency: 1, executor: ({ taskId, attemptId, signal }) => new Promise(resolve => { pending.set(taskId, () => resolve({ success: true, resultPath: resultFile(f, taskId, attemptId) })); signal.addEventListener('abort', () => resolve({ success: false, errorCode: 'CANCELLED' }), { once: true }); }) });
    const tasks = scheduler.enqueue([credential('cancel-a@example.invalid'), credential('cancel-b@example.invalid')]); scheduler.start(); await waitFor(() => scheduler.active.size === 1);
    const queued = f.store.listTasks().find(t => t.status === 'queued'), running = f.store.listTasks().find(t => t.status === 'running'); await scheduler.cancel(queued.id); assert.equal(f.store.listAttempts(queued.id).length, 0); await scheduler.cancel(running.id); assert.equal(f.store.getTask(running.id).status, 'cancelled'); assert.equal(f.store.getTask(queued.id).status, 'cancelled'); assert.equal(tasks.length, 2);
  } finally { await f.destroy(scheduler); }
});
test('exception messages and rejected worker progress never reach durable/public records', async () => {
  const f = fixture(); let scheduler;
  try {
    scheduler = new BatchScheduler({ store: f.store, executor: async ({ onProgress }) => { assert.equal(onProgress({ ...progress('password_verify', 1), stage: 'SECRET_STAGE' }), false); onProgress(progress('password_verify', 2)); assert.equal(onProgress(progress('email_submit', 1)), false); throw Error('RAW_FAKE_PASSWORD_EXCEPTION'); } });
    const [task] = scheduler.enqueue([credential('errors@example.invalid')]); scheduler.start(); await waitFor(() => f.store.getTask(task.id).status === 'failed');
    const result = f.store.getTask(task.id); assert.equal(result.lastError.code, 'UNKNOWN_ERROR'); assert.match(result.lastError.messageZh, /未知/); const json = JSON.stringify([result, f.store.listAttempts(task.id), f.store.listEvents(task.id)]); assert(!json.includes('RAW_FAKE_PASSWORD_EXCEPTION')); assert(!json.includes('SECRET_STAGE')); assert(result.percent < 100);
  } finally { await f.destroy(scheduler); }
});
test('invalid worker success artifact becomes an explicit failure, not a successful result', async () => {
  const f = fixture(); let scheduler;
  try {
    scheduler = new BatchScheduler({ store: f.store, executor: async () => ({ success: true, resultPath: '/outside/account.json' }) }); const [task] = scheduler.enqueue([credential('badresult@example.invalid')]); scheduler.start(); await waitFor(() => f.store.getTask(task.id).status === 'failed'); assert.equal(f.store.getTask(task.id).resultAvailable, false); assert.equal(f.store.getTask(task.id).lastError.code, 'BATCH_RESULT_PATH_REJECTED');
  } finally { await f.destroy(scheduler); }
});
test('concurrency range is 1..8 and repeat start cannot duplicate work', async () => {
  const f = fixture(); let scheduler, calls = 0;
  try {
    assert.throws(() => new BatchScheduler({ store: f.store, executor: async () => ({}), concurrency: 0 }), e => e.code === 'BATCH_CONCURRENCY_REJECTED'); assert.throws(() => new BatchScheduler({ store: f.store, executor: async () => ({}), concurrency: 9 }), e => e.code === 'BATCH_CONCURRENCY_REJECTED');
    scheduler = new BatchScheduler({ store: f.store, executor: async () => { calls++; return { success: false, errorCode: 'INVALID_TOTP' }; } }); const [task] = scheduler.enqueue([credential('start@example.invalid')]); scheduler.start(); scheduler.start(); await waitFor(() => f.store.getTask(task.id).status === 'failed'); assert.equal(calls, 1); assert.throws(() => scheduler.setConcurrency(9), e => e.code === 'BATCH_CONCURRENCY_REJECTED');
  } finally { await f.destroy(scheduler); }
});
test('corrupt queued credentials fail clearly while a later account executes and emits changes', async () => {
  const f = fixture(); let scheduler, reopened; const called = [], changes = [];
  try {
    const [bad] = f.store.addTasks([credential('broken@example.invalid')]), [good] = f.store.addTasks([credential('healthy@example.invalid')]); f.store.close();
    const db = new DatabaseSync(path.join(f.directory, 'batch.sqlite')); db.prepare('UPDATE tasks SET credential=?,created_at=? WHERE id=?').run(Buffer.alloc(40, 1), '2000-01-01T00:00:00.000Z', bad.id); db.close();
    reopened = new BatchStore({ directory: f.directory, key: f.key });
    scheduler = new BatchScheduler({ store: reopened, concurrency: 1, executor: async ({ taskId, attemptId }) => { called.push(taskId); return { success: true, resultPath: resultFile(f, taskId, attemptId) }; } }); scheduler.on('change', id => changes.push(id)); scheduler.start();
    await waitFor(() => reopened.getTask(good.id).status === 'succeeded'); assert.deepEqual(called, [good.id]); assert.equal(reopened.getTask(bad.id).status, 'failed'); assert.equal(reopened.getTask(bad.id).lastError.code, 'BATCH_SECRET_CORRUPTED'); assert.equal(reopened.listAttempts(bad.id).length, 0); assert(changes.includes(bad.id)); assert.equal(reopened.listEvents(bad.id).at(-1).state, 'failed');
  } finally { if (scheduler) await scheduler.stop(); if (reopened) reopened.close(); await f.destroy(); }
});
test('durable running records recover as interrupted before new queued execution', async () => {
  const f = fixture(); let scheduler; const [old] = f.store.addTasks([credential('interrupted@example.invalid')]); f.store.claimNext();
  try { scheduler = new BatchScheduler({ store: f.store, executor: async () => { throw Error('No queued work expected'); } }); scheduler.start(); await sleep(20); assert.equal(f.store.getTask(old.id).status, 'interrupted'); assert.equal(f.store.listAttempts(old.id).length, 1); assert.equal(f.store.getTask(old.id).attemptCount, 1); assert.equal(scheduler.active.size, 0); } finally { await f.destroy(scheduler); }
});
