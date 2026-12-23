'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { normalizeProgress, STAGES } = require('./progress.cjs');
const { explainError } = require('./errors-zh.cjs');
const { expandProxyTemplate } = require('../web/proxy-template.js');
const { buildStepSubmission } = require('./step-submission.cjs');

const ACTIVE = new Set(['queued', 'running']);
const RETRYABLE = new Set(['failed', 'interrupted', 'cancelled']);
const TERMINAL = new Set(['succeeded', ...RETRYABLE]);
const MAX_ATTEMPTS = 5;
const stageIDs = new Set(STAGES.map(stage => stage.id));
const now = () => new Date().toISOString();
const fail = code => { const e = new Error(code); e.code = code; throw e; };
const safeError = code => explainError(typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'UNKNOWN_ERROR');
const isPlainObject = value => value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
function validateCredential(input) {
  if (!isPlainObject(input)) fail('BATCH_INPUT_REJECTED');
  const email = typeof input.email === 'string' ? input.email.trim() : '';
  if (email.length > 254 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(email)) fail('BATCH_INPUT_REJECTED');
  if (typeof input.password !== 'string' || input.password.length < 1 || input.password.length > 4096 || /[\x00\r\n]/.test(input.password)) fail('BATCH_INPUT_REJECTED');
  if (typeof input.totpSecret !== 'string' || input.totpSecret.length < 16 || input.totpSecret.length > 256 || !/^[A-Za-z2-7\s=]+$/.test(input.totpSecret)) fail('BATCH_INPUT_REJECTED');
  if (typeof input.proxyURL !== 'string' || input.proxyURL.length > 16384 || /[\r\n\x00]/.test(input.proxyURL)) fail('BATCH_INPUT_REJECTED');
  let proxyURL; try { proxyURL = expandProxyTemplate(input.proxyURL, email); } catch { fail('BATCH_INPUT_REJECTED'); }
  if (input.rotationKey !== undefined && (typeof input.rotationKey !== 'string' || !/^[a-f0-9]{64}$/.test(input.rotationKey))) fail('BATCH_INPUT_REJECTED');
  return { email, password: input.password, totpSecret: input.totpSecret, proxyURL, ...(input.rotationKey ? { rotationKey: input.rotationKey } : {}) };
}
function validateRuntime(raw = {}) {
  if (!isPlainObject(raw)) fail('BATCH_INPUT_REJECTED');
  if (raw.operation !== undefined && !['login', 'rotate-mfa'].includes(raw.operation)) fail('BATCH_INPUT_REJECTED');
  const image = raw.image || 'sub2api-oauth-headless:dev-v1';
  const timeoutMS = raw.timeoutMS ?? 240000;
  if (typeof image !== 'string' || image.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/.test(image) || !Number.isInteger(timeoutMS) || timeoutMS < 10000 || timeoutMS > 300000) fail('BATCH_INPUT_REJECTED');
  if (raw.noSandbox !== undefined && typeof raw.noSandbox !== 'boolean' || raw.httpContinuation !== undefined && typeof raw.httpContinuation !== 'boolean' || raw.transport !== undefined && !['native', 'http1'].includes(raw.transport)) fail('BATCH_INPUT_REJECTED');
  return { image, timeoutMS, noSandbox: raw.noSandbox === true, httpContinuation: raw.httpContinuation !== false, transport: raw.transport || 'native', ...(raw.operation === 'rotate-mfa' ? { operation: 'rotate-mfa' } : {}) };
}
function sanitizeEvidence(raw) {
  if (raw == null) return null;
  if (!isPlainObject(raw)) fail('BATCH_FAILURE_EVIDENCE_REJECTED');
  const available = raw.available === true;
  const result = { available, redacted: raw.redacted === true };
  if (available) {
    if (raw.redacted !== true || raw.filename !== 'failure.png' || typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256) || !Number.isSafeInteger(raw.bytes) || raw.bytes < 1 || raw.bytes > 16 * 1024 * 1024 || typeof raw.capturedAt !== 'string' || !Number.isFinite(Date.parse(raw.capturedAt)) || !stageIDs.has(raw.stage)) fail('BATCH_FAILURE_EVIDENCE_REJECTED');
    Object.assign(result, { filename: 'failure.png', sha256: raw.sha256, bytes: raw.bytes, capturedAt: new Date(raw.capturedAt).toISOString(), stage: raw.stage });
  }
  if (raw.reasonCode !== undefined) {
    if (typeof raw.reasonCode !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(raw.reasonCode)) fail('BATCH_FAILURE_EVIDENCE_REJECTED');
    result.reasonCode = safeError(raw.reasonCode).code;
  }
  return result;
}
class BatchStore {
  constructor({ directory, key } = {}) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory) || !Buffer.isBuffer(key) || key.length !== 32) fail('BATCH_INPUT_REJECTED');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(directory).isSymbolicLink() || !fs.statSync(directory).isDirectory()) fail('BATCH_DIRECTORY_REJECTED');
    this.directory = fs.realpathSync(directory); this.key = Buffer.from(key); this.closed = false; this.db = null; this.lock = null; this._preflightFailures = [];
    try {
      for (const name of ['scheduler-lock.sqlite', 'batch.sqlite', 'batch.sqlite-wal', 'batch.sqlite-shm']) {
        const file = path.join(this.directory, name); if (fs.existsSync(file) && (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink())) fail('BATCH_DIRECTORY_REJECTED');
      }
      try { this.lock = new DatabaseSync(path.join(this.directory, 'scheduler-lock.sqlite')); this.lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
      catch { if (this.lock) { try { this.lock.close(); } catch {} this.lock = null; } fail('BATCH_STORE_LOCKED'); }
      this.db = new DatabaseSync(path.join(this.directory, 'batch.sqlite'));
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (![0, 1, 2, 3].includes(version)) fail('BATCH_SCHEMA_UNSUPPORTED');
      this.db.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, email TEXT NOT NULL, email_key TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','interrupted','cancelled')), credential BLOB NOT NULL, runtime TEXT NOT NULL, attempt_count INTEGER NOT NULL DEFAULT 0, current_attempt_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_error TEXT, stage TEXT NOT NULL, percent INTEGER NOT NULL DEFAULT 0);
        CREATE UNIQUE INDEX IF NOT EXISTS unique_active_account ON tasks(email_key) WHERE status IN ('queued','running');
        CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), number INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','interrupted','cancelled')), started_at TEXT NOT NULL, finished_at TEXT, error_code TEXT, result_path TEXT, stage TEXT NOT NULL, percent INTEGER NOT NULL DEFAULT 0, failure_evidence TEXT, UNIQUE(task_id,number));
        CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id), attempt_id TEXT REFERENCES attempts(id), seq INTEGER NOT NULL, event TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS events_task_attempt ON events(task_id,attempt_id,id);
        CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL, email_key TEXT NOT NULL UNIQUE, credential BLOB NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS account_tasks (task_id TEXT PRIMARY KEY REFERENCES tasks(id), account_id TEXT NOT NULL REFERENCES accounts(id));
        CREATE INDEX IF NOT EXISTS account_tasks_account ON account_tasks(account_id,task_id);
        CREATE TABLE IF NOT EXISTS account_trash (account_id TEXT PRIMARY KEY REFERENCES accounts(id), deleted_at TEXT NOT NULL);
        PRAGMA user_version=3`);
      this._transaction(() => {
        const check = this.db.prepare("SELECT value FROM meta WHERE key='key_check'").get();
        if (check) { try { if (this._decrypt(check.value, 'key-check') !== 'oauth-batch-store-v1') fail('BATCH_STORE_KEY_REJECTED'); } catch { fail('BATCH_STORE_KEY_REJECTED'); } }
        else this.db.prepare("INSERT INTO meta(key,value) VALUES('key_check',?)").run(this._encrypt('oauth-batch-store-v1', 'key-check'));
        // Backfill durable accounts from the newest decryptable historical task.
        // Corrupt tasks remain visible for the existing queue preflight to handle.
        for (const row of this.db.prepare('SELECT * FROM tasks ORDER BY updated_at DESC,created_at DESC,id DESC').all()) {
          let account = this.db.prepare('SELECT id FROM accounts WHERE email_key=?').get(row.email_key);
          if (!account) {
            let credential;
            try { credential = validateCredential(JSON.parse(this._decrypt(row.credential, row.id))); if (credential.email.toLowerCase() !== row.email_key) continue; } catch { continue; }
            account = this._upsertAccount(credential);
          }
          this.db.prepare('INSERT OR IGNORE INTO account_tasks(task_id,account_id) VALUES(?,?)').run(row.id, account.id);
        }
      });
      for (const name of ['batch.sqlite', 'scheduler-lock.sqlite']) fs.chmodSync(path.join(this.directory, name), 0o600);
    } catch (e) { this.close(); throw e; }
  }
  _assertOpen() { if (this.closed || !this.db) fail('BATCH_STORE_CLOSED'); }
  _transaction(fn) { this._assertOpen(); this.db.exec('BEGIN IMMEDIATE'); try { const result = fn(); this.db.exec('COMMIT'); return result; } catch (e) { try { this.db.exec('ROLLBACK'); } catch {} throw e; } }
  _encrypt(value, aad) { const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, nonce); cipher.setAAD(Buffer.from('oauth-batch-v1:' + aad)); const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), body]); }
  _decrypt(value, aad) { const bytes = Buffer.from(value); if (bytes.length < 30 || bytes[0] !== 1) fail('BATCH_SECRET_CORRUPTED'); const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(1, 13)); decipher.setAAD(Buffer.from('oauth-batch-v1:' + aad)); decipher.setAuthTag(bytes.subarray(13, 29)); try { return Buffer.concat([decipher.update(bytes.subarray(29)), decipher.final()]).toString('utf8'); } catch { fail('BATCH_SECRET_CORRUPTED'); } }
  _settingsSecret() {
    this._assertOpen();
    const row = this.db.prepare("SELECT value FROM meta WHERE key='workbench_settings'").get();
    if (!row) return { proxyURL: '', runtime: validateRuntime({}), concurrency: 2, updatedAt: null };
    try { return { concurrency: 2, ...JSON.parse(this._decrypt(row.value, 'workbench-settings')) }; } catch { fail('BATCH_SECRET_CORRUPTED'); }
  }
  getSettings() {
    const settings = this._settingsSecret();
    let proxy = null;
    if (settings.proxyURL) {
      const url = new URL(settings.proxyURL);
      proxy = { server: url.origin, usernameMasked: url.username ? '[REDACTED]' : '', passwordConfigured: !!url.password };
    }
    return { proxyConfigured: !!settings.proxyURL, proxyURLMasked: proxy ? proxy.server + (proxy.usernameMasked || proxy.passwordConfigured ? ' (authentication: [REDACTED])' : '') : '', proxy, runtime: settings.runtime, concurrency: settings.concurrency, updatedAt: settings.updatedAt };
  }
  updateSettings(input) {
    if (!isPlainObject(input) || Object.keys(input).some(k => !['proxyURL', 'runtime', 'concurrency'].includes(k))) fail('BATCH_INPUT_REJECTED');
    const current = this._settingsSecret();
    let proxyURL = current.proxyURL;
    if (input.proxyURL !== undefined) {
      if (typeof input.proxyURL !== 'string' || input.proxyURL.length > 16384 || /[\x00-\x1f\x7f]/.test(input.proxyURL)) fail('BATCH_INPUT_REJECTED');
      proxyURL = input.proxyURL.trim();
      if (proxyURL) { try { expandProxyTemplate(proxyURL, 'validation@example.invalid'); } catch { fail('BATCH_INPUT_REJECTED'); } }
    }
    if (input.runtime !== undefined && (!isPlainObject(input.runtime) || Object.keys(input.runtime).some(k => !['image', 'timeoutMS', 'noSandbox', 'httpContinuation', 'transport'].includes(k)))) fail('BATCH_INPUT_REJECTED');
    const runtime = validateRuntime({ ...current.runtime, ...(input.runtime || {}) });
    const concurrency = input.concurrency === undefined ? current.concurrency : input.concurrency;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) fail('BATCH_CONCURRENCY_REJECTED');
    const settings = { proxyURL, runtime, concurrency, updatedAt: now() };
    this._transaction(() => this.db.prepare("INSERT INTO meta(key,value) VALUES('workbench_settings',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(this._encrypt(JSON.stringify(settings), 'workbench-settings')));
    return this.getSettings();
  }
  runtimeForRun(runtime = {}) {
    if (!isPlainObject(runtime)) fail('BATCH_INPUT_REJECTED');
    return validateRuntime({ ...this._settingsSecret().runtime, ...runtime });
  }
  _upsertAccount(input) {
    const credential = { email: input.email, password: input.password, totpSecret: input.totpSecret, ...(input.proxyURL ? { proxyURL: input.proxyURL } : {}) };
    const existing = this.db.prepare('SELECT * FROM accounts WHERE email_key=?').get(credential.email.toLowerCase());
    if (existing && this.db.prepare('SELECT 1 FROM account_trash WHERE account_id=?').get(existing.id)) fail('BATCH_ACCOUNT_IN_TRASH');
    const id = existing ? existing.id : randomUUID(), timestamp = now();
    this.db.prepare('INSERT INTO accounts(id,email,email_key,credential,created_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(email_key) DO UPDATE SET email=excluded.email,credential=excluded.credential,updated_at=excluded.updated_at').run(id, credential.email, credential.email.toLowerCase(), this._encrypt(JSON.stringify(credential), 'account:' + id), existing ? existing.created_at : timestamp, timestamp);
    return { id };
  }
  _account(row) {
    if (!row) return null;
    const task = this.db.prepare('SELECT t.* FROM tasks t JOIN account_tasks a ON a.task_id=t.id WHERE a.account_id=? ORDER BY t.created_at DESC,t.rowid DESC LIMIT 1').get(row.id);
    return { id: row.id, email: row.email, createdAt: row.created_at, updatedAt: row.updated_at, lastTaskId: task ? task.id : null, status: task ? task.status : 'ready', operation: task ? JSON.parse(task.runtime).operation || 'login' : null };
  }
  _isTrashedEmail(emailKey) { return !!this.db.prepare('SELECT 1 FROM accounts a JOIN account_trash tr ON tr.account_id=a.id WHERE a.email_key=?').get(emailKey); }
  assertTaskNotTrashed(id) {
    this._assertOpen(); const row = this.db.prepare('SELECT email_key FROM tasks WHERE id=?').get(id);
    if (row && this._isTrashedEmail(row.email_key)) fail('BATCH_ACCOUNT_IN_TRASH');
  }
  listAccounts() { this._assertOpen(); return this.db.prepare('SELECT * FROM accounts WHERE id NOT IN (SELECT account_id FROM account_trash) ORDER BY created_at,rowid').all().map(row => this._account(row)); }
  getAccount(id) { this._assertOpen(); return this._account(this.db.prepare('SELECT * FROM accounts WHERE id=? AND id NOT IN (SELECT account_id FROM account_trash)').get(id)); }
  listTrash() { this._assertOpen(); return this.db.prepare('SELECT a.*,tr.deleted_at FROM accounts a JOIN account_trash tr ON tr.account_id=a.id ORDER BY tr.deleted_at DESC,a.id').all().map(row => ({ ...this._account(row), deletedAt: row.deleted_at })); }
  deleteAccount(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) fail('BATCH_INPUT_REJECTED');
    return this._transaction(() => {
      const account = this.getAccount(id); if (!account) fail('BATCH_ACCOUNT_NOT_FOUND');
      if (this.db.prepare("SELECT 1 FROM tasks WHERE email_key=? AND status IN ('queued','running')").get(account.email.toLowerCase())) fail('BATCH_ACCOUNT_BUSY');
      const deletedAt = now(); this.db.prepare('INSERT INTO account_trash(account_id,deleted_at) VALUES(?,?)').run(id, deletedAt);
      return { id, trashed: true, deletedAt };
    });
  }
  restoreAccount(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) fail('BATCH_INPUT_REJECTED');
    return this._transaction(() => {
      if (!this.db.prepare('SELECT 1 FROM account_trash WHERE account_id=?').get(id)) fail('BATCH_ACCOUNT_NOT_FOUND');
      this.db.prepare('DELETE FROM account_trash WHERE account_id=?').run(id);
      return this.getAccount(id);
    });
  }
  purgeAccount(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) fail('BATCH_INPUT_REJECTED');
    return this._transaction(() => {
      const account = this.db.prepare('SELECT id,email_key FROM accounts WHERE id=?').get(id);
      if (!account) fail('BATCH_ACCOUNT_NOT_FOUND');
      if (!this.db.prepare('SELECT 1 FROM account_trash WHERE account_id=?').get(id)) fail('BATCH_ACCOUNT_NOT_IN_TRASH');
      // Include legacy/unlinked history for this identity, not just its latest task.
      const tasks = this.db.prepare('SELECT id,status FROM tasks WHERE email_key=? OR id IN (SELECT task_id FROM account_tasks WHERE account_id=?)').all(account.email_key, id);
      if (tasks.some(task => ACTIVE.has(task.status))) fail('BATCH_ACCOUNT_BUSY');
      const artifacts = [], attemptsRoot = path.join(this.directory, 'attempts');
      function checkTree(file) {
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink()) fail('BATCH_RESULT_PATH_REJECTED');
        if (stat.isDirectory()) for (const name of fs.readdirSync(file)) checkTree(path.join(file, name));
        else if (!stat.isFile()) fail('BATCH_RESULT_PATH_REJECTED');
      }
      if (fs.existsSync(attemptsRoot) && (fs.lstatSync(attemptsRoot).isSymbolicLink() || !fs.statSync(attemptsRoot).isDirectory() || fs.realpathSync(attemptsRoot) !== attemptsRoot)) fail('BATCH_RESULT_PATH_REJECTED');
      for (const task of tasks) {
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(task.id)) fail('BATCH_RESULT_PATH_REJECTED');
        const directory = path.resolve(attemptsRoot, task.id);
        if (path.dirname(directory) !== attemptsRoot) fail('BATCH_RESULT_PATH_REJECTED');
        if (fs.existsSync(directory)) { checkTree(directory); artifacts.push(directory); }
      }
      let deletedLogs = 0, deletedAttempts = 0;
      for (const task of tasks) {
        deletedLogs += Number(this.db.prepare('DELETE FROM events WHERE task_id=?').run(task.id).changes);
        deletedAttempts += Number(this.db.prepare('DELETE FROM attempts WHERE task_id=?').run(task.id).changes);
        this.db.prepare('DELETE FROM account_tasks WHERE task_id=?').run(task.id);
        this.db.prepare('DELETE FROM tasks WHERE id=?').run(task.id);
      }
      this.db.prepare('DELETE FROM account_trash WHERE account_id=?').run(id);
      this.db.prepare('DELETE FROM accounts WHERE id=?').run(id);
      // Only validated, inactive task directories owned by this account are removed.
      // A filesystem error aborts the DB transaction rather than reporting success.
      for (const directory of artifacts) fs.rmSync(directory, { recursive: true });
      return { id, deletedTasks: tasks.length, deletedAttempts, deletedLogs };
    });
  }
  importAccounts(input) {
    if (!isPlainObject(input) || (input.text !== undefined) === (input.accounts !== undefined)) fail('BATCH_INPUT_REJECTED');
    let entries = input.accounts;
    if (input.text !== undefined) {
      if (typeof input.text !== 'string' || Buffer.byteLength(input.text, 'utf8') > 1024 * 1024) fail('BATCH_INPUT_REJECTED');
      entries = input.text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim()).map(line => {
        const fields = line.split('----');
        if (fields.length !== 3) fail('BATCH_INPUT_REJECTED');
        return { email: fields[0], password: fields[1], totpSecret: fields[2] };
      });
    }
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 100) fail('BATCH_LIMIT_EXCEEDED');
    const validated = entries.map(input => {
      if (!isPlainObject(input)) fail('BATCH_INPUT_REJECTED');
      if (input.proxyURL !== undefined && typeof input.proxyURL !== 'string') fail('BATCH_INPUT_REJECTED');
      const hasProxy = typeof input.proxyURL === 'string' && input.proxyURL.trim() !== '';
      const c = validateCredential({ ...input, proxyURL: hasProxy ? input.proxyURL : 'http://import-placeholder.invalid:1' });
      return { email: c.email, password: c.password, totpSecret: c.totpSecret, ...(hasProxy ? { proxyURL: c.proxyURL } : {}) };
    });
    const seen = new Set();
    for (const c of validated) { const emailKey = c.email.toLowerCase(); if (seen.has(emailKey)) fail('BATCH_ACCOUNT_BUSY'); seen.add(emailKey); }
    return this._transaction(() => {
      for (const c of validated) if (this.db.prepare("SELECT id FROM tasks WHERE email_key=? AND status IN ('queued','running')").get(c.email.toLowerCase())) fail('BATCH_ACCOUNT_BUSY');
      return validated.map(c => this.getAccount(this._upsertAccount(c).id));
    });
  }
  accountsForRun(ids) {
    this._assertOpen();
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !id.length || id.length > 80)) fail('BATCH_INPUT_REJECTED');
    const settings = this._settingsSecret();
    return ids.map(id => {
      const row = this.db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
        if (!row || this._isTrashedEmail(row.email_key)) fail('BATCH_TASK_NOT_FOUND');
      let credential;
      try { credential = JSON.parse(this._decrypt(row.credential, 'account:' + row.id)); } catch { fail('BATCH_SECRET_CORRUPTED'); }
      return validateCredential({ ...credential, proxyURL: settings.proxyURL || credential.proxyURL || '' });
    });
  }
  listLogs({ taskId, attemptId, accountId, afterId = 0, limit = 1000 } = {}) {
    this._assertOpen();
    if (!Number.isSafeInteger(afterId) || afterId < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000 || [taskId, attemptId, accountId].some(value => value !== undefined && (typeof value !== 'string' || !value.length || value.length > 80))) fail('BATCH_INPUT_REJECTED');
    const where = ['e.id>?', 'NOT EXISTS (SELECT 1 FROM accounts hidden JOIN account_trash tr ON tr.account_id=hidden.id WHERE hidden.email_key=t.email_key)'], params = [afterId];
    if (taskId !== undefined) { where.push('e.task_id=?'); params.push(taskId); }
    if (attemptId !== undefined) { where.push('e.attempt_id=?'); params.push(attemptId); }
    if (accountId !== undefined) { where.push('a.account_id=?'); params.push(accountId); }
    const rows = this.db.prepare('SELECT e.*,t.email,a.account_id FROM events e JOIN tasks t ON t.id=e.task_id LEFT JOIN account_tasks a ON a.task_id=e.task_id WHERE ' + where.join(' AND ') + ' ORDER BY e.id LIMIT ?').all(...params, limit);
    return rows.map(row => ({ ...JSON.parse(row.event), id: row.id, taskId: row.task_id, attemptId: row.attempt_id, accountId: row.account_id || null, email: row.email }));
  }
  appendAuditLog(taskId, attemptId, raw) {
    return this._transaction(() => {
      if (!this.getTask(taskId)) fail('BATCH_TASK_NOT_FOUND');
      if (attemptId != null && !this.db.prepare('SELECT id FROM attempts WHERE id=? AND task_id=?').get(attemptId, taskId)) fail('BATCH_ATTEMPT_NOT_RUNNING');
      // This is an audit-only append: do not change task status or percent.
      return this._event(taskId, attemptId ?? null, raw);
    });
  }
  _task(row) { if (!row || this._isTrashedEmail(row.email_key)) return null; return { operation: JSON.parse(row.runtime).operation || 'login', rotationVerified: JSON.parse(row.runtime).rotationVerified === true, id: row.id, accountId: this.db.prepare('SELECT account_id FROM account_tasks WHERE task_id=?').get(row.id)?.account_id || null, email: row.email, status: row.status, attemptCount: row.attempt_count, currentAttemptId: row.current_attempt_id, createdAt: row.created_at, updatedAt: row.updated_at, lastError: row.last_error ? safeError(row.last_error) : null, stage: row.stage, percent: row.percent, resultAvailable: row.status === 'succeeded' && !!this.db.prepare('SELECT result_path FROM attempts WHERE id=?').get(row.current_attempt_id)?.result_path }; }
  _attempt(row) { if (!row) return null; return { id: row.id, taskId: row.task_id, number: row.number, status: row.status, startedAt: row.started_at, finishedAt: row.finished_at, errorCode: row.error_code, stage: row.stage, percent: row.percent, failureEvidence: row.failure_evidence ? JSON.parse(row.failure_evidence) : null }; }
  _event(taskId, attemptId, raw, allowCompleted = false) {
    const seq = this.db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS next FROM events WHERE task_id=? AND attempt_id IS ?').get(taskId, attemptId).next;
    const input = isPlainObject(raw) ? raw : {};
    let submitted = input.submitted;
    if (submitted === undefined) {
      // System events use the current encrypted credential, never untrusted text.
      // A corrupt credential must not prevent durable failure/cancel/recovery.
      try {
        const row = this.db.prepare('SELECT credential,runtime FROM tasks WHERE id=?').get(taskId);
        if (row) {
          const credential = validateCredential(JSON.parse(this._decrypt(row.credential, taskId))), runtime = JSON.parse(row.runtime);
          submitted = buildStepSubmission(input.stage, { credential, runtime, state: input.state, rotationVerified: runtime.rotationVerified === true, rotationSecret: input.details?.newTotpSecret, verificationCode: input.details?.verificationCode });
        }
      } catch { /* Preserve the original queue-preflight failure path. */ }
    }
    const event = normalizeProgress({ ...input, ...(submitted ? { submitted } : {}), seq, at: now() });
    if (!event) fail('BATCH_PROGRESS_REJECTED');
    if (event.stage === 'completed' && !allowCompleted) return null;
    if (!allowCompleted && event.percent >= 100) event.percent = 99;
    const saved = this.db.prepare('INSERT INTO events(task_id,attempt_id,seq,event) VALUES(?,?,?,?)').run(taskId, attemptId, seq, JSON.stringify(event));
    return { id: Number(saved.lastInsertRowid), taskId, attemptId, ...event };
  }
  addTasks(entries, runtime = {}) {
    this._assertOpen(); if (!Array.isArray(entries) || entries.length < 1 || entries.length > 100) fail('BATCH_LIMIT_EXCEEDED');
    const settings = this._settingsSecret();
    const validated = entries.map(c => validateCredential(isPlainObject(c) ? { ...c, proxyURL: c.proxyURL || settings.proxyURL } : c)), config = this.runtimeForRun(runtime), seen = new Set();
    for (const c of validated) { const emailKey = c.email.toLowerCase(); if (seen.has(emailKey)) fail('BATCH_ACCOUNT_BUSY'); seen.add(emailKey); }
    return this._transaction(() => {
      for (const c of validated) if (this.db.prepare("SELECT id FROM tasks WHERE email_key=? AND status IN ('queued','running')").get(c.email.toLowerCase())) fail('BATCH_ACCOUNT_BUSY');
      const ids = [];
      for (const c of validated) { if (config.operation === 'rotate-mfa') c.rotationKey = randomBytes(32).toString('hex'); const id = randomUUID(), timestamp = now(); this.db.prepare("INSERT INTO tasks(id,email,email_key,status,credential,runtime,created_at,updated_at,stage) VALUES(?,?,?,'queued',?,?,?,?, 'preparing')").run(id, c.email, c.email.toLowerCase(), this._encrypt(JSON.stringify(c), id), JSON.stringify(config), timestamp, timestamp); const account = this._upsertAccount(c); this.db.prepare('INSERT INTO account_tasks(task_id,account_id) VALUES(?,?)').run(id, account.id); this._event(id, null, { stage: 'preparing', state: 'waiting', details: {} }); ids.push(id); }
      return ids.map(id => this.getTask(id));
    });
  }
  rotationAccounts({ accounts = [], taskIds = [], accountIds = [] } = {}) {
    this._assertOpen();
    if (!Array.isArray(accounts) || !Array.isArray(taskIds) || !Array.isArray(accountIds) || accounts.length + taskIds.length + accountIds.length < 1 || accounts.length + taskIds.length + accountIds.length > 100 || new Set(taskIds).size !== taskIds.length || taskIds.some(id => typeof id !== 'string')) fail('BATCH_INPUT_REJECTED');
    const selected = taskIds.map(id => {
      const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
      if (!row) fail('BATCH_TASK_NOT_FOUND');
      if (this._isTrashedEmail(row.email_key)) fail('BATCH_ACCOUNT_IN_TRASH');
      // Historical rows are also updated at confirmation: never re-use an old seed.
      return validateCredential(JSON.parse(this._decrypt(row.credential, row.id)));
    });
    const settings = this._settingsSecret();
    return [...accounts, ...selected, ...(accountIds.length ? this.accountsForRun(accountIds) : [])].map(c => validateCredential(isPlainObject(c) ? { ...c, proxyURL: settings.proxyURL || c.proxyURL } : c));
  }
  rotationExport(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string')) fail('BATCH_INPUT_REJECTED');
    return ids.map(id => {
      const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
      if (row && this._isTrashedEmail(row.email_key)) fail('BATCH_ACCOUNT_IN_TRASH');
      if (!row || JSON.parse(row.runtime).rotationVerified !== true) fail('RESULT_NOT_AVAILABLE');
      const c = validateCredential(JSON.parse(this._decrypt(row.credential, row.id)));
      return [c.email, c.password, c.totpSecret].join('----');
    }).join('\n') + '\n';
  }
  listTasks() { this._assertOpen(); return this.db.prepare('SELECT * FROM tasks ORDER BY created_at,id').all().map(row => this._task(row)).filter(Boolean); }
  getTask(id) { this._assertOpen(); return this._task(this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id)); }
  listAttempts(taskId) { this._assertOpen(); if (!this.getTask(taskId)) return []; return this.db.prepare('SELECT * FROM attempts WHERE task_id=? ORDER BY number').all(taskId).map(row => this._attempt(row)); }
  listEvents(taskId, { attemptId, afterId = 0, limit = 1000 } = {}) {
    this._assertOpen(); if (!Number.isSafeInteger(afterId) || afterId < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000 || attemptId !== undefined && typeof attemptId !== 'string') fail('BATCH_INPUT_REJECTED');
    if (!this.getTask(taskId)) return [];
    const rows = attemptId === undefined ? this.db.prepare('SELECT * FROM events WHERE task_id=? AND id>? ORDER BY id LIMIT ?').all(taskId, afterId, limit) : this.db.prepare('SELECT * FROM events WHERE task_id=? AND attempt_id=? AND id>? ORDER BY id LIMIT ?').all(taskId, attemptId, afterId, limit);
    return rows.map(row => ({ id: row.id, taskId: row.task_id, attemptId: row.attempt_id, ...JSON.parse(row.event) }));
  }
  claimNext() {
    const rejected = [];
    const result = this._transaction(() => {
      for (;;) {
        const row = this.db.prepare("SELECT t.* FROM tasks t WHERE status='queued' AND NOT EXISTS (SELECT 1 FROM accounts hidden JOIN account_trash tr ON tr.account_id=hidden.id WHERE hidden.email_key=t.email_key) AND NOT EXISTS (SELECT 1 FROM tasks other WHERE other.email_key=t.email_key AND other.status='running') ORDER BY created_at,id LIMIT 1").get(); if (!row) return null;
        if (row.attempt_count >= MAX_ATTEMPTS) fail('BATCH_ATTEMPT_LIMIT');
        let credential;
        try { credential = validateCredential(JSON.parse(this._decrypt(row.credential, row.id))); if (credential.email.toLowerCase() !== row.email_key) fail('BATCH_SECRET_CORRUPTED'); }
        catch {
          const code = safeError('BATCH_SECRET_CORRUPTED').code;
          this.db.prepare("UPDATE tasks SET status='failed',updated_at=?,last_error=?,stage='preparing',percent=0 WHERE id=? AND status='queued'").run(now(), code, row.id);
          this._event(row.id, null, { stage: 'preparing', state: 'failed', errorCode: code, details: {} });
          rejected.push(row.id);
          continue;
        }
        const attemptId = randomUUID(), number = row.attempt_count + 1, timestamp = now();
        this.db.prepare("INSERT INTO attempts(id,task_id,number,status,started_at,stage) VALUES(?,?,?,'running',?,'preparing')").run(attemptId, row.id, number, timestamp);
        this.db.prepare("UPDATE tasks SET status='running',attempt_count=?,current_attempt_id=?,updated_at=?,last_error=NULL,stage='preparing',percent=0 WHERE id=? AND status='queued'").run(number, attemptId, timestamp, row.id);
        this._event(row.id, attemptId, { stage: 'preparing', state: 'started', details: {} });
        return { task: this.getTask(row.id), attempt: this._attempt(this.db.prepare('SELECT * FROM attempts WHERE id=?').get(attemptId)), credential, runtime: JSON.parse(row.runtime) };
      }
    });
    this._preflightFailures.push(...rejected);
    return result;
  }
  takePreflightFailures() { this._assertOpen(); return this._preflightFailures.splice(0); }
  appendEvent(taskId, attemptId, raw) {
    return this._transaction(() => {
      const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
      if (!row || row.status !== 'running' || row.current_attempt_id !== attemptId) fail('BATCH_ATTEMPT_NOT_RUNNING');
      const event = this._event(taskId, attemptId, raw); if (!event) return null;
      const percent = Math.min(99, Math.max(row.percent, event.percent));
      this.db.prepare('UPDATE tasks SET stage=?,percent=?,updated_at=? WHERE id=?').run(event.stage, percent, now(), taskId);
      this.db.prepare('UPDATE attempts SET stage=?,percent=? WHERE id=?').run(event.stage, percent, attemptId);
      return event;
    });
  }
  _resultPath(taskId, attemptId, value) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) fail('BATCH_RESULT_PATH_REJECTED');
    const expected = path.join(this.directory, 'attempts', taskId, attemptId, 'account.json'); if (path.resolve(value) !== expected) fail('BATCH_RESULT_PATH_REJECTED');
    const relative = path.relative(this.directory, expected), parts = relative.split(path.sep); let cursor = this.directory;
    for (const piece of parts) { cursor = path.join(cursor, piece); let stat; try { stat = fs.lstatSync(cursor); } catch { fail('BATCH_RESULT_PATH_REJECTED'); } if (stat.isSymbolicLink()) fail('BATCH_RESULT_PATH_REJECTED'); }
    if (!fs.statSync(expected).isFile() || fs.realpathSync(expected) !== expected) fail('BATCH_RESULT_PATH_REJECTED'); return expected;
  }
  finishAttempt(taskId, attemptId, { status, errorCode, resultPath, failureEvidence, newTotpSecret } = {}) {
    if (!TERMINAL.has(status)) fail('BATCH_INPUT_REJECTED');
    return this._transaction(() => {
      const task = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId), attempt = this.db.prepare('SELECT * FROM attempts WHERE id=? AND task_id=?').get(attemptId, taskId);
      if (!task || !attempt || task.status !== 'running' || task.current_attempt_id !== attemptId || attempt.status !== 'running') fail('BATCH_ATTEMPT_NOT_RUNNING');
      const config = JSON.parse(task.runtime);
      if (newTotpSecret !== undefined) {
        if (config.operation !== 'rotate-mfa' || typeof newTotpSecret !== 'string' || !/^[A-Z2-7]{16,256}$/.test(newTotpSecret)) fail('MFA_RESULT_INVALID');
        const rows = this.db.prepare('SELECT id,credential FROM tasks WHERE email_key=?').all(task.email_key);
        for (const row of rows) { const c = validateCredential(JSON.parse(this._decrypt(row.credential, row.id))); c.totpSecret = newTotpSecret; this.db.prepare('UPDATE tasks SET credential=? WHERE id=?').run(this._encrypt(JSON.stringify(c), row.id), row.id); }
        const account = this.db.prepare('SELECT * FROM accounts WHERE email_key=?').get(task.email_key);
        if (account) {
          const c = JSON.parse(this._decrypt(account.credential, 'account:' + account.id));
          c.totpSecret = newTotpSecret;
          this.db.prepare('UPDATE accounts SET credential=?,updated_at=? WHERE id=?').run(this._encrypt(JSON.stringify(c), 'account:' + account.id), now(), account.id);
        }
        config.rotationVerified = true;
        this.db.prepare('UPDATE tasks SET runtime=? WHERE id=?').run(JSON.stringify(config), taskId);
      }
      if (status === 'succeeded' && config.operation === 'rotate-mfa' && config.rotationVerified !== true) fail('MFA_RESULT_INVALID');
      const success = status === 'succeeded'; const file = success ? this._resultPath(taskId, attemptId, resultPath) : null;
      const evidence = sanitizeEvidence(failureEvidence), code = success ? null : safeError(errorCode || (status === 'cancelled' ? 'CANCELLED' : status === 'interrupted' ? 'RECOVERED_INTERRUPTED' : 'UNKNOWN_ERROR')).code;
      const failedEvent = success ? null : this.db.prepare("SELECT event FROM events WHERE task_id=? AND attempt_id=? AND json_extract(event,'$.state')='failed' ORDER BY id DESC LIMIT 1").get(taskId, attemptId);
      const stage = success ? 'completed' : failedEvent ? JSON.parse(failedEvent.event).stage : task.stage, percent = success ? 100 : Math.min(task.percent, 99), timestamp = now();
      this.db.prepare('UPDATE attempts SET status=?,finished_at=?,error_code=?,result_path=?,stage=?,percent=?,failure_evidence=? WHERE id=?').run(status, timestamp, code, file, stage, percent, evidence ? JSON.stringify(evidence) : null, attemptId);
      this.db.prepare('UPDATE tasks SET status=?,updated_at=?,last_error=?,stage=?,percent=? WHERE id=?').run(status, timestamp, code, stage, percent, taskId);
      this._event(taskId, attemptId, { stage, state: success ? 'succeeded' : 'failed', errorCode: code || undefined, details: {}, submitted: buildStepSubmission(stage, { credential: (() => { try { return validateCredential(JSON.parse(this._decrypt(task.credential, task.id))); } catch { return {}; } })(), runtime: { ...config, rotationVerified: config.rotationVerified === true }, state: success ? 'succeeded' : 'failed', rotationVerified: config.rotationVerified === true, newTotpSecret: newTotpSecret || '' }) }, success);
      return this.getTask(taskId);
    });
  }
  retryTasks(ids, { credentials } = {}) {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string')) fail('BATCH_INPUT_REJECTED');
    let replacements = new Map();
    if (credentials !== undefined) {
      if (Array.isArray(credentials)) replacements = new Map(credentials.map(c => [c.taskId, c]));
      else if (isPlainObject(credentials)) replacements = new Map(Object.entries(credentials));
      else fail('BATCH_INPUT_REJECTED');
      if ([...replacements.keys()].some(id => !ids.includes(id))) fail('BATCH_INPUT_REJECTED');
    }
    return this._transaction(() => {
      const prepared = ids.map(id => {
        const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id); if (!row) fail('BATCH_TASK_NOT_FOUND'); if (this._isTrashedEmail(row.email_key)) fail('BATCH_ACCOUNT_IN_TRASH'); if (!RETRYABLE.has(row.status)) fail('BATCH_RETRY_NOT_ALLOWED'); if (row.attempt_count >= MAX_ATTEMPTS) fail('BATCH_ATTEMPT_LIMIT');
        const replace = replacements.get(id); let secret = row.credential;
        if (JSON.parse(row.runtime).operation === 'rotate-mfa' && row.attempt_count > 0 && replace === undefined) fail('MFA_RECOVERY_REQUIRED');
        if (replace !== undefined) {
          if (!isPlainObject(replace)) fail('BATCH_INPUT_REJECTED');
          const fullReplacement = ['password', 'totpSecret', 'proxyURL'].every(field => typeof replace[field] === 'string');
          let old = { email: row.email };
          if (!fullReplacement) { try { old = validateCredential(JSON.parse(this._decrypt(row.credential, row.id))); } catch { fail('BATCH_SECRET_CORRUPTED'); } }
          const changed = validateCredential({ ...old, ...replace }); if (JSON.parse(row.runtime).operation === 'rotate-mfa') changed.rotationKey = randomBytes(32).toString('hex'); if (changed.email.toLowerCase() !== row.email_key) fail('BATCH_INPUT_REJECTED'); secret = this._encrypt(JSON.stringify(changed), row.id);
        } else if (row.last_error === 'BATCH_SECRET_CORRUPTED') fail('BATCH_SECRET_CORRUPTED');
        return { row, secret };
      });
      const seen = new Set(); for (const { row } of prepared) { if (seen.has(row.email_key) || this.db.prepare("SELECT id FROM tasks WHERE email_key=? AND status IN ('queued','running')").get(row.email_key)) fail('BATCH_ACCOUNT_BUSY'); seen.add(row.email_key); }
      for (const { row, secret } of prepared) { if (replacements.has(row.id)) this._upsertAccount(validateCredential(JSON.parse(this._decrypt(secret, row.id)))); this.db.prepare("UPDATE tasks SET status='queued',credential=?,updated_at=?,last_error=NULL,stage='preparing',percent=0 WHERE id=?").run(secret, now(), row.id); this._event(row.id, null, { stage: 'preparing', state: 'waiting', details: {} }); }
      return ids.map(id => this.getTask(id));
    });
  }
  recoverInterrupted() {
    return this._transaction(() => {
      const rows = this.db.prepare("SELECT * FROM tasks WHERE status='running'").all(), recovered = [];
      for (const row of rows) { const code = safeError('RECOVERED_INTERRUPTED').code, percent = Math.min(row.percent, 99), timestamp = now(); this.db.prepare("UPDATE attempts SET status='interrupted',finished_at=?,error_code=?,percent=? WHERE id=? AND status='running'").run(timestamp, code, percent, row.current_attempt_id); this.db.prepare("UPDATE tasks SET status='interrupted',updated_at=?,last_error=?,percent=? WHERE id=?").run(timestamp, code, percent, row.id); this._event(row.id, row.current_attempt_id, { stage: row.stage, state: 'failed', errorCode: code, details: {} }); recovered.push(this.getTask(row.id)); }
      return recovered;
    });
  }
  cancelQueued(taskId) {
    return this._transaction(() => {
      const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId); if (!row) fail('BATCH_TASK_NOT_FOUND'); if (row.status !== 'queued') fail('BATCH_RETRY_NOT_ALLOWED'); const code = safeError('CANCELLED').code;
      this.db.prepare("UPDATE tasks SET status='cancelled',updated_at=?,last_error=?,percent=0 WHERE id=?").run(now(), code, taskId); this._event(taskId, null, { stage: 'preparing', state: 'failed', errorCode: code, details: {} }); return this.getTask(taskId);
    });
  }
  getResultPath(taskId) { this._assertOpen(); if (!this.getTask(taskId)) return null; const task = this.db.prepare("SELECT current_attempt_id FROM tasks WHERE id=? AND status='succeeded'").get(taskId); if (!task) return null; const row = this.db.prepare("SELECT result_path FROM attempts WHERE id=? AND status='succeeded'").get(task.current_attempt_id); return row?.result_path ? this._resultPath(taskId, task.current_attempt_id, row.result_path) : null; }
  close() {
    if (this.closed) return; this.closed = true;
    try { if (this.db) { try { this.db.close(); } finally { this.db = null; } } }
    finally { try { if (this.lock) { try { this.lock.exec('ROLLBACK'); } catch {} try { this.lock.close(); } finally { this.lock = null; } } } finally { if (this.key) this.key.fill(0); } }
  }
}
module.exports = { BatchStore };
