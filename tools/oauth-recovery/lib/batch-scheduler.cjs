'use strict';
const { EventEmitter } = require('node:events');
const { explainError } = require('./errors-zh.cjs');
const { normalizeProgress } = require('./progress.cjs');
const { buildStepSubmission } = require('./step-submission.cjs');
const fail = code => { const e = new Error(code); e.code = code; throw e; };
const classifiedCode = value => explainError(typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : 'UNKNOWN_ERROR').code;
class BatchScheduler extends EventEmitter {
  constructor({ store, executor, concurrency = 2, maxConcurrency = 8 } = {}) {
    super();
    if (!store || typeof store.claimNext !== 'function' || typeof executor !== 'function' || !Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 8) fail('BATCH_INPUT_REJECTED');
    this.store = store; this.executor = executor; this.maxConcurrency = maxConcurrency; this.concurrency = 2; this.setConcurrency(concurrency);
    this.active = new Map(); this.running = false; this.stopping = false; this.pumpQueued = false; this.pumping = false;
  }
  setConcurrency(value) { if (!Number.isInteger(value) || value < 1 || value > this.maxConcurrency) fail('BATCH_CONCURRENCY_REJECTED'); this.concurrency = value; if (this.running) this._wake(); return value; }
  start() {
    if (this.running) return this;
    if (this.stopping || this.active.size) fail('BATCH_SCHEDULER_STOPPING');
    const recovered = this.store.recoverInterrupted(); this.running = true;
    for (const task of recovered) this.emit('change', task.id);
    this._wake(); return this;
  }
  enqueue(entries, runtime = {}) { const tasks = this.store.addTasks(entries, runtime); for (const task of tasks) this.emit('change', task.id); this._wake(); return tasks; }
  retry(ids, options = {}) { const tasks = this.store.retryTasks(ids, options); for (const task of tasks) this.emit('change', task.id); this._wake(); return tasks; }
  _wake() {
    if (!this.running || this.stopping || this.pumpQueued) return;
    this.pumpQueued = true;
    queueMicrotask(() => { this.pumpQueued = false; this._pump(); });
  }
  _pump() {
    if (this.pumping || !this.running || this.stopping) return;
    this.pumping = true;
    try {
      while (this.running && !this.stopping && this.active.size < this.concurrency) {
        let work; try { work = this.store.claimNext(); } catch (e) { this.emit('scheduler-error', { code: classifiedCode(e.code) }); break; }
        if (typeof this.store.takePreflightFailures === 'function') for (const taskId of this.store.takePreflightFailures()) this.emit('change', taskId);
        if (!work) break;
        const controller = new AbortController(), owned = { taskId: work.task.id, attemptId: work.attempt.id, email: work.task.email.toLowerCase(), controller, promise: null };
        if ([...this.active.values()].some(item => item.email === owned.email)) { this.store.finishAttempt(owned.taskId, owned.attemptId, { status: 'interrupted', errorCode: 'BATCH_ACCOUNT_BUSY' }); this.emit('scheduler-error', { code: classifiedCode('BATCH_ACCOUNT_BUSY') }); break; }
        this.active.set(owned.taskId, owned); this.emit('change', owned.taskId);
        owned.promise = this._execute(owned, work);
      }
    } finally { this.pumping = false; }
  }
  async _execute(owned, work) {
    let lastSeq = 0;
    const onProgress = raw => {
      if (owned.controller.signal.aborted || this.active.get(owned.taskId) !== owned) return false;
      // Describe the effective host-owned inputs, not arbitrary worker payloads.
      const event = normalizeProgress({ ...raw, submitted: buildStepSubmission(raw?.stage, { credential: work.credential, runtime: work.runtime, state: raw?.state, rotationSecret: raw?.details?.newTotpSecret, verificationCode: raw?.details?.verificationCode }) });
      if (!event || event.seq <= lastSeq || event.stage === 'completed') return false;
      try { const saved = this.store.appendEvent(owned.taskId, owned.attemptId, event); if (!saved) return false; lastSeq = event.seq; this.emit('change', owned.taskId); return true; }
      catch { return false; }
    };
    try {
      const result = await this.executor({ taskId: owned.taskId, attemptId: owned.attemptId, credential: work.credential, runtime: work.runtime, signal: owned.controller.signal, onProgress });
      const cancelled = owned.controller.signal.aborted;
      const success = !cancelled && result?.success === true;
      const completion = { status: cancelled ? 'cancelled' : success ? 'succeeded' : 'failed', errorCode: cancelled ? 'CANCELLED' : success ? undefined : classifiedCode(result?.errorCode), resultPath: success ? result.resultPath : undefined, failureEvidence: result?.failureEvidence, newTotpSecret: result?.newTotpSecret };
      try { this.store.finishAttempt(owned.taskId, owned.attemptId, completion); }
      catch (e) { this.store.finishAttempt(owned.taskId, owned.attemptId, { status: cancelled ? 'cancelled' : 'failed', errorCode: classifiedCode(e.code) }); }
    } catch (e) {
      try { this.store.finishAttempt(owned.taskId, owned.attemptId, { status: owned.controller.signal.aborted ? 'cancelled' : 'failed', errorCode: owned.controller.signal.aborted ? 'CANCELLED' : classifiedCode(e?.code) }); }
      catch { this.emit('scheduler-error', { code: classifiedCode('BATCH_PERSISTENCE_FAILED') }); }
    } finally {
      work.credential.password = ''; work.credential.totpSecret = ''; work.credential.proxyURL = '';
      this.active.delete(owned.taskId); this.emit('change', owned.taskId); this._wake();
    }
  }
  async cancel(taskId) {
    const task = this.store.getTask(taskId); if (!task) fail('BATCH_TASK_NOT_FOUND');
    const owned = this.active.get(taskId);
    if (owned) { owned.controller.abort(); await owned.promise; return this.store.getTask(taskId); }
    if (task.status === 'queued') { const cancelled = this.store.cancelQueued(taskId); this.emit('change', taskId); return cancelled; }
    return task;
  }
  async stop() {
    this.running = false; this.stopping = true;
    const attempts = [...this.active.values()]; for (const owned of attempts) owned.controller.abort();
    await Promise.allSettled(attempts.map(owned => owned.promise)); this.stopping = false;
  }
}
module.exports = { BatchScheduler };
