'use strict';
// Cleanup errors must not prevent subsequent owned-resource cleanup, and their
// arbitrary exception text must never become a secret-bearing report field.
async function runCleanupSteps(steps) {
  const results = [];
  for (const step of steps) {
    if (!step || typeof step.name !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(step.name) || typeof step.run !== 'function') throw Error('CLEANUP_STEP_CONFIGURATION_REJECTED');
    try { await step.run(); results.push({ name: step.name, completed: true }); }
    catch { results.push({ name: step.name, completed: false, category: 'OWNED_RESOURCE_CLEANUP_FAILED' }); }
  }
  return { steps: results, passed: results.every(step => step.completed) };
}
module.exports = { runCleanupSteps };
