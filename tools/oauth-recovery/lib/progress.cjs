'use strict';
const { explainError } = require('./errors-zh.cjs');
const { normalizeSubmission } = require('./step-submission.cjs');
const schema = 'oauth-progress-v1';
const STAGES = Object.freeze([
  ['preparing', '检查任务输入', 1], ['container_start', '启动隔离容器', 3], ['browser_start', '启动无头浏览器', 7],
  ['proxy_connect', '连接指定代理', 11], ['authorize', '请求 OAuth 授权页', 15], ['challenge_wait', '等待 Cloudflare 验证', 19],
  ['challenge_interaction', '执行正常验证交互', 24], ['clearance_verify', '核验服务器通行凭据', 29], ['http_handover', '交接同一 OAuth 会话', 34],
  ['login_page', '获取业务登录页', 39], ['email_submit', '提交账号标识', 45], ['password_verify', '校验账号密码', 52],
  ['mfa_issue', '请求双重验证挑战', 59], ['totp_wait', '等待有效动态验证码窗口', 63], ['mfa_verify', '校验动态验证码', 68],
  ['workspace_select', '确认工作区授权', 74], ['callback_validate', '校验 OAuth 回调', 80], ['token_exchange', '交换访问令牌', 87],
  ['mfa_settings', '打开账号安全设置', 75], ['mfa_disable', '移除旧身份验证器', 79], ['mfa_secret', '读取新验证器密钥', 84], ['mfa_confirm', '确认新验证码绑定', 89], ['export_verify', '生成并核验账号 JSON', 94], ['cleanup', '清理本次隔离资源', 98], ['completed', '处理完成', 100]
].map(([id, labelZh, percent]) => Object.freeze({ id, labelZh, percent })));
const catalog = new Map(STAGES.map(s => [s.id, s]));
const states = new Set(['started', 'waiting', 'succeeded', 'failed', 'skipped']);
const detailByState = Object.freeze({ started: '已开始执行此阶段。', waiting: '正在等待此阶段的实际结果。', succeeded: '已观察并确认此阶段完成。', failed: '此阶段未完成。', skipped: '本次流程未执行此阶段。' });
const numeric = Object.freeze({ httpStatus: [100, 599], elapsedMs: [0, 86400000], requestCount: [0, 1000000], retryAfterSeconds: [0, 86400], exitCode: [-255, 255] });
function detailsOnly(raw) {
  const details = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return details;
  if (typeof raw.newTotpSecret === 'string' && /^[A-Z2-7]{16,256}$/.test(raw.newTotpSecret)) details.newTotpSecret = raw.newTotpSecret;
  if (typeof raw.verificationCode === 'string' && /^[0-9]{6,8}$/.test(raw.verificationCode)) details.verificationCode = raw.verificationCode;
  for (const [key, [min, max]] of Object.entries(numeric)) {
    const value = raw[key];
    if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= min && value <= max) details[key] = value;
  }
  return details;
}
function normalizeProgress(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !catalog.has(raw.stage) || !states.has(raw.state)) return null;
  if (!Number.isSafeInteger(raw.seq) || raw.seq < 1) return null;
  if (raw.stage === 'completed' && raw.state !== 'succeeded') return null;
  const date = typeof raw.at === 'string' ? new Date(raw.at) : null;
  if (!date || !Number.isFinite(date.getTime())) return null;
  const stage = catalog.get(raw.stage), error = raw.errorCode ? explainError(raw.errorCode) : null, submitted = normalizeSubmission(raw.submitted);
  const percent = raw.stage === 'completed' ? 100 : stage.percent;
  return { schema, seq: raw.seq, at: date.toISOString(), stage: stage.id, state: raw.state, percent, labelZh: stage.labelZh,
    detailZh: raw.state === 'failed' ? (error || explainError('UNKNOWN_ERROR')).messageZh : detailByState[raw.state],
    details: detailsOnly(raw.details), ...(submitted ? { submitted } : {}), ...(error ? { errorCode: error.code } : {}) };
}
function createProgressReporter({ write = line => process.stdout.write(line), clock = Date.now } = {}) {
  if (typeof write !== 'function' || typeof clock !== 'function') throw Error('PROGRESS_CONFIGURATION_REJECTED');
  const events = [], last = new Map(); let seq = 0, currentStage = 'preparing', highWater = 0;
  const time = () => { const value = clock(); const date = value instanceof Date ? value : new Date(value); if (!Number.isFinite(date.getTime())) throw Error('PROGRESS_CLOCK_REJECTED'); return date; };
  return {
    events,
    get currentStage() { return currentStage; },
    emit(stage, state, details = {}, errorCode) {
      if (!catalog.has(stage) || !states.has(state) || stage === 'completed' && state !== 'succeeded') return null;
      if (stage === 'completed' && (events.some(e => e.state === 'failed') || !events.some(e => e.stage === 'export_verify' && e.state === 'succeeded') || !events.some(e => e.stage === 'cleanup' && e.state === 'succeeded'))) return null;
      const now = time(), stamp = now.getTime(), cleanDetails = detailsOnly(details), normalizedError = errorCode ? explainError(errorCode).code : undefined;
      const key = stage + ':' + state, signature = JSON.stringify({ details: cleanDetails, errorCode: normalizedError });
      const previous = last.get(key);
      // Wait updates are informative but bounded; exact repeated terminal events
      // are idempotent. Different observed request counts may be emitted later.
      if (previous && (state === 'waiting' && stamp - previous.at < 5000 || state !== 'waiting' && previous.signature === signature)) return null;
      const event = normalizeProgress({ seq: seq + 1, at: now.toISOString(), stage, state, details: cleanDetails, errorCode: normalizedError });
      if (!event) return null;
      highWater = Math.max(highWater, event.percent);
      // The event is a weighted observed milestone, not elapsed-time prediction.
      // A later observation can refer back to an earlier stage without reducing
      // displayed progress; 100 is reserved only for explicit completed success.
      event.percent = stage === 'completed' ? 100 : Math.min(99, highWater);
      seq++; if (catalog.get(stage).percent >= catalog.get(currentStage).percent) currentStage = stage; last.set(key, { at: stamp, signature }); events.push(event);
      write(JSON.stringify(event) + '\n'); return event;
    }
  };
}
module.exports = { STAGES, normalizeProgress, createProgressReporter };
