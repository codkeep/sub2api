'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { BatchStore } = require('../lib/batch-store.cjs');
const credential = email => ({ email, password: 'FAKE_PRIVATE_PASSWORD_FOR_TEST', totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', proxyURL: 'http://fake-proxy-user:FAKE_PROXY_PASSWORD@proxy.example.invalid:2260' });
const event = (stage = 'password_verify', state = 'started') => ({ schema: 'oauth-progress-v1', seq: 1, at: new Date().toISOString(), stage, state, percent: 100, labelZh: 'FAKE_RAW_LABEL_SECRET', detailZh: 'FAKE_RAW_DETAIL_SECRET', details: { httpStatus: 200, unsafe: 'FAKE_RAW_DETAIL_SECRET' } });
function assertEncryptedColumns(f, secrets) {
  const values = [
    ...f.store.db.prepare('SELECT credential FROM tasks').all().map(row => row.credential),
    ...f.store.db.prepare('SELECT credential FROM accounts').all().map(row => row.credential),
    ...f.store.db.prepare("SELECT value FROM meta WHERE key='workbench_settings'").all().map(row => row.value)
  ];
  assert.equal(values.length > 0, true, 'encrypted credential/settings columns must exist');
  for (const value of values) {
    const bytes = Buffer.from(value);
    for (const secret of secrets) assert.equal(bytes.includes(Buffer.from(secret)), false, 'encrypted column contains plaintext secret');
  }
}
function fixture() { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-store-fixture-')); const key = randomBytes(32); let store = new BatchStore({ directory, key }); return { directory, key, get store() { return store; }, close() { store.close(); }, reopen() { store = new BatchStore({ directory, key }); return store; }, destroy() { store.close(); fs.rmSync(directory, { recursive: true, force: true }); } }; }
function artifact(f, taskId, attemptId) { const file = path.join(f.directory, 'attempts', taskId, attemptId, 'account.json'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ synthetic: true }), { flag: 'wx', mode: 0o600 }); return file; }
const rejectsCode = (fn, code) => assert.throws(fn, e => e.code === code);

test('SQLite tasks, attempts and safe progress survive restart; raw credentials are AES-GCM encrypted', () => {
  const f = fixture(); try {
    const [task] = f.store.addTasks([credential('one@example.invalid')], { noSandbox: true });
    assert.equal(task.status, 'queued'); assert.equal(task.attemptCount, 0); const work = f.store.claimNext();
    assert.equal(work.credential.password, credential(task.email).password); assert.equal(work.runtime.noSandbox, true);
    const saved = f.store.appendEvent(task.id, work.attempt.id, event()); assert.equal(saved.stage, 'password_verify'); assert.equal(saved.details.httpStatus, 200); assert.equal(saved.percent < 100, true); assert.equal(saved.details.unsafe, undefined);
    f.store.finishAttempt(task.id, work.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
    f.close(); f.reopen(); const restored = f.store.getTask(task.id); assert.equal(restored.status, 'failed'); assert.equal(restored.lastError.code, 'INVALID_CREDENTIALS'); assert.match(restored.lastError.messageZh, /密码/); assert.equal(restored.lastError.retryable, false);
    assert.equal(f.store.listAttempts(task.id).length, 1); assert.equal(f.store.listEvents(task.id).length >= 4, true);
    f.store.updateSettings({ proxyURL: credential(task.email).proxyURL });
    const summaries = JSON.stringify([f.store.listTasks(), f.store.listAttempts(task.id), f.store.getSettings()]);
    for (const secret of [credential(task.email).password, credential(task.email).totpSecret, credential(task.email).proxyURL, 'FAKE_PROXY_PASSWORD', 'FAKE_RAW_LABEL_SECRET', 'FAKE_RAW_DETAIL_SECRET']) assert.equal(summaries.includes(secret), false, 'summary must not contain a secret');
    const passwordLog = f.store.listEvents(task.id).find(row => row.stage === 'password_verify' && row.state === 'started');
    assert.ok(passwordLog, 'password step log must be present');
    assert.equal(passwordLog.submitted.email, task.email);
    assert.equal(passwordLog.submitted.password, credential(task.email).password);
    assert.equal(passwordLog.submitted.totpSecret, undefined);
    assert.equal(passwordLog.details.unsafe, undefined);
    assert.equal(passwordLog.labelZh, '校验账号密码');
    assert.equal(passwordLog.detailZh, '已开始执行此阶段。');
    assertEncryptedColumns(f, [credential(task.email).password, credential(task.email).totpSecret, credential(task.email).proxyURL, 'FAKE_PROXY_PASSWORD', 'FAKE_RAW_LABEL_SECRET', 'FAKE_RAW_DETAIL_SECRET']);
    assert.equal(fs.readdirSync(f.directory).some(name => /key/i.test(name)), false);
  } finally { f.destroy(); }
});
test('an OS-backed exclusive SQLite lock rejects another process without guessing or killing PIDs', () => {
  const f = fixture(); try {
    const script = `const{BatchStore}=require(${JSON.stringify(require.resolve('../lib/batch-store.cjs'))});try{new BatchStore({directory:process.env.FIXTURE_DIRECTORY,key:Buffer.from(process.env.FIXTURE_KEY,'hex')});process.exit(3)}catch(e){process.stdout.write(e.code||'UNKNOWN');process.exit(e.code==='BATCH_STORE_LOCKED'?0:4)}`;
    const child = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, FIXTURE_DIRECTORY: f.directory, FIXTURE_KEY: f.key.toString('hex') }, encoding: 'utf8', timeout: 10000 });
    assert.equal(child.status, 0); assert.equal(child.stdout, 'BATCH_STORE_LOCKED');
    rejectsCode(() => new BatchStore({ directory: f.directory, key: f.key }), 'BATCH_STORE_LOCKED');
  } finally { f.destroy(); }
});
test('crash releases lock and recovery marks the old running attempt interrupted without retrying', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-store-crash-')), key = randomBytes(32);
  try {
    const script = `const{BatchStore}=require(${JSON.stringify(require.resolve('../lib/batch-store.cjs'))});const s=new BatchStore({directory:process.env.FIXTURE_DIRECTORY,key:Buffer.from(process.env.FIXTURE_KEY,'hex')});s.addTasks([${JSON.stringify(credential('crash@example.invalid'))},${JSON.stringify(credential('queued@example.invalid'))}]);const x=s.claimNext();process.stdout.write(x.task.id);process.exit(0)`;
    const child = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, FIXTURE_DIRECTORY: directory, FIXTURE_KEY: key.toString('hex') }, encoding: 'utf8', timeout: 10000 }); assert.equal(child.status, 0);
    const s = new BatchStore({ directory, key }); try { assert.equal(s.getTask(child.stdout).status, 'running'); const recovered = s.recoverInterrupted(); assert.equal(recovered.length, 1); assert.equal(recovered[0].status, 'interrupted'); assert.equal(recovered[0].lastError.code, 'RECOVERED_INTERRUPTED'); assert.equal(s.listAttempts(child.stdout)[0].status, 'interrupted'); assert.equal(s.listTasks().filter(t => t.status === 'queued').length, 1); assert.equal(s.recoverInterrupted().length, 0); } finally { s.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
test('wrong AES key fails closed and does not strand the scheduler lock', () => {
  const f = fixture(); try { f.store.addTasks([credential('key@example.invalid')]); f.close(); rejectsCode(() => new BatchStore({ directory: f.directory, key: randomBytes(32) }), 'BATCH_STORE_KEY_REJECTED'); assert.equal(f.reopen().listTasks().length, 1); } finally { f.destroy(); }
});
test('new batch validates all entries atomically and caps input at 100', () => {
  const f = fixture(); try {
    rejectsCode(() => f.store.addTasks([credential('ok@example.invalid'), { ...credential('bad@example.invalid'), proxyURL: 'file:///not-a-proxy' }]), 'BATCH_INPUT_REJECTED'); assert.equal(f.store.listTasks().length, 0);
    rejectsCode(() => f.store.addTasks(Array.from({ length: 101 }, (_, i) => credential(`n${i}@example.invalid`))), 'BATCH_LIMIT_EXCEEDED');
    rejectsCode(() => f.store.addTasks([credential('same@example.invalid'), credential('SAME@example.invalid')]), 'BATCH_ACCOUNT_BUSY');
    f.store.addTasks([credential('same@example.invalid')]); rejectsCode(() => f.store.addTasks([credential('SAME@example.invalid')]), 'BATCH_ACCOUNT_BUSY');
  } finally { f.destroy(); }
});
test('retry appends a new attempt, can replace secrets, and preserves the immutable prior attempt', () => {
  const f = fixture(); try {
    const [task] = f.store.addTasks([credential('retry@example.invalid')]); const a = f.store.claimNext(); f.store.appendEvent(task.id, a.attempt.id, event('mfa_verify'));
    f.store.finishAttempt(task.id, a.attempt.id, { status: 'failed', errorCode: 'INVALID_TOTP' }); const old = f.store.listAttempts(task.id)[0];
    assert.equal(f.store.retryTasks([task.id], { credentials: { [task.id]: { password: 'NEW_FAKE_PASSWORD' } } })[0].status, 'queued');
    const b = f.store.claimNext(); assert.equal(b.attempt.number, 2); assert.notEqual(a.attempt.id, b.attempt.id); assert.equal(b.credential.password, 'NEW_FAKE_PASSWORD');
    f.store.finishAttempt(task.id, b.attempt.id, { status: 'succeeded', resultPath: artifact(f, task.id, b.attempt.id) });
    assert.deepEqual(f.store.listAttempts(task.id)[0], old); assert.equal(f.store.getTask(task.id).resultAvailable, true); assert.equal(f.store.getTask(task.id).percent, 100); assert.equal(f.store.listAttempts(task.id)[1].resultPath, undefined); assert.equal(f.store.getResultPath(task.id), path.join(f.directory, 'attempts', task.id, b.attempt.id, 'account.json'));
    rejectsCode(() => f.store.retryTasks([task.id]), 'BATCH_RETRY_NOT_ALLOWED');
  } finally { f.destroy(); }
});
test('cannot retry queued/running tasks or change account identity; all-or-nothing retry', () => {
  const f = fixture(); try {
    const tasks = f.store.addTasks([credential('a@example.invalid'), credential('b@example.invalid')]); const a = f.store.claimNext();
    rejectsCode(() => f.store.retryTasks([tasks[0].id]), 'BATCH_RETRY_NOT_ALLOWED');
    f.store.finishAttempt(a.task.id, a.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' }); const failed = a.task.id;
    rejectsCode(() => f.store.retryTasks([failed], { credentials: { [failed]: { email: 'different@example.invalid' } } }), 'BATCH_INPUT_REJECTED');
    const queued = f.store.listTasks().find(t => t.status === 'queued'); rejectsCode(() => f.store.retryTasks([failed, queued.id]), 'BATCH_RETRY_NOT_ALLOWED'); assert.equal(f.store.getTask(failed).status, 'failed');
  } finally { f.destroy(); }
});
test('explicit retries stop after five attempts without automatic loops', () => {
  const f = fixture(); try { const [task] = f.store.addTasks([credential('limit@example.invalid')]); for (let i = 1; i <= 5; i++) { const a = f.store.claimNext(); assert.equal(a.attempt.number, i); f.store.finishAttempt(task.id, a.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' }); if (i < 5) f.store.retryTasks([task.id]); } rejectsCode(() => f.store.retryTasks([task.id]), 'BATCH_ATTEMPT_LIMIT'); assert.equal(f.store.listAttempts(task.id).length, 5); assert.equal(f.store.claimNext(), null); } finally { f.destroy(); }
});
test('result paths and worker progress cannot cross attempts or leak secrets', () => {
  const f = fixture(); try {
    const [task] = f.store.addTasks([credential('paths@example.invalid')]); const a = f.store.claimNext();
    rejectsCode(() => f.store.finishAttempt(task.id, a.attempt.id, { status: 'succeeded', resultPath: path.join(f.directory, 'outside.json') }), 'BATCH_RESULT_PATH_REJECTED'); assert.equal(f.store.getTask(task.id).status, 'running');
    rejectsCode(() => f.store.appendEvent(task.id, 'not-owned-attempt', event()), 'BATCH_ATTEMPT_NOT_RUNNING');
    rejectsCode(() => f.store.appendEvent(task.id, a.attempt.id, { ...event(), stage: 'FAKE_PRIVATE_STAGE' }), 'BATCH_PROGRESS_REJECTED');
    assert.equal(f.store.appendEvent(task.id, a.attempt.id, event('completed', 'succeeded')), null); assert.equal(f.store.getTask(task.id).percent < 100, true);
    f.store.finishAttempt(task.id, a.attempt.id, { status: 'failed', errorCode: 'arbitrary FAKE_PRIVATE_EXCEPTION' }); const t = f.store.getTask(task.id); assert.equal(t.lastError.code, 'UNKNOWN_ERROR'); assert.equal(t.percent < 100, true); assert(!JSON.stringify(t).includes('FAKE_PRIVATE_EXCEPTION'));
  } finally { f.destroy(); }
});
test('only safe redacted failure-evidence metadata persists, never an absolute screenshot path', () => {
  const f = fixture(); try {
    const [task] = f.store.addTasks([credential('evidence@example.invalid')]), a = f.store.claimNext();
    rejectsCode(() => f.store.finishAttempt(task.id, a.attempt.id, { status: 'failed', errorCode: 'CF_CHALLENGE_TIMEOUT', failureEvidence: { available: true, redacted: false, filename: 'failure.png', sha256: 'a'.repeat(64), bytes: 100, stage: 'challenge_wait', capturedAt: new Date().toISOString() } }), 'BATCH_FAILURE_EVIDENCE_REJECTED');
    f.store.finishAttempt(task.id, a.attempt.id, { status: 'failed', errorCode: 'CF_CHALLENGE_TIMEOUT', failureEvidence: { available: true, redacted: true, filename: 'failure.png', sha256: 'a'.repeat(64), bytes: 100, stage: 'challenge_wait', capturedAt: new Date().toISOString(), path: '/DO_NOT_PERSIST_PRIVATE_PATH' } });
    const publicAttempt = f.store.listAttempts(task.id)[0]; assert.equal(publicAttempt.failureEvidence.available, true); assert.equal(publicAttempt.failureEvidence.path, undefined); assert(!JSON.stringify(publicAttempt).includes('DO_NOT_PERSIST_PRIVATE_PATH'));
  } finally { f.destroy(); }
});
test('corrupt encrypted credential becomes a durable explicit failure without blocking a later account', () => {
  const f = fixture(); try {
    const [bad] = f.store.addTasks([credential('corruption@example.invalid')]), [good] = f.store.addTasks([credential('later@example.invalid')]);
    f.close(); const db = new DatabaseSync(path.join(f.directory, 'batch.sqlite')); db.prepare('UPDATE tasks SET credential=?,created_at=? WHERE id=?').run(Buffer.alloc(40, 1), '2000-01-01T00:00:00.000Z', bad.id); db.close(); f.reopen();
    const claimed = f.store.claimNext(); assert.equal(claimed.task.id, good.id); assert.equal(claimed.credential.email, good.email);
    const failed = f.store.getTask(bad.id); assert.equal(failed.status, 'failed'); assert.equal(failed.lastError.code, 'BATCH_SECRET_CORRUPTED'); assert.equal(failed.stage, 'preparing'); assert.equal(failed.percent, 0); assert.equal(failed.attemptCount, 0); assert.equal(f.store.listAttempts(bad.id).length, 0);
    const last = f.store.listEvents(bad.id).at(-1); assert.equal(last.attemptId, null); assert.equal(last.state, 'failed'); assert.equal(last.errorCode, 'BATCH_SECRET_CORRUPTED');
    rejectsCode(() => f.store.retryTasks([bad.id]), 'BATCH_SECRET_CORRUPTED'); assert.equal(f.store.getTask(bad.id).status, 'failed');
    f.store.retryTasks([bad.id], { credentials: { [bad.id]: { password: 'REPAIRED_FAKE_PASSWORD', totpSecret: credential(bad.email).totpSecret, proxyURL: credential(bad.email).proxyURL } } });
    const repaired = f.store.claimNext(); assert.equal(repaired.task.id, bad.id); assert.equal(repaired.attempt.number, 1); assert.equal(repaired.credential.password, 'REPAIRED_FAKE_PASSWORD');
  } finally { f.destroy(); }
});
test('an all-corrupt queue completes preflight failures and returns no runnable attempt', () => {
  const f = fixture(); try {
    const tasks = f.store.addTasks([credential('corrupt-a@example.invalid'), credential('corrupt-b@example.invalid')]); f.close(); const db = new DatabaseSync(path.join(f.directory, 'batch.sqlite')); db.prepare('UPDATE tasks SET credential=?').run(Buffer.alloc(40, 1)); db.close(); f.reopen();
    assert.equal(f.store.claimNext(), null); for (const task of tasks) { assert.equal(f.store.getTask(task.id).status, 'failed'); assert.equal(f.store.listAttempts(task.id).length, 0); assert.equal(f.store.listEvents(task.id).at(-1).errorCode, 'BATCH_SECRET_CORRUPTED'); }
    f.close(); f.reopen(); assert(f.store.listTasks().every(t => t.status === 'failed')); assert.equal(f.store.claimNext(), null);
  } finally { f.destroy(); }
});
test('a failed corrupt-task event write rolls the failed state back instead of leaving a half mutation', () => {
  const f = fixture(); try {
    const [task] = f.store.addTasks([credential('corrupt-event@example.invalid')]); f.close(); const db = new DatabaseSync(path.join(f.directory, 'batch.sqlite')); db.prepare('UPDATE tasks SET credential=? WHERE id=?').run(Buffer.alloc(40, 1), task.id); db.close(); f.reopen();
    const original = f.store._event, beforeEvents = f.store.listEvents(task.id); f.store._event = () => { const e = new Error('SYNTHETIC_WRITE_FAULT'); e.code = 'BATCH_PERSISTENCE_FAILED'; throw e; };
    rejectsCode(() => f.store.claimNext(), 'BATCH_PERSISTENCE_FAILED'); assert.equal(f.store.getTask(task.id).status, 'queued'); assert.deepEqual(f.store.listEvents(task.id), beforeEvents); assert.equal(f.store.listAttempts(task.id).length, 0);
    f.store._event = original; assert.equal(f.store.claimNext(), null); assert.equal(f.store.getTask(task.id).status, 'failed');
  } finally { f.destroy(); }
});
test('same account cannot be active through two historical tasks or a multi-retry batch', () => {
  const f = fixture(); try {
    const [first] = f.store.addTasks([credential('shared@example.invalid')]); const a = f.store.claimNext(); f.store.finishAttempt(first.id, a.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
    const [second] = f.store.addTasks([credential('SHARED@example.invalid')]); rejectsCode(() => f.store.retryTasks([first.id]), 'BATCH_ACCOUNT_BUSY');
    const b = f.store.claimNext(); f.store.finishAttempt(second.id, b.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
    rejectsCode(() => f.store.retryTasks([first.id, second.id]), 'BATCH_ACCOUNT_BUSY'); assert.equal(f.store.getTask(first.id).status, 'failed'); assert.equal(f.store.getTask(second.id).status, 'failed');
  } finally { f.destroy(); }
});
test('event persistence failure rolls back attempt and task terminal updates atomically', () => {
  const f = fixture(); try {
    const [task] = f.store.addTasks([credential('transaction@example.invalid')]); const a = f.store.claimNext(), original = f.store._event;
    f.store._event = () => { const e = new Error('SYNTHETIC_DURABLE_WRITE_FAULT'); e.code = 'BATCH_PERSISTENCE_FAILED'; throw e; };
    rejectsCode(() => f.store.finishAttempt(task.id, a.attempt.id, { status: 'failed', errorCode: 'INVALID_TOTP' }), 'BATCH_PERSISTENCE_FAILED');
    f.store._event = original; assert.equal(f.store.getTask(task.id).status, 'running'); assert.equal(f.store.listAttempts(task.id)[0].status, 'running');
    f.store.finishAttempt(task.id, a.attempt.id, { status: 'failed', errorCode: 'INVALID_TOTP' }); assert.equal(f.store.getTask(task.id).lastError.code, 'INVALID_TOTP');
  } finally { f.destroy(); }
});
test('unknown evidence reason is normalized and cannot carry a secret diagnostic label', () => {
  const f = fixture(); try {
    const [task] = f.store.addTasks([credential('reason@example.invalid')]); const a = f.store.claimNext(); f.store.finishAttempt(task.id, a.attempt.id, { status: 'failed', errorCode: 'UNKNOWN_ERROR', failureEvidence: { available: false, redacted: false, reasonCode: 'SYNTHETIC_PRIVATE_REASON' } });
    assert.equal(f.store.listAttempts(task.id)[0].failureEvidence.reasonCode, 'UNKNOWN_ERROR'); assert(!JSON.stringify(f.store.listAttempts(task.id)).includes('SYNTHETIC_PRIVATE_REASON'));
  } finally { f.destroy(); }
});
test('queued cancellation is durable and explicitly retryable without inventing an attempt', () => {
  const f = fixture(); try { const [task] = f.store.addTasks([credential('cancel@example.invalid')]); assert.equal(f.store.cancelQueued(task.id).status, 'cancelled'); assert.equal(f.store.listAttempts(task.id).length, 0); f.close(); f.reopen(); assert.equal(f.store.getTask(task.id).lastError.code, 'CANCELLED'); assert.equal(f.store.retryTasks([task.id])[0].status, 'queued'); } finally { f.destroy(); }
});
