'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path'), { EventEmitter } = require('node:events');
function fakeHTTPContinuation(responses, onProgress) {
  const data = new Map(); let requestIndex = 0;
  const fakeFS = { writeFileSync(file, bytes) { data.set(file, Buffer.from(bytes)); }, readFileSync(file, encoding) { if (!data.has(file)) throw Error('FAKE_FILE_MISSING'); const bytes = data.get(file); return encoding ? bytes.toString(encoding) : Buffer.from(bytes); }, existsSync: file => data.has(file), unlinkSync: file => data.delete(file) };
  const fakeSpawn = () => { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter(); child.kill = () => true; child.stdin.end = config => { const fields = Object.fromEntries(config.split('\n').map(line => line.match(/^([a-z-]+) = (.*)$/)).filter(Boolean).map(([, k, value]) => { try { return [k, JSON.parse(value)]; } catch { return [k, value]; } })); const response = responses[requestIndex++]; if (!response) throw Error('UNEXPECTED_FAKE_REQUEST'); data.set(fields.output, Buffer.from(response.body)); data.set(fields['dump-header'], Buffer.from('HTTP/1.1 ' + response.status + ' Fixture\r\nContent-Type: application/json\r\n\r\n')); queueMicrotask(() => { child.stdout.emit('data', Buffer.from(response.status + '\n' + (response.finalURL || 'https://auth.openai.com/log-in'))); child.emit('close', response.exit ?? 0); }); }; return child; };
  class FixedDate extends Date { static now() { return 1700000000000; } }
  const module = { exports: {} }, source = fs.readFileSync(path.resolve(__dirname, '../lib/native-http-continuation.cjs'), 'utf8');
  const realRequire = name => name.startsWith('./') ? require(path.resolve(__dirname, '../lib', name)) : require(name);
  vm.runInNewContext(source, { module, exports: module.exports, require: name => name === 'node:fs' ? fakeFS : name === 'node:path' ? path.posix : name === 'node:child_process' ? { spawn: fakeSpawn } : realRequire(name), process: { platform: 'linux', env: { OAUTH_CONTAINER_RUNTIME: '1' } }, Buffer, URL, Date: FixedDate, setTimeout, clearTimeout, queueMicrotask });
  const report = { submittedLoginSteps: [] }, cookie = { name: 'cf_clearance', value: 'SYNTHETIC_COOKIE', domain: '.auth.openai.com', path: '/', secure: true, httpOnly: true, sameSite: 'None', session: true, expires: -1, partitionKey: { topLevelSite: 'https://openai.com', hasCrossSiteAncestor: false } };
  const client = module.exports.createNativeHTTPContinuation({ work: '/tmp/fake-progress', proxyURL: 'http://fake-user:fake-password@127.0.0.1:9', userAgent: 'FakeBrowser/1', browserCookies: [cookie], report, fingerprint: () => 'fixed-fake-fingerprint', onProgress });
  return { client, report, requests: () => requestIndex };
}
test('HTTP progress is emitted from actual fake responses and preserves fixed failure stage', async () => {
  const output = [], r = createProgressReporter({ write: line => output.push(JSON.parse(line)) });
  const run = fakeHTTPContinuation([{ status: 200, body: '<script id="bootstrap-inert-script"></script>' }, { status: 200, body: JSON.stringify({ continue_url: 'https://auth.openai.com/log-in/password' }) }, { status: 401, body: '{"opaque":"SYNTHETIC_SERVER_BODY"}' }], (...args) => r.emit(...args));
  await assert.rejects(run.client.login({ authorizationURL: 'https://auth.openai.com/oauth/authorize?state=fake', expectedState: 'fake', email: 'fixture@example.invalid', password: 'SYNTHETIC_PASSWORD', totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' }), /INVALID_CREDENTIALS/);
  assert.equal(run.requests(), 3); const failure = output.at(-1); assert.equal(failure.stage, 'password_verify'); assert.equal(failure.state, 'failed'); assert.equal(failure.errorCode, 'INVALID_CREDENTIALS'); assert.equal(failure.details.httpStatus, 401); assert(output.some(e => e.stage === 'email_submit' && e.state === 'succeeded')); assert(!JSON.stringify(output).includes('SYNTHETIC_')); run.client.close();
});
test('an ordinary 401 or 429 in business GET is not labelled wrong password', async () => {
  for (const [status, code] of [[401, 'HTTP_UNAUTHORIZED'], [429, 'RATE_LIMITED'], [407, 'PROXY_AUTH_FAILED']]) { const r = createProgressReporter({ write: () => {} }), run = fakeHTTPContinuation([{ status, body: '{}' }], (...args) => r.emit(...args)); await assert.rejects(run.client.bootstrap('https://auth.openai.com/oauth/authorize?state=fake'), new RegExp(code)); assert.equal(r.events.at(-1).stage, 'login_page'); assert.equal(r.events.at(-1).errorCode, code); run.client.close(); }
});
test('worker early input failure emits schema progress and fixed Chinese summary without secrets', () => {
  const { spawnSync } = require('node:child_process');
  const p = spawnSync(process.execPath, [path.resolve(__dirname, '../container-run.cjs')], { input: JSON.stringify({ mode: 'invalid', password: 'SYNTHETIC_LOGIN_SECRET', totpSecret: 'SYNTHETIC_TOTP_SECRET', proxyURL: 'http://SYNTHETIC_PROXY_SECRET@127.0.0.1:9' }), encoding: 'utf8', timeout: 5000 });
  assert.equal(p.status, 1); assert.equal(p.stderr, '');
  const lines = p.stdout.trim().split('\n').map(JSON.parse), progress = lines.filter(e => e.schema === 'oauth-progress-v1');
  assert(progress.some(e => e.stage === 'preparing' && e.state === 'started')); assert(progress.some(e => e.stage === 'preparing' && e.state === 'failed'));
  assert.equal(lines.at(-1).error, 'MODE_REQUIRED'); assert(/[\u4e00-\u9fff]/.test(lines.at(-1).errorZh)); assert(!p.stdout.includes('SYNTHETIC_')); assert(!progress.some(e => e.percent === 100));
});
test('late browser observations cannot move active phase backwards', () => {
  const r = createProgressReporter({ write: () => {} });
  r.emit('password_verify', 'started'); r.emit('authorize', 'succeeded', { httpStatus: 200 });
  assert.equal(r.currentStage, 'password_verify'); assert.equal(r.events.at(-1).percent, 52);
});
const { STAGES, normalizeProgress, createProgressReporter } = require('../lib/progress.cjs');
test('fixed stage catalogue matches worker and scheduler contract', () => {
  assert.equal(STAGES.length, 21); assert.equal(STAGES[0].id, 'preparing'); assert.equal(STAGES.at(-1).id, 'completed');
  assert.equal(new Set(STAGES.map(s => s.id)).size, 21); assert(STAGES.every(s => /[\u4e00-\u9fff]/.test(s.labelZh)));
});
test('normalization discards arbitrary secret text and unexpected values', () => {
  const r = normalizeProgress({ schema: 'wrong', seq: 2, at: '2026-01-01T00:00:00Z', stage: 'password_verify', state: 'failed', percent: 100, labelZh: 'SYNTHETIC_PASSWORD', detailZh: 'SYNTHETIC_TOKEN', details: { httpStatus: 401, elapsedMs: 10, password: 'SYNTHETIC_PASSWORD', body: 'SYNTHETIC_BODY', proxy: 'SYNTHETIC_PROXY', exitCode: '0' }, errorCode: 'INVALID_CREDENTIALS', raw: 'SYNTHETIC_RAW' });
  assert.equal(r.schema, 'oauth-progress-v1'); assert.equal(r.percent, 52); assert.deepEqual(r.details, { httpStatus: 401, elapsedMs: 10 });
  assert.equal(r.errorCode, 'INVALID_CREDENTIALS'); assert(/密码/.test(r.detailZh)); assert(!JSON.stringify(r).includes('SYNTHETIC'));
});
test('invalid stages, states, sequence, dates and unearned completion are rejected', () => {
  const base = { seq: 1, at: '2026-01-01T00:00:00Z', stage: 'preparing', state: 'started' };
  for (const change of [{ stage: 'arbitrary' }, { state: 'arbitrary' }, { seq: -1 }, { seq: 0 }, { at: 'secret' }, { stage: 'completed', state: 'started' }]) assert.equal(normalizeProgress({ ...base, ...change }), null);
});
test('reporter emits real ordered NDJSON, throttles waits and only completed succeeds at 100', () => {
  let now = 1700000000000, text = '';
  const r = createProgressReporter({ clock: () => now, write: line => text += line });
  r.emit('preparing', 'started'); r.emit('preparing', 'started');
  r.emit('challenge_wait', 'waiting', { elapsedMs: 0 }); now += 1000; r.emit('challenge_wait', 'waiting', { elapsedMs: 1000 }); now += 5000; r.emit('challenge_wait', 'waiting', { elapsedMs: 6000 });
  r.emit('clearance_verify', 'succeeded'); r.emit('authorize', 'succeeded'); r.emit('cleanup', 'failed', {}, 'RUNTIME_CLEANUP_FAILED');
  assert.equal(r.events.length, 6); assert.equal(r.currentStage, 'cleanup');
  assert(r.events.every((e, i) => e.seq === i + 1 && e.percent < 100 && (!i || e.percent >= r.events[i - 1].percent)));
  assert.equal(text.trim().split('\n').length, r.events.length); assert.equal(r.emit('completed', 'started'), null);
  assert.equal(r.emit('completed', 'succeeded'), null);
  const success = createProgressReporter({ clock: () => now, write: () => {} });
  assert.equal(success.emit('completed', 'succeeded'), null);
  success.emit('export_verify', 'succeeded'); success.emit('cleanup', 'succeeded'); success.emit('completed', 'succeeded'); assert.equal(success.events.at(-1).percent, 100);
});
test('unknown error messages never become progress descriptions', () => {
  const r = normalizeProgress({ seq: 1, at: '2026-01-01T00:00:00Z', stage: 'token_exchange', state: 'failed', errorCode: 'RAW_SECRET_EXAMPLE_ABC' });
  assert.equal(r.errorCode, 'UNKNOWN_ERROR'); assert(!JSON.stringify(r).includes('RAW_SECRET_EXAMPLE_ABC'));
});
