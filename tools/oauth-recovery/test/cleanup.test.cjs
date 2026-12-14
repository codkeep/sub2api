'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { runCleanupSteps } = require('../lib/cleanup.cjs');
test('an owned browser-close failure does not skip callback, relay or work cleanup', async () => {
  const observed = [];
  const result = await runCleanupSteps([
    { name: 'browser', run: async () => { observed.push('browser'); throw Error('SYNTHETIC_PRIVATE_VALUE'); } },
    { name: 'callback', run: async () => observed.push('callback') },
    { name: 'work', run: () => observed.push('work') }
  ]);
  assert.deepEqual(observed, ['browser', 'callback', 'work']); assert.equal(result.passed, false);
  assert.equal(result.steps[0].category, 'OWNED_RESOURCE_CLEANUP_FAILED'); assert.equal(result.steps[2].completed, true);
  assert(!JSON.stringify(result).includes('SYNTHETIC_PRIVATE_VALUE'));
});
test('every successful cleanup step is recorded in order', async () => {
  const result = await runCleanupSteps([{ name: 'first', run: () => {} }, { name: 'last', run: async () => {} }]);
  assert.equal(result.passed, true); assert.deepEqual(result.steps.map(step => step.name), ['first', 'last']);
});
test('untrusted cleanup labels cannot become diagnostic content', async () => {
  await assert.rejects(runCleanupSteps([{ name: 'unsafe\nlabel', run: () => {} }]), /CONFIGURATION_REJECTED/);
});
