'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { BatchStore } = require('../lib/batch-store.cjs');
const { sealCheckpoint, openCheckpoint } = require('../lib/mfa-rotation.cjs');
const account = email => ({ email, password: 'FAKE_PASSWORD', totpSecret: 'JBSWY3DPEHPK3PXP', proxyURL: 'http://proxy.example.invalid:2260' });
function fixture() { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mfa-rotation-')); const key = randomBytes(32); let store = new BatchStore({ directory, key }); return { directory, key, get store() { return store; }, close() { store.close(); }, reopen() { store = new BatchStore({ directory, key }); return store; }, destroy() { store.close(); fs.rmSync(directory, { recursive: true, force: true }); } }; }
function artifact(f, taskId, attemptId) { const file = path.join(f.directory, 'attempts', taskId, attemptId, 'account.json'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '{}', { flag: 'wx', mode: 0o600 }); return file; }

test('MFA checkpoint is authenticated, attempt-bound and does not expose the seed in plaintext', () => {
  const key = randomBytes(32).toString('hex'), state = { email: 'fixture@example.invalid', attemptId: 'attempt-1', phase: 'secret_received', totpSecret: 'JBSWY3DPEHPK3PXP' };
  const sealed = sealCheckpoint(state, key).toString('utf8');
  assert.equal(sealed.includes(state.totpSecret), false);
  assert.deepEqual(openCheckpoint(Buffer.from(sealed), key, state), state);
  assert.throws(() => openCheckpoint(Buffer.from(sealed), randomBytes(32).toString('hex'), state), /MFA_RESULT_INVALID|Unsupported state/);
  assert.throws(() => openCheckpoint(Buffer.from(sealed), key, { ...state, attemptId: 'other' }), /MFA_RESULT_INVALID|Unsupported state/);
});

test('confirmed rotation updates the selected persistent account and exports the new key', () => {
  const f = fixture();
  try {
    const [old] = f.store.addTasks([account('fixture@example.invalid')]);
    const first = f.store.claimNext();
    f.store.finishAttempt(old.id, first.attempt.id, { status: 'succeeded', resultPath: artifact(f, old.id, first.attempt.id) });
    const selected = f.store.rotationAccounts({ taskIds: [old.id] });
    assert.equal(selected[0].totpSecret, account(old.email).totpSecret);
    const [rotation] = f.store.addTasks(selected, { operation: 'rotate-mfa' });
    const current = f.store.claimNext();
    const newSecret = 'KRSXG5DSNFXGOZLQ';
    f.store.finishAttempt(rotation.id, current.attempt.id, { status: 'succeeded', resultPath: artifact(f, rotation.id, current.attempt.id), newTotpSecret: newSecret });
    assert.equal(f.store.getTask(rotation.id).rotationVerified, true);
    assert.equal(f.store.rotationAccounts({ taskIds: [old.id] })[0].totpSecret, newSecret);
    assert.match(f.store.rotationExport([rotation.id]), new RegExp('fixture@example\\.invalid----FAKE_PASSWORD----' + newSecret));
  } finally { f.destroy(); }
});

test('a failed rotation requires fresh credentials before another remote attempt', () => {
  const f = fixture();
  try {
    const [task] = f.store.addTasks([account('recovery@example.invalid')], { operation: 'rotate-mfa' });
    const current = f.store.claimNext();
    f.store.finishAttempt(task.id, current.attempt.id, { status: 'failed', errorCode: 'MFA_RESULT_INVALID' });
    assert.throws(() => f.store.retryTasks([task.id]), error => error.code === 'MFA_RECOVERY_REQUIRED');
    const repaired = f.store.retryTasks([task.id], { credentials: { [task.id]: { password: 'FRESH_PASSWORD', totpSecret: account(task.email).totpSecret, proxyURL: account(task.email).proxyURL } } });
    assert.equal(repaired[0].status, 'queued');
  } finally { f.destroy(); }
});
