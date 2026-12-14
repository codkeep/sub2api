'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { validationErrorSummary } = require('../lib/validation-error-summary.cjs');
test('nested numeric server codes projected without message or token', () => {
  const body = Buffer.from(JSON.stringify({ success: false, errors: [{ code: 100001, message: 'SYNTHETIC_PRIVATE_MESSAGE' }], token: 'SYNTHETIC_OPAQUE_TOKEN' }));
  const result = validationErrorSummary(body);
  assert.deepEqual(result.errorCodes, [100001]); assert.equal(result.success, false); assert.equal(result.format, 'json');
  assert(!JSON.stringify(result).includes('SYNTHETIC_PRIVATE_MESSAGE')); assert(!JSON.stringify(result).includes('SYNTHETIC_OPAQUE_TOKEN'));
});
test('HTML or oversized data is only digest anchored', () => {
  for (const body of [Buffer.from('<html>SYNTHETIC_PRIVATE_MESSAGE</html>'), Buffer.alloc(16385, 65)]) { const r = validationErrorSummary(body); assert.equal(r.format, 'non-json-or-oversized'); assert.equal(r.responseSHA256.length, 64); assert.equal(r.errorCodes.length, 0); }
});
test('arbitrary messages and long codes cannot enter diagnostic fields', () => {
  const r = validationErrorSummary(Buffer.from(JSON.stringify({ error: 'secret message with spaces', code: 'A'.repeat(200), errors: [{ code: 'fixture_fixed_code', message: 'DO_NOT_COPY' }] })));
  assert.deepEqual(r.errorCodes, ['fixture_fixed_code']); assert(!JSON.stringify(r).includes('DO_NOT_COPY')); assert(!JSON.stringify(r).includes('secret message with spaces'));
});
