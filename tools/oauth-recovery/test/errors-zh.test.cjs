'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { explainError } = require('../lib/errors-zh.cjs');
test('password, OTP, proxy407, general401 and 429 remain distinct in Chinese', () => {
  const password = explainError('INVALID_CREDENTIALS'), otp = explainError('INVALID_TOTP'), proxy = explainError('PROXY_AUTH_FAILED'), generic = explainError('HTTP_UNAUTHORIZED'), rate = explainError('RATE_LIMITED');
  assert(/密码/.test(password.messageZh)); assert.equal(password.retryable, false); assert(/动态验证码/.test(otp.messageZh)); assert.equal(otp.retryable, false);
  assert(/407/.test(proxy.messageZh)); assert(!generic.messageZh.includes('密码可能不正确')); assert(/429/.test(rate.messageZh)); assert.equal(rate.retryable, true);
});
test('unknown code and supplied upstream context are never echoed', () => {
  for (const code of ['SYNTHETIC_PASSWORD', '__proto__', { toString() { return 'INVALID_CREDENTIALS'; } }, null]) {
    const e = explainError(code, { message: 'SYNTHETIC_TOKEN', password: 'SYNTHETIC_PASSWORD', httpStatus: 401 });
    assert.equal(e.code, 'UNKNOWN_ERROR'); assert(!JSON.stringify(e).includes('SYNTHETIC')); assert(/未知/.test(e.messageZh));
  }
});
test('all literal existing worker throw codes have fixed Chinese explanations', () => {
  const files = ['../container-run.cjs', 'native-cdp.cjs', 'native-http-continuation.cjs', 'native-oauth.cjs', 'cookie-projection.cjs', 'checkbox.cjs', 'authenticated-connect-relay.cjs', 'cleanup.cjs'];
  const excluded = new Set(['SYNTHETIC_PROFILE_REMOVE_FAILURE']);
  for (const rel of files) {
    const source = fs.readFileSync(path.resolve(__dirname, rel.startsWith('../') ? rel : '../lib/' + rel), 'utf8');
    for (const [, code] of source.matchAll(/(?:throw Error|reject\(Error)\('([A-Z][A-Z0-9_]+)'/g)) {
      if (excluded.has(code)) continue; const e = explainError(code); assert.notEqual(e.code, 'UNKNOWN_ERROR', code); assert(/[\u4e00-\u9fff]/.test(e.messageZh), code); assert(/[\u4e00-\u9fff]/.test(e.adviceZh), code);
    }
  }
});
test('batch and executor public codes are fixed and actionable', () => {
  for (const code of ['BATCH_STORE_LOCKED', 'BATCH_STORE_KEY_REJECTED', 'BATCH_INPUT_REJECTED', 'BATCH_LIMIT_EXCEEDED', 'BATCH_ACCOUNT_BUSY', 'BATCH_TASK_NOT_FOUND', 'BATCH_RETRY_NOT_ALLOWED', 'BATCH_ATTEMPT_LIMIT', 'BATCH_RESULT_PATH_REJECTED', 'BATCH_PROGRESS_REJECTED', 'DOCKER_UNAVAILABLE', 'DOCKER_IMAGE_UNAVAILABLE', 'DOCKER_START_FAILED', 'DOCKER_PROCESS_FAILED', 'WORKER_TIMEOUT', 'WORKER_CANCELLED', 'WORKER_PROTOCOL_INVALID', 'WORKER_REPORT_MISSING', 'WORKER_RESULT_INVALID', 'CONTAINER_CLEANUP_FAILED', 'RECOVERED_INTERRUPTED', 'TASK_CANCELLED', 'RESULT_NOT_AVAILABLE', 'SCREENSHOT_NOT_AVAILABLE', 'API_UNAUTHORIZED', 'API_BAD_REQUEST', 'API_INTERNAL_ERROR']) assert.equal(explainError(code).code, code);
});
