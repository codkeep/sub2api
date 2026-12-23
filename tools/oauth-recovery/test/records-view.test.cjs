'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const {
  processingRecordPage, taskLogEvents, conciseStepEvents, safeSubmitted
} = require('../web/app.js');
const { BatchStore } = require('../lib/batch-store.cjs');
const { createBatchHTTPServer } = require('../lib/batch-http-server.cjs');
const { explainError } = require('../lib/errors-zh.cjs');

// Contract tests only: no real account data, local-debug directory, browser,
// external API, scheduler execution or environment-provided access token.
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
const ids = values => values.map(value => value.id);
const counts = (all = 0, queued = 0, running = 0, succeeded = 0, failed = 0) =>
  ({ all, queued, running, succeeded, failed });
function record(id, status, createdAt, overrides = {}) {
  return { id, accountId: 'account-one', email: 'shared@example.invalid', status, createdAt, ...overrides };
}
function recordFixture() {
  const statuses = ['queued', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled'];
  const scope = statuses.map((status, index) => record(
    'scope-' + index, status, new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    { email: index % 2 ? 'SHARED@EXAMPLE.INVALID' : 'shared@example.invalid' }
  ));
  return {
    scope,
    tasks: freeze([
      scope[3],
      record('outside-account', 'running', '2026-02-01T00:00:00.000Z', { accountId: 'account-two' }),
      scope[0], scope[5],
      record('outside-query', 'succeeded', '2026-03-01T00:00:00.000Z', { email: 'unrelated@example.invalid' }),
      scope[2], scope[1], scope[4], { ...scope[3] }
    ])
  };
}

test('processing record helpers are explicitly exported', () => {
  for (const [name, helper] of Object.entries({ processingRecordPage, taskLogEvents, conciseStepEvents, safeSubmitted })) {
    assert.equal(typeof helper, 'function', name + ' must be an exported helper');
  }
});

test('processing records are one row per task id, never one row per email or stage', () => {
  const { tasks, scope } = recordFixture();
  const before = JSON.stringify(tasks);
  const page = processingRecordPage(tasks);
  assert.equal(page.total, 8);
  assert.equal(page.tasks.length, 8);
  assert.equal(new Set(ids(page.tasks)).size, 8);
  for (const task of scope) assert.equal(page.tasks.filter(row => row.id === task.id).length, 1);
  assert.equal(page.tasks.filter(task => task.email.toLowerCase() === 'shared@example.invalid').length, 7);
  assert.deepEqual(page.counts, counts(8, 1, 2, 2, 3));
  assert.equal(JSON.stringify(tasks), before);
});

test('processing records sort newest createdAt first and resolve equal timestamps by id consistently', () => {
  const input = freeze([
    record('old', 'queued', '2025-12-31T23:59:59.000Z'),
    record('tie-b', 'failed', '2026-01-02T00:00:00.000Z'),
    record('new', 'running', '2026-01-03T00:00:00.000Z'),
    record('tie-a', 'succeeded', '2026-01-02T00:00:00.000Z')
  ]);
  const actual = processingRecordPage(input).tasks;
  assert.equal(actual[0].id, 'new');
  assert.equal(actual.at(-1).id, 'old');
  assert.deepEqual(ids(actual.slice(1, 3)).sort(), ['tie-a', 'tie-b']);
  assert.deepEqual(ids(processingRecordPage([...input].reverse()).tasks), ids(actual),
    'equal timestamps must use task ids rather than input order');
  assert.deepEqual(ids(processingRecordPage([input[2], input[3], input[0], input[1]]).tasks), ids(actual));
});

test('account and case-insensitive email query scope counts before status filtering and pagination', () => {
  const { tasks } = recordFixture();
  const options = { accountId: 'account-one', query: 'SHARED@eXaMpLe', filter: 'failed', pageSize: 2 };
  const first = processingRecordPage(tasks, options);
  assert.deepEqual(ids(first.tasks), ['scope-5', 'scope-4']);
  assert.equal(first.total, 3);
  assert.equal(first.page, 0);
  assert.equal(first.pageCount, 2);
  assert.deepEqual(first.counts, counts(6, 1, 1, 1, 3));
  const last = processingRecordPage(tasks, { ...options, page: 99 });
  assert.deepEqual(ids(last.tasks), ['scope-3']);
  assert.equal(last.total, 3);
  assert.equal(last.page, 1);
  assert.equal(last.pageCount, 2);
  assert.deepEqual(last.counts, first.counts);
  for (const [filter, expected] of [['queued', 'scope-0'], ['running', 'scope-1'], ['succeeded', 'scope-2']]) {
    const result = processingRecordPage(tasks, { ...options, filter });
    assert.deepEqual(ids(result.tasks), [expected]);
    assert.equal(result.total, 1);
    assert.deepEqual(result.counts, first.counts);
  }
});

test('email query does not accidentally match task id, account id or status', () => {
  const tasks = freeze([
    record('shared-task-id', 'queued', '2026-01-01T00:00:00.000Z', { accountId: 'shared-account-id', email: 'other@example.invalid' }),
    record('email-match', 'failed', '2026-01-02T00:00:00.000Z')
  ]);
  const match = processingRecordPage(tasks, { query: 'SHARED' });
  assert.deepEqual(ids(match.tasks), ['email-match']);
  assert.deepEqual(match.counts, counts(1, 0, 0, 0, 1));
  assert.equal(processingRecordPage(tasks, { query: 'queued' }).total, 0);
  assert.equal(processingRecordPage(tasks, { accountId: 'SHARED-ACCOUNT-ID' }).total, 0);
});

test('record pagination defaults to 50, clamps pages and keeps at least one empty page', () => {
  const tasks = freeze(Array.from({ length: 123 }, (_, index) => record(
    'task-' + String(index).padStart(3, '0'), 'queued', new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString()
  )).reverse());
  const first = processingRecordPage(tasks);
  assert.equal(first.tasks.length, 50);
  assert.equal(first.total, 123);
  assert.equal(first.page, 0);
  assert.equal(first.pageCount, 3);
  assert.deepEqual(first.counts, counts(123, 123));
  assert.deepEqual(ids(first.tasks), Array.from({ length: 50 }, (_, index) => 'task-' + String(122 - index).padStart(3, '0')));
  const middle = processingRecordPage(tasks, { page: 1 });
  assert.deepEqual(ids(middle.tasks), Array.from({ length: 50 }, (_, index) => 'task-' + String(72 - index).padStart(3, '0')));
  const last = processingRecordPage(tasks, { page: 999 });
  assert.equal(last.page, 2);
  assert.equal(last.pageCount, 3);
  assert.deepEqual(ids(last.tasks), Array.from({ length: 23 }, (_, index) => 'task-' + String(22 - index).padStart(3, '0')));
  assert.deepEqual(processingRecordPage(tasks, { page: -20 }), first);
  for (const empty of [
    processingRecordPage([], { page: 999 }),
    processingRecordPage(tasks, { accountId: 'missing', page: 999 }),
    processingRecordPage(tasks, { query: 'missing@example.invalid', page: 999 })
  ]) {
    assert.deepEqual(empty, { tasks: [], total: 0, page: 0, pageCount: 1, counts: counts() });
  }
  assert.deepEqual(processingRecordPage(tasks, { filter: 'failed', page: 999 }), {
    tasks: [], total: 0, page: 0, pageCount: 1, counts: counts(123, 123)
  });
});

function logFixture() {
  return freeze([
    { id: 41, taskId: 'task-one', attemptId: 'attempt-new', stage: 'authorize', state: 'succeeded', seq: 1 },
    { id: 9, taskId: 'task-one', attemptId: null, stage: 'preparing', state: 'waiting', seq: 20 },
    { id: 55, taskId: 'task-other', attemptId: 'attempt-new', stage: 'authorize', state: 'failed', seq: 0 },
    { id: 17, taskId: 'task-one', attemptId: 'attempt-old', stage: 'authorize', state: 'succeeded', seq: 2 },
    { id: 13, taskId: 'task-one', attemptId: 'attempt-old', stage: 'authorize', state: 'started', seq: 9 },
    { id: 20, taskId: 'task-one', attemptId: 'attempt-old', stage: 'authorize', state: 'failed', seq: 1 },
    { id: 33, taskId: 'task-one', attemptId: null, stage: 'preparing', state: 'waiting', seq: 1 },
    { id: 40, taskId: 'task-one', attemptId: 'attempt-new', stage: 'mfa_verify', state: 'started', seq: 8 },
    { id: 34, taskId: 'task-one', attemptId: 'attempt-new', stage: 'authorize', state: 'started', seq: 10 }
  ]);
}

test('taskLogEvents includes preparation and every attempt, ordered by global event id without stage collapse', () => {
  const input = logFixture();
  const expected = [9, 13, 17, 20, 33, 34, 40, 41].map(id => input.find(event => event.id === id));
  assert.deepEqual(taskLogEvents(input, { taskId: 'task-one' }), expected);
  assert.deepEqual(taskLogEvents(input, { taskId: 'task-one', attemptId: null }), expected);
  assert.deepEqual(taskLogEvents(input, { taskId: 'missing' }), []);
  assert.deepEqual(taskLogEvents([], { taskId: 'task-one' }), []);
});

test('taskLogEvents strictly isolates the selected attempt and task while preserving repeated stages', () => {
  const input = logFixture();
  assert.deepEqual(ids(taskLogEvents(input, { taskId: 'task-one', attemptId: 'attempt-old' })), [13, 17, 20]);
  assert.deepEqual(ids(taskLogEvents(input, { taskId: 'task-one', attemptId: 'attempt-new' })), [34, 40, 41]);
  assert.deepEqual(ids(taskLogEvents(input, { taskId: 'task-other', attemptId: 'attempt-new' })), [55]);
  assert.deepEqual(taskLogEvents(input, { taskId: 'task-one', attemptId: 'attempt-missing' }), []);
});

test('conciseStepEvents only displays explicit succeeded or failed results', () => {
  const input = freeze(['started', 'waiting', 'skipped', 'not-started', 'queued', 'running'].map((state, index) => ({
    id: index + 1, taskId: 'task-one', attemptId: 'attempt-one', stage: 'stage-' + state, state
  })));
  assert.deepEqual(conciseStepEvents(input), []);
  assert.deepEqual(conciseStepEvents([]), []);
  const final = { id: 20, taskId: 'task-one', attemptId: 'attempt-one', stage: 'password_verify', state: 'failed', errorCode: 'INVALID_CREDENTIALS', reasonZh: '合成凭据验证失败' };
  const rows = conciseStepEvents(freeze([...input, final]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, 'failed');
  assert.equal(rows[0].errorCode, 'INVALID_CREDENTIALS');
  assert.equal(rows[0].reasonZh, final.reasonZh);
});

test('conciseStepEvents groups by taskId plus attemptId plus stage, retaining separate retries and null preparation', () => {
  const input = freeze([
    { id: 1, taskId: 'task-one', attemptId: null, stage: 'preparing', state: 'failed' },
    { id: 2, taskId: 'task-one', attemptId: 'attempt-one', stage: 'authorize', state: 'failed' },
    { id: 3, taskId: 'task-one', attemptId: 'attempt-two', stage: 'authorize', state: 'succeeded' },
    { id: 4, taskId: 'task-other', attemptId: 'attempt-one', stage: 'authorize', state: 'succeeded' },
    { id: 5, taskId: 'task-one', attemptId: 'attempt-one', stage: 'mfa_verify', state: 'succeeded' },
    { id: 6, taskId: 'task-one', attemptId: 'attempt-one', stage: 'authorize', state: 'failed' },
    { id: 7, taskId: 'task-one', attemptId: null, stage: 'preparing', state: 'waiting' }
  ]);
  const tuples = rows => rows.map(event => [event.taskId, event.attemptId, event.stage, event.id, event.state])
    .sort((a, b) => a[3] - b[3]);
  assert.deepEqual(tuples(conciseStepEvents(input)), [
    ['task-one', null, 'preparing', 1, 'failed'],
    ['task-one', 'attempt-two', 'authorize', 3, 'succeeded'],
    ['task-other', 'attempt-one', 'authorize', 4, 'succeeded'],
    ['task-one', 'attempt-one', 'mfa_verify', 5, 'succeeded'],
    ['task-one', 'attempt-one', 'authorize', 6, 'failed']
  ]);
});

test('conciseStepEvents chooses the last terminal global id, allowing success to replace temporary failure and vice versa', () => {
  const group = { taskId: 'task-one', attemptId: 'attempt-one', stage: 'authorize' };
  const input = freeze([
    { ...group, id: 30, state: 'succeeded', errorCode: null, reasonZh: '', seq: 1 },
    { ...group, id: 50, state: 'waiting', seq: 99 },
    { ...group, id: 10, state: 'failed', errorCode: 'SYNTHETIC_TEMPORARY_FAILURE', reasonZh: '临时失败', seq: 10 },
    { ...group, id: 20, state: 'started', seq: 20 }
  ]);
  const succeeded = conciseStepEvents(input);
  assert.equal(succeeded.length, 1);
  assert.equal(succeeded[0].id, 30);
  assert.equal(succeeded[0].state, 'succeeded');
  assert.equal(succeeded[0].errorCode, null);
  assert.equal(succeeded[0].reasonZh, '');
  const failed = conciseStepEvents(freeze([
    { ...group, id: 40, state: 'failed', errorCode: 'FINAL_SYNTHETIC_FAILURE', reasonZh: '最终失败' },
    ...input
  ]));
  assert.equal(failed.length, 1);
  assert.equal(failed[0].id, 40);
  assert.equal(failed[0].state, 'failed');
  assert.equal(failed[0].errorCode, 'FINAL_SYNTHETIC_FAILURE');
  assert.equal(failed[0].reasonZh, '最终失败');
});

test('conciseStepEvents merges stage submissions and diagnostics with final terminal fields winning', () => {
  const group = { taskId: 'task-one', attemptId: 'attempt-one', stage: 'mfa_verify' };
  const input = freeze([
    {
      ...group, id: 12, state: 'succeeded',
      submitted: { password: 'SYNTHETIC_FINAL_PASSWORD', terminalOnly: true },
      submittedData: { otp: 'SYNTHETIC_FINAL_OTP', overlap: 'terminal' },
      diagnostics: { httpStatus: 200, outcome: 'final-success' }
    },
    {
      ...group, id: 3, state: 'waiting',
      submitted: { email: 'synthetic@example.invalid', password: 'SYNTHETIC_EARLY_PASSWORD' },
      submittedData: { requestOnly: true, otp: 'SYNTHETIC_EARLY_OTP', overlap: 'waiting' },
      diagnostics: { transport: 'synthetic-loopback', httpStatus: 0 }
    },
    {
      ...group, id: 7, state: 'failed',
      submittedData: { temporaryOnly: 'retained', overlap: 'temporary-failure' },
      diagnostics: { traceId: 'synthetic-trace', httpStatus: 503 }
    },
    {
      taskId: 'task-other', attemptId: 'attempt-one', stage: 'mfa_verify', id: 13, state: 'started',
      submittedData: { foreignData: 'MUST_NOT_MERGE' }, diagnostics: { foreignDiagnostic: true }
    }
  ]);
  const rows = conciseStepEvents(input);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 12);
  assert.equal(rows[0].state, 'succeeded');
  assert.deepEqual(rows[0].submitted, {
    email: 'synthetic@example.invalid', password: 'SYNTHETIC_FINAL_PASSWORD', terminalOnly: true
  });
  assert.deepEqual(rows[0].submittedData, {
    requestOnly: true, otp: 'SYNTHETIC_FINAL_OTP', overlap: 'terminal', temporaryOnly: 'retained'
  });
  assert.deepEqual(rows[0].diagnostics, {
    transport: 'synthetic-loopback', httpStatus: 200, traceId: 'synthetic-trace', outcome: 'final-success'
  });
});

test('conciseStepEvents is a display projection and leaves all original logs intact', () => {
  const input = logFixture(), before = JSON.stringify(input);
  const raw = taskLogEvents(input, { taskId: 'task-one' });
  const summary = conciseStepEvents(input);
  assert.equal(summary.length, 3);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(taskLogEvents(input, { taskId: 'task-one' }), raw);
  assert.deepEqual(ids(raw), [9, 13, 17, 20, 33, 34, 40, 41]);
});

test('safeSubmitted preserves original synthetic values including credential-named nested fields', () => {
  const value = freeze({
    password: 'SYNTHETIC_PASSWORD', secret: 'SYNTHETIC_SECRET', token: 'SYNTHETIC_TOKEN',
    totp: 'SYNTHETIC_TOTP', otp: 'SYNTHETIC_OTP', cookie: 'SYNTHETIC_COOKIE',
    authorization: 'Bearer SYNTHETIC_AUTH', recoveryCode: 'SYNTHETIC_RECOVERY',
    rotationKey: 'SYNTHETIC_ROTATION', hasPassword: true,
    submittedData: { nested: [{ access_token: 'SYNTHETIC_ACCESS', clientSecret: 'SYNTHETIC_CLIENT_SECRET' }] },
    diagnostics: { request: { headers: { Authorization: 'SYNTHETIC_HEADER' } }, failureReason: '合成失败原因' }
  });
  assert.deepEqual(safeSubmitted(value), value);
  for (const scalar of [undefined, null, false, 0, '', 'SYNTHETIC_PLAIN_VALUE']) {
    assert.equal(safeSubmitted(scalar), scalar);
  }
});

test('safeSubmitted preserves complete values rather than truncating logs', () => {
  let deep = { password: 'SYNTHETIC_DEEP_VALUE' };
  for (let index = 0; index < 12; index++) deep = { nested: deep };
  const value = freeze({
    longText: 'synthetic-'.repeat(1000),
    items: Array.from({ length: 105 }, (_, index) => ({ token: 'SYNTHETIC_' + index })),
    fields: Object.fromEntries(Array.from({ length: 105 }, (_, index) => ['field' + index, index])),
    deep
  });
  assert.deepEqual(safeSubmitted(value), value);
});

const credential = email => ({
  email, password: 'SYNTHETIC_RECORDS_PASSWORD',
  totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  proxyURL: 'http://synthetic-user:SYNTHETIC_PROXY_PASSWORD@proxy.example.invalid:9'
});
const progress = (index, stage = 'authorize') => ({
  schema: 'oauth-progress-v1', seq: index + 1, at: '2026-01-01T00:00:00.000Z',
  stage, state: index % 2 ? 'succeeded' : 'started', details: { httpStatus: 200 }
});
async function fixture(run) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-records-view-')));
  const key = randomBytes(32);
  let store;
  try {
    store = new BatchStore({ directory, key });
    await run({
      get store() { return store; },
      reopen() { store.close(); store = new BatchStore({ directory, key }); }
    });
  } finally {
    try { if (store) store.close(); } finally {
      key.fill(0);
      assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir()));
      assert(path.basename(directory).startsWith('oauth-records-view-'));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
}
async function withAPI(store, run) {
  const token = 'SYNTHETIC_RECORDS_API_TOKEN_12345678901234567890';
  const scheduler = { getState: () => ({ running: false, concurrency: 1, activeCount: 0 }) };
  const api = createBatchHTTPServer({ store, scheduler, token });
  try {
    const endpoint = await api.listen({ host: '127.0.0.1', port: 0 });
    assert.equal(new URL(endpoint).hostname, '127.0.0.1');
    const request = route => new Promise((resolve, reject) => {
      assert(route.startsWith('/api/tasks/'));
      const req = http.get(endpoint + route, { headers: { authorization: 'Bearer ' + token } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          try {
            assert.match(res.headers['content-type'] || '', /^application\/json/);
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          } catch (error) { reject(error); }
        });
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('synthetic loopback request timed out')));
    });
    await run(request);
  } finally { await api.close(); }
}
function syntheticHistory(store) {
  const [task] = store.addTasks([credential('history@example.invalid')]);
  const first = store.claimNext();
  assert.equal(first.task.id, task.id);
  const [other] = store.addTasks([credential('other@example.invalid')]);
  const foreign = store.claimNext();
  assert.equal(foreign.task.id, other.id);
  for (let index = 0; index < 1005; index++) {
    store.appendEvent(task.id, first.attempt.id, progress(index));
    if (index % 25 === 0) store.appendEvent(other.id, foreign.attempt.id, progress(index, 'password_verify'));
  }
  store.finishAttempt(task.id, first.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
  store.retryTasks([task.id]);
  const second = store.claimNext();
  assert.equal(second.task.id, task.id);
  for (let index = 0; index < 1007; index++) {
    store.appendEvent(task.id, second.attempt.id, progress(index, 'mfa_verify'));
    if (index % 25 === 0) store.appendEvent(other.id, foreign.attempt.id, progress(index, 'password_verify'));
  }
  store.finishAttempt(task.id, second.attempt.id, { status: 'failed', errorCode: 'INVALID_TOTP' });
  store.finishAttempt(other.id, foreign.attempt.id, { status: 'failed', errorCode: 'INVALID_CREDENTIALS' });
  return { taskId: task.id, attemptIds: [first.attempt.id, second.attempt.id], foreignAttemptId: foreign.attempt.id };
}
const persistedEvents = store => store.db.prepare('SELECT id,task_id,attempt_id,seq,event FROM events ORDER BY id').all();
const detailPath = (taskId, query = {}) => '/api/tasks/' + taskId + '?' + new URLSearchParams(query);
function assertPage(body, expected, { afterId = 0, limit = 1000 } = {}) {
  const events = expected.filter(event => event.id > afterId).slice(0, limit);
  assert.deepEqual(body.events, events);
  assert.equal(body.nextAfterId, events.at(-1)?.id ?? afterId);
  assert.equal(body.hasMore, events.length === limit);
}

test('task detail API supports complete immutable cursor reads over 1000 events', { timeout: 60000 }, async t => fixture(async f => {
  const history = syntheticHistory(f.store);
  const expected = f.store.listEvents(history.taskId, { limit: 10000 });
  const beforeRows = persistedEvents(f.store);
  const beforeTask = f.store.getTask(history.taskId);
  const beforeAttempts = f.store.listAttempts(history.taskId);
  assert(expected.length > 2000 && expected.length < 10000);
  assert(expected.some(event => event.attemptId === null));
  assert(expected.some((event, index) => index > 0 && event.id > expected[index - 1].id + 1),
    'interleaved other-task events must create gaps in the global cursor');

  await withAPI(f.store, async request => {
    await t.test('default detail preserves task and attempts and returns a 1000-event first page', async () => {
      const { status, body } = await request('/api/tasks/' + history.taskId);
      assert.equal(status, 200);
      assert.deepEqual(body.task, beforeTask);
      assert.deepEqual(body.attempts, beforeAttempts.map(attempt => ({
        ...attempt, error: attempt.errorCode ? explainError(attempt.errorCode) : null
      })));
      assertPage(body, expected);
      assert.equal(body.events.length, 1000);
      assert.equal(body.hasMore, true);
    });

    await t.test('successive afterId pages read every persisted event exactly once', async () => {
      const actual = [];
      let afterId = 0, finished = false;
      for (let page = 0; page < 10; page++) {
        const { status, body } = await request(detailPath(history.taskId, { afterId, limit: 1000 }));
        assert.equal(status, 200);
        assertPage(body, expected, { afterId, limit: 1000 });
        assert(body.events.every(event => event.taskId === history.taskId && event.id > afterId));
        actual.push(...body.events);
        if (!body.hasMore) { finished = true; break; }
        assert(body.nextAfterId > afterId);
        afterId = body.nextAfterId;
      }
      assert.equal(finished, true, 'cursor iteration must terminate');
      assert.deepEqual(actual, expected);
      assert.equal(new Set(ids(actual)).size, expected.length);
      assert.deepEqual(taskLogEvents(actual, { taskId: history.taskId }), expected);
    });

    await t.test('afterId and limit have independent defaults and accept limit 10000', async () => {
      for (const query of [{ limit: 1 }, { limit: 10000 }, { afterId: expected[0].id }]) {
        const { status, body } = await request(detailPath(history.taskId, query));
        assert.equal(status, 200);
        assertPage(body, expected, query);
      }
    });

    await t.test('hasMore is true on an exact limit boundary and empty pages retain their cursor', async () => {
      const limit = expected.length;
      const full = await request(detailPath(history.taskId, { limit }));
      assert.equal(full.status, 200);
      assertPage(full.body, expected, { limit });
      assert.equal(full.body.hasMore, true);
      for (const afterId of [expected.at(-1).id, Number.MAX_SAFE_INTEGER]) {
        const empty = await request(detailPath(history.taskId, { afterId, limit }));
        assert.equal(empty.status, 200);
        assertPage(empty.body, expected, { afterId, limit });
        assert.deepEqual(empty.body.events, []);
        assert.equal(empty.body.hasMore, false);
      }
    });

    await t.test('attempt-filtered pagination never includes preparation, another attempt or another task', async () => {
      for (const attemptId of history.attemptIds) {
        const scoped = expected.filter(event => event.attemptId === attemptId), actual = [];
        assert(scoped.length > 1000);
        let afterId = 0, finished = false;
        for (let page = 0; page < 20; page++) {
          const { status, body } = await request(detailPath(history.taskId, { attemptId, afterId, limit: 127 }));
          assert.equal(status, 200);
          assertPage(body, scoped, { afterId, limit: 127 });
          assert(body.events.every(event => event.taskId === history.taskId && event.attemptId === attemptId));
          actual.push(...body.events);
          if (!body.hasMore) { finished = true; break; }
          assert(body.nextAfterId > afterId);
          afterId = body.nextAfterId;
        }
        assert.equal(finished, true);
        assert.deepEqual(actual, scoped);
      }
    });

    await t.test('foreign or missing attempts preserve the task ownership 404 check', async () => {
      for (const attemptId of [history.foreignAttemptId, 'missing-attempt']) {
        const response = await request(detailPath(history.taskId, { attemptId, afterId: 0, limit: 10 }));
        assert.equal(response.status, 404);
        assert.equal(response.body.error.code, 'BATCH_TASK_NOT_FOUND');
        assert.equal(response.body.events, undefined);
      }
      const missingTask = await request(detailPath('missing-task', { attemptId: history.attemptIds[0] }));
      assert.equal(missingTask.status, 404);
    });

    await t.test('invalid cursor or limit is rejected with HTTP 400 using store restrictions', async () => {
      const invalid = {
        afterId: ['', '-1', '1.5', 'NaN', 'Infinity', 'wrong', '1junk', '9007199254740992'],
        limit: ['', '0', '-1', '1.5', '10001', 'NaN', 'Infinity', 'wrong', '9007199254740992']
      };
      for (const [field, values] of Object.entries(invalid)) {
        for (const value of values) {
          const response = await request(detailPath(history.taskId, { [field]: value }));
          assert.equal(response.status, 400, field + '=' + JSON.stringify(value));
          assert.equal(response.body.error.code, 'BATCH_INPUT_REJECTED', field + '=' + JSON.stringify(value));
        }
      }
      for (const query of [{ afterId: -1 }, { limit: 10001 }]) {
        const response = await request(detailPath(history.taskId, { ...query, attemptId: history.attemptIds[0] }));
        assert.equal(response.status, 400);
        assert.equal(response.body.error.code, 'BATCH_INPUT_REJECTED');
      }
    });
  });

  await t.test('reading pages does not alter persisted event JSON, task or attempt state, including after reopen', () => {
    assert.deepEqual(persistedEvents(f.store), beforeRows);
    assert.deepEqual(f.store.getTask(history.taskId), beforeTask);
    assert.deepEqual(f.store.listAttempts(history.taskId), beforeAttempts);
    f.reopen();
    assert.deepEqual(persistedEvents(f.store), beforeRows);
    assert.deepEqual(f.store.listEvents(history.taskId, { limit: 10000 }), expected);
    assert.deepEqual(f.store.getTask(history.taskId), beforeTask);
    assert.deepEqual(f.store.listAttempts(history.taskId), beforeAttempts);
  });
}));