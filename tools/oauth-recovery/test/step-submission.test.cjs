'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomBytes } = require('node:crypto');
const { REDACTED, buildStepSubmission, normalizeSubmission } = require('../lib/step-submission.cjs');
const { normalizeProgress } = require('../lib/progress.cjs');
const { BatchStore } = require('../lib/batch-store.cjs');
const { BatchScheduler } = require('../lib/batch-scheduler.cjs');
const credential = { email: 'audit+fixture@example.invalid', password: 'SYNTHETIC_AUDIT_PASSWORD', totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', proxyURL: 'http://audit%2Bfixture%40example.invalid:SYNTHETIC_PROXY_PASSWORD@proxy.example.invalid:2260/' };
const runtime = { operation: 'rotate-mfa', image: 'sub2api-oauth-headless:dev-v1', timeoutMS: 240000, noSandbox: false, httpContinuation: false, transport: 'native' };

test('audit records the effective proxy identity and full proxy credentials', () => {
  const data = buildStepSubmission('proxy_connect', { credential, runtime });
  assert.deepEqual(data.proxy, { protocol: 'http:', host: 'proxy.example.invalid', port: 2260, authenticated: true, username: credential.email, password: 'SYNTHETIC_PROXY_PASSWORD' });
  assert.equal(data.email, credential.email);
  assert(JSON.stringify(data).includes('SYNTHETIC_PROXY_PASSWORD'));
  assert(!JSON.stringify(data).includes('http://'));
});

test('account and binding steps expose operation, state and credential material', () => {
  const password = buildStepSubmission('password_verify', { credential, runtime, state: 'started' });
  assert.equal(password.password, credential.password);
  const confirm = buildStepSubmission('mfa_confirm', { credential, runtime, state: 'started' });
  assert.equal(confirm.totpSecret, credential.totpSecret);
  assert.equal(confirm.newBinding.status, 'confirmation-submitted');
  const done = buildStepSubmission('completed', { credential, runtime, state: 'succeeded', rotationVerified: true });
  assert.equal(done.newBinding.status, 'verified');
  assert.equal(done.newBinding.encryptedCredentialUpdated, true);
  assert.equal(done.newBinding.secret, '');
  const json = JSON.stringify([password, confirm, done]);
  for (const secret of [credential.password, credential.totpSecret, 'SYNTHETIC_PROXY_PASSWORD']) assert(json.includes(secret) || secret === 'SYNTHETIC_PROXY_PASSWORD');
});

test('submission normalizer drops arbitrary fields, raw requests and invalid identities', () => {
  const clean = normalizeSubmission({ email: 'not-an-email', rawBody: 'SECRET', password: 'SECRET', totpSecret: 'SECRET', verificationCode: '123456', proxyURL: credential.proxyURL, proxy: { protocol: 'https:', host: 'SECRET', port: 443 }, runtime: { image: 'bad image', noSandbox: true, unexpected: 'SECRET' }, newBinding: { status: 'verified', secret: 'SECRET', extra: 'SECRET' } });
  assert.deepEqual(clean, { password: 'SECRET', totpSecret: 'SECRET', verificationCode: '123456', runtime: { noSandbox: true }, newBinding: { method: 'TOTP', status: 'verified', secret: 'SECRET', encryptedCredentialUpdated: false } });
  assert.equal(normalizeSubmission({ email: 'x@example.invalid\nPRIVATE' }), null);
  assert.equal(normalizeSubmission(null), null);
});

test('progress schema round-trips safe submission metadata without weakening numeric details', () => {
  const result = normalizeProgress({ seq: 1, at: '2026-12-20T00:00:00Z', stage: 'password_verify', state: 'started', submitted: buildStepSubmission('password_verify', { credential, runtime }), details: { httpStatus: 200, password: credential.password } });
  assert.equal(result.submitted.email, credential.email);
  assert.deepEqual(result.details, { httpStatus: 200 });
  assert.equal(result.details.password, undefined);
});

test('scheduler audits host-owned inputs and persists them across reopen with full local records', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'step-audit-')), key = randomBytes(32);
  let store = new BatchStore({ directory, key }), scheduler;
  try {
    scheduler = new BatchScheduler({ store, executor: async ({ onProgress }) => {
      let seq = 0;
      for (const stage of ['proxy_connect', 'email_submit', 'password_verify', 'mfa_verify', 'mfa_confirm']) onProgress({ seq: ++seq, at: new Date().toISOString(), stage, state: 'started', submitted: { email: 'forged@example.invalid', password: credential.password }, details: {} });
      return { success: false, errorCode: 'INVALID_CREDENTIALS' };
    } });
    const [task] = scheduler.enqueue([{ ...credential }], runtime); scheduler.start();
    const deadline = Date.now() + 5000;
    while (store.getTask(task.id).status !== 'failed' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(store.getTask(task.id).status, 'failed');
    const events = store.listEvents(task.id);
    assert.equal(events.find(event => event.stage === 'proxy_connect').submitted.proxy.username, credential.email);
    assert.equal(events.find(event => event.stage === 'password_verify').submitted.password, credential.password);
    assert.equal(events.find(event => event.stage === 'mfa_confirm').submitted.newBinding.status, 'confirmation-submitted');
    const text = JSON.stringify(events);
    for (const secret of [credential.password, credential.totpSecret, 'SYNTHETIC_PROXY_PASSWORD']) assert(text.includes(secret));
    await scheduler.stop(); store.close(); store = new BatchStore({ directory, key });
    assert.deepEqual(store.listEvents(task.id), events);
    const bytes = fs.readFileSync(path.join(directory, 'batch.sqlite')).toString('latin1');
    for (const secret of [credential.password, credential.totpSecret, 'SYNTHETIC_PROXY_PASSWORD']) assert(bytes.includes(secret));
  } finally {
    if (scheduler) await scheduler.stop(); store.close(); key.fill(0);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
