'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAccountLines, proxyForEmail, buildRuntimeConfig, buildTaskPayload, safePercent, formatDuration, attemptEvents, screenshotEligible, evidenceReason, normalizeError } = require('../web/app.js');

test('batch parsing accepts fake accounts without using secret-bearing error text', () => {
  const rows = parseAccountLines('fixture+one@example.invalid----FAKE_PASSWORD_A----FAKE_TOTP_A\n\nfixture.two@example.invalid----FAKE_PASSWORD_B----FAKE_TOTP_B');
  assert.equal(rows.length, 2); assert.equal(rows[0].email, 'fixture+one@example.invalid');
  assert.throws(() => parseAccountLines('fixture@example.invalid----FAKE_PRIVATE_PASSWORD'), error => error.messageZh.includes('第 1 行') && !JSON.stringify(error).includes('FAKE_PRIVATE_PASSWORD'));
  assert.throws(() => parseAccountLines('fixture@example.invalid----FAKE_PASSWORD----FAKE_TOTP\nFIXTURE@example.invalid----OTHER----OTHER'), error => error.messageZh.includes('重复'));
  assert.throws(() => parseAccountLines(Array.from({ length: 101 }, (_, i) => 'fixture' + i + '@example.invalid----FAKE----FAKE').join('\n')), error => error.messageZh.includes('100'));
});
test('proxy template substitutes only userinfo with URL-safe encoding', () => {
  const url = new URL(proxyForEmail('http://fixture-user:{email}@127.0.0.1:2260', 'fixture+one@example.invalid'));
  assert.equal(decodeURIComponent(url.password), 'fixture+one@example.invalid');
  assert.equal(url.username, 'fixture-user'); assert(!url.href.includes('fixture+one@example.invalid@'));
  const complex = new URL(proxyForEmail('http://{email}:FAKE%40PASSWORD@127.0.0.1:2260', 'fixture@example.invalid'));
  assert.equal(decodeURIComponent(complex.username), 'fixture@example.invalid'); assert.equal(decodeURIComponent(complex.password), 'FAKE@PASSWORD');
  assert.throws(() => proxyForEmail('https://127.0.0.1:2260', 'fixture@example.invalid'));
  assert.throws(() => proxyForEmail('http://127.0.0.1:2260/path', 'fixture@example.invalid'));
  assert.throws(() => proxyForEmail('http://{email}:2260', 'fixture@example.invalid'));
});
test('new-task payload includes explicit runtime and preserves sandbox by default', () => {
  const payload = buildTaskPayload('fixture@example.invalid----FAKE_PASSWORD----FAKE_TOTP', 'http://fixture:{email}@127.0.0.1:2260');
  assert.deepEqual(payload.runtime, { image: 'sub2api-oauth-headless:dev-v1', timeoutMS: 240000, noSandbox: false, httpContinuation: true, transport: 'native' });
  assert.equal(payload.accounts.length, 1); assert.equal(new URL(payload.accounts[0].proxyURL).password, 'fixture%40example.invalid');
  const explicit = buildTaskPayload('fixture@example.invalid----FAKE_PASSWORD----FAKE_TOTP', 'http://127.0.0.1:2260', { image: 'registry.invalid/browser:fixture', timeoutSeconds: '300', noSandbox: true, httpContinuation: false });
  assert.deepEqual(explicit.runtime, { image: 'registry.invalid/browser:fixture', timeoutMS: 300000, noSandbox: true, httpContinuation: false, transport: 'native' });
  assert.equal(buildRuntimeConfig({ timeoutSeconds: 10, noSandbox: 'true' }).noSandbox, false);
  for (const seconds of [0, 9, 301, 10.5, '', 'wrong']) assert.throws(() => buildRuntimeConfig({ timeoutSeconds: seconds }), error => error.messageZh.includes('10 到 300'));
  for (const image of ['', 'bad image', '--privileged', 'fixture\narg']) assert.throws(() => buildRuntimeConfig({ image }), error => error.messageZh.includes('镜像'));
});
test('failed stages never manufacture 100% and durations are observations only', () => {
  assert.equal(safePercent(100, 'failed'), 99); assert.equal(safePercent(100, 'running'), 99); assert.equal(safePercent(100, 'succeeded'), 100);
  assert.equal(safePercent(-4, 'running'), 0); assert.equal(safePercent(undefined, 'queued'), 0);
  assert.equal(formatDuration(65000), '1 分 5 秒'); assert.equal(formatDuration(NaN), '—'); assert.equal(formatDuration(-1), '—');
});
test('events from another attempt cannot enter selected timeline', () => {
  const events = [{ id: 3, attemptId: 'new', stage: 'authorize' }, { id: 2, attemptId: 'old', stage: 'password_verify' }, { id: 1, attemptId: 'new', stage: 'preparing' }];
  assert.deepEqual(attemptEvents(events, 'new').map(e => e.id), [1, 3]); assert.deepEqual(attemptEvents(events, 'missing'), []);
});
test('only available, redacted, safe PNG filename evidence is eligible', () => {
  const valid = { available: true, redacted: true, filename: 'failure-redacted.png' };
  assert.equal(screenshotEligible(valid), true);
  for (const delta of [{ redacted: false }, { available: false }, { filename: '../failure.png' }, { filename: 'https://outside.invalid/f.png' }, { filename: 'failure.svg' }]) assert.equal(screenshotEligible({ ...valid, ...delta }), false);
});
test('missing screenshot evidence gives a concrete Chinese explanation', () => {
  assert(evidenceReason({ reasonCode: 'BROWSER_UNAVAILABLE' }).includes('浏览器'));
  assert(evidenceReason({ reasonCode: 'CONTEXT_UNVERIFIED' }).includes('遮盖'));
  assert(evidenceReason({ reasonCode: 'CAPTURE_FAILED' }).includes('采集'));
  assert.equal(evidenceReason({ reasonZh: '本次容器已退出，未保留截图。' }), '本次容器已退出，未保留截图。');
});
test('Chinese service reasons preserved, raw error messages not surfaced', () => {
  const zh = normalizeError({ error: { code: 'INVALID_CREDENTIALS', messageZh: '登录密码不正确。', adviceZh: '修改密码后重试。', retryable: false } }, 400);
  assert.equal(zh.messageZh, '登录密码不正确。'); assert.equal(zh.retryable, false);
  const network = normalizeError(Error('FAKE_PRIVATE_NETWORK_TEXT')); assert(!JSON.stringify(network).includes('FAKE_PRIVATE_NETWORK_TEXT')); assert(network.messageZh.includes('无法连接'));
  assert(normalizeError(null, 401).messageZh.includes('令牌')); assert(normalizeError(null, 410).messageZh.includes('截图'));
});
