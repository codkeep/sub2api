'use strict';
// Self-origin, dependency-free operator UI. Tokens and imported credentials are
// held only in this page's memory; never persisted or embedded in resource URLs.
(function () {
  const STATUS = Object.freeze({ queued: '排队中', running: '处理中', succeeded: '已成功', failed: '处理失败', interrupted: '重启中断', cancelled: '已取消' });
  const EVENT_STATE = Object.freeze({ waiting: '等待中', started: '进行中', succeeded: '已完成', failed: '失败', skipped: '已跳过', 'not-started': '未开始' });
  const FALLBACK_STAGES = Object.freeze([
    ['preparing', '准备任务'], ['container_start', '启动隔离容器'], ['browser_start', '启动无头浏览器'], ['proxy_connect', '连接上游代理'],
    ['authorize', '打开授权页面'], ['challenge_wait', '等待挑战页面'], ['challenge_interaction', '执行正常验证交互'], ['clearance_verify', '核验服务端通行凭据'],
    ['http_handover', '交接同一授权会话'], ['login_page', '确认登录页面'], ['email_submit', '提交账号邮箱'], ['password_verify', '验证登录密码'],
    ['mfa_issue', '请求多因素验证'], ['totp_wait', '等待验证码时间窗'], ['mfa_verify', '验证 TOTP'], ['workspace_select', '选择工作区'],
    ['callback_validate', '校验授权回调'], ['token_exchange', '交换授权令牌'], ['export_verify', '校验账号导出'], ['cleanup', '清理运行资源'], ['completed', '处理完成']
  ].map(([id, labelZh]) => Object.freeze({ id, labelZh })));
  const TERMINAL_RETRY = new Set(['failed', 'interrupted', 'cancelled']);
  const HTTP_ERRORS = Object.freeze({
    400: ['提交的数据未通过检查。', '请检查账号格式、代理地址和并发范围后重试。'],
    401: ['访问令牌无效或已失效。', '请重新输入工作台访问令牌后连接。'],
    403: ['当前请求被本地服务拒绝。', '请确认从工作台原始地址访问，并检查服务配置。'],
    404: ['记录或文件已不存在。', '请刷新处理记录，确认所选任务和尝试仍然存在。'],
    409: ['该任务的状态已变化，不能执行此操作。', '请刷新后重新确认。运行或排队中的任务不能重复重试。'],
    410: ['这份失败截图已不可用。', '原截图可能已按保留策略清理；可以查看该次尝试的错误与阶段记录。'],
    413: ['提交内容过大。', '请减少单批账号数量，每批最多 100 个。'],
    429: ['请求过于频繁或队列暂时无法接收。', '请稍后再操作，不要连续点击重试。'],
    500: ['本地处理服务发生内部错误。', '请查看本地持久化处理记录，并保留任务编号以便定位。'],
    503: ['处理服务暂时不可用。', '请确认本地工作台服务和 Docker 正常运行。']
  });
  function userError(messageZh, adviceZh, code = 'UI_VALIDATION_FAILED') { return { code, messageZh, adviceZh, retryable: false }; }
  function normalizeError(value, httpStatus = 0) {
    const input = value && typeof value === 'object' ? (value.error && typeof value.error === 'object' ? value.error : value) : null;
    if (input && typeof input.messageZh === 'string' && input.messageZh.trim()) return { code: typeof input.code === 'string' ? input.code : 'REQUEST_FAILED', messageZh: input.messageZh, adviceZh: typeof input.adviceZh === 'string' ? input.adviceZh : '请查看本次尝试的阶段记录后决定是否重试。', retryable: input.retryable === true };
    const fallback = HTTP_ERRORS[httpStatus] || (httpStatus ? ['本地服务返回了无法识别的响应。', '请刷新记录；若持续出现，请检查服务版本和运行日志。'] : ['无法连接本地处理服务。', '请确认服务仍在运行、地址正确，并检查本机网络连接。']);
    return { code: httpStatus ? 'HTTP_' + httpStatus : 'NETWORK_UNAVAILABLE', messageZh: fallback[0], adviceZh: fallback[1], retryable: httpStatus !== 401 };
  }
  function parseAccountLines(raw) {
    if (typeof raw !== 'string') throw userError('账号输入无效。', '请按每行“邮箱----密码----TOTP 密钥”填写。');
    const rows = raw.split(/\r?\n/), accounts = [], seen = new Set();
    rows.forEach((row, index) => {
      if (!row.trim()) return;
      const pieces = row.trim().split('----');
      if (pieces.length !== 3 || pieces.some(piece => !piece)) throw userError('第 ' + (index + 1) + ' 行格式不完整。', '每行需包含邮箱、密码和 TOTP 密钥，用四个连字符分隔；错误提示不会回显原行。');
      const email = pieces[0].trim(), password = pieces[1], totpSecret = pieces[2].trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) throw userError('第 ' + (index + 1) + ' 行邮箱格式不正确。', '请修正该行邮箱，不要在邮箱前后加入其他内容。');
      if (password.length > 4096 || totpSecret.length > 1024 || /[\r\n\x00]/.test(password + totpSecret)) throw userError('第 ' + (index + 1) + ' 行凭据长度或字符不受支持。', '请检查该行，避免粘贴额外文本或控制字符。');
      const key = email.toLowerCase();
      if (seen.has(key)) throw userError('第 ' + (index + 1) + ' 行邮箱在本批中重复。', '请移除重复账号；同一账号不能重叠处理。');
      seen.add(key); accounts.push({ email, password, totpSecret });
    });
    if (!accounts.length) throw userError('还没有填写账号。', '请至少添加一行完整的账号凭据。');
    if (accounts.length > 100) throw userError('本批账号超过 100 个。', '请拆分为每批最多 100 个账号。');
    return accounts;
  }
  const expandProxyTemplate = typeof module !== 'undefined' && module.exports ? require('./proxy-template.js').expandProxyTemplate : globalThis.OAuthProxy.expandProxyTemplate;
  function proxyForEmail(template, email) {
    try { return expandProxyTemplate(template, email); }
    catch { throw userError('上游代理地址或认证编码不正确。', '使用 HTTP 代理 URL；{email} 可放在用户名、密码或两处，不能放在主机、路径或端口中。'); }
  }
  function buildRuntimeConfig(input = {}) {
    const image = typeof input.image === 'string' ? input.image.trim() : 'sub2api-oauth-headless:dev-v1';
    if (!image || image.length > 512 || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/.test(image)) throw userError('浏览器运行镜像格式不正确。', '请填写已有镜像名称或明确的标签／摘要，不要包含空格、命令参数或换行。');
    const timeoutSeconds = input.timeoutSeconds === undefined ? 240 : Number(input.timeoutSeconds);
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 300) throw userError('单任务超时需为 10 到 300 秒的整数。', '请检查运行配置；超时是停止等待的上限，不是预计完成时间。');
    return { image, timeoutMS: timeoutSeconds * 1000, noSandbox: input.noSandbox === true, httpContinuation: input.httpContinuation === undefined ? true : input.httpContinuation === true, transport: 'native' };
  }
  function buildTaskPayload(raw, proxyTemplate, runtimeInput) {
    const runtime = buildRuntimeConfig(runtimeInput);
    const accounts = parseAccountLines(raw).map(account => ({ ...account, proxyURL: proxyForEmail(proxyTemplate, account.email) }));
    return { accounts, runtime };
  }
  function safePercent(value, status) { const n = Number(value); return Number.isFinite(n) ? Math.max(0, Math.min(status === 'succeeded' ? 100 : 99, Math.round(n))) : 0; }
  function formatDuration(ms) { if (!Number.isFinite(ms) || ms < 0) return '—'; const seconds = Math.floor(ms / 1000); if (seconds < 60) return seconds + ' 秒'; const minutes = Math.floor(seconds / 60); return minutes < 60 ? minutes + ' 分 ' + (seconds % 60) + ' 秒' : Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分'; }
  function formatTime(value, short = false) { const date = new Date(value); if (!value || !Number.isFinite(date.getTime())) return '—'; return new Intl.DateTimeFormat('zh-CN', short ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false } : { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date); }
  function attemptEvents(events, attemptId) { return (Array.isArray(events) ? events : []).filter(event => event && event.attemptId === attemptId).sort((a, b) => Number(a.id ?? a.seq ?? 0) - Number(b.id ?? b.seq ?? 0)); }
  function screenshotEligible(evidence) { return !!evidence && evidence.available === true && evidence.redacted === true && typeof evidence.filename === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.png$/i.test(evidence.filename) && !evidence.filename.includes('..'); }
  function evidenceReason(evidence) {
    if (typeof evidence?.reasonZh === 'string' && evidence.reasonZh.trim()) return evidence.reasonZh;
    if (evidence?.available && evidence.redacted !== true) return '该截图未确认完成敏感信息遮盖，出于安全不予展示。';
    const code = String(evidence?.reasonCode || '').toUpperCase();
    if (/BROWSER|NO_PAGE/.test(code)) return '浏览器尚未就绪或已退出，未能取得失败现场。请查看容器和浏览器启动阶段。';
    if (/CONTEXT|SENSITIVE|REDACT/.test(code)) return '未能确认截图内容已安全遮盖，为避免泄露凭据，没有保留可展示图片。';
    if (/EXPIRE|RETENTION|REMOVED|CLEANED/.test(code)) return '失败截图已按保留策略清理，阶段记录和错误原因仍可查看。';
    if (/CAPTURE|SCREENSHOT/.test(code)) return '采集失败现场时未成功生成脱敏截图。请结合错误原因和阶段记录排查。';
    return '这次尝试没有可用的脱敏截图，请查看上方错误原因和阶段记录。';
  }
  function safeSubmitted(value, seen = new WeakMap()) {
    if (!value || typeof value !== 'object') return value;
    if (seen.has(value)) return '[CIRCULAR]';
    const output = Array.isArray(value) ? [] : {};
    seen.set(value, output);
    if (Array.isArray(value)) for (const item of value) output.push(safeSubmitted(item, seen));
    else for (const [key, item] of Object.entries(value)) output[key] = safeSubmitted(item, seen);
    return output;
  }
  function statusBucket(status) { return TERMINAL_RETRY.has(status) ? 'failed' : status === 'succeeded' ? 'succeeded' : status === 'running' ? 'running' : 'queued'; }
  function processingRecordPage(tasks, options = {}) {
    const accountId = typeof options.accountId === 'string' ? options.accountId : '', query = String(options.query || '').trim().toLowerCase();
    const filter = ['all', 'queued', 'running', 'succeeded', 'failed'].includes(options.filter) ? options.filter : 'all';
    const pageSize = Number.isInteger(options.pageSize) && options.pageSize > 0 ? options.pageSize : 50;
    const pageInput = Number.isInteger(options.page) && options.page >= 0 ? options.page : 0, unique = new Map();
    for (const task of Array.isArray(tasks) ? tasks : []) if (task && task.id && !unique.has(task.id)) unique.set(task.id, task);
    const scoped = [...unique.values()].filter(task => (!accountId || task.accountId === accountId) && (!query || String(task.email || '').toLowerCase().includes(query))).sort((a, b) => { const time = String(b.createdAt || '').localeCompare(String(a.createdAt || '')); return time || String(b.id).localeCompare(String(a.id)); });
    const counts = { all: scoped.length, queued: 0, running: 0, succeeded: 0, failed: 0 };
    for (const task of scoped) counts[statusBucket(task.status)]++;
    const filtered = filter === 'all' ? scoped : scoped.filter(task => statusBucket(task.status) === filter), total = filtered.length, pageCount = Math.max(1, Math.ceil(total / pageSize)), page = Math.min(pageInput, pageCount - 1);
    return { tasks: filtered.slice(page * pageSize, (page + 1) * pageSize), total, page, pageCount, counts };
  }
  function taskLogEvents(events, { taskId, attemptId = null } = {}) {
    return (Array.isArray(events) ? events : []).filter(event => event && (!taskId || event.taskId === taskId) && (attemptId === null ? true : event.attemptId === attemptId)).sort((a, b) => Number(a.id ?? a.seq ?? 0) - Number(b.id ?? b.seq ?? 0));
  }
  function conciseStepEvents(events, options = {}) {
    const groups = new Map(), merge = (left, right) => {
      if (!left || typeof left !== 'object' || Array.isArray(left) || !right || typeof right !== 'object' || Array.isArray(right)) return right === undefined ? left : right;
      const output = { ...left };
      for (const [key, value] of Object.entries(right)) output[key] = value && typeof value === 'object' && !Array.isArray(value) && left[key] && typeof left[key] === 'object' && !Array.isArray(left[key]) ? merge(left[key], value) : safeSubmitted(value);
      return output;
    };
    for (const event of taskLogEvents(events, options)) {
      if (!event.stage) continue;
      const key = String(event.taskId ?? '') + ':' + String(event.attemptId ?? 'preparation') + ':' + event.stage, group = groups.get(key) || { events: [], terminal: null };
      group.events.push(event); if (['succeeded', 'failed'].includes(event.state)) group.terminal = event; groups.set(key, group);
    }
    return [...groups.values()].filter(group => group.terminal).map(group => {
      const terminal = group.terminal, fields = {};
      for (const event of group.events) for (const key of ['submitted', 'submittedData', 'diagnostics']) if (event[key] !== undefined) fields[key] = merge(fields[key], event[key]);
      for (const key of ['submitted', 'submittedData', 'diagnostics']) if (terminal[key] !== undefined) fields[key] = merge(fields[key], terminal[key]);
      const result = { ...terminal, ...fields, failureReason: terminal.state === 'failed' ? (terminal.detailZh || terminal.reasonZh || terminal.errorCode || '该环节失败。') : '' };
      return result;
    }).sort((a, b) => Number(a.id ?? a.seq ?? 0) - Number(b.id ?? b.seq ?? 0));
  }
  const helpers = { STATUS, EVENT_STATE, FALLBACK_STAGES, normalizeError, parseAccountLines, proxyForEmail, buildRuntimeConfig, buildTaskPayload, safePercent, formatDuration, formatTime, attemptEvents, taskLogEvents, conciseStepEvents, processingRecordPage, screenshotEligible, evidenceReason, safeSubmitted };
  if (typeof module !== 'undefined' && module.exports) module.exports = helpers;
  if (typeof document === 'undefined') return;
  const $ = id => document.getElementById(id);
  const state = { token: '', connected: false, connecting: false, tasks: [], accounts: [], logs: [], logsAfterId: 0, logsNextAfterId: 0, logsCursors: [], logsLimit: 1000, logsAccountId: '', recordQuery: '', recordPage: 0, recordPageSize: 50, currentTab: 'accounts', settings: null, scheduler: {}, stages: FALLBACK_STAGES, selectedTaskId: null, selectedAttemptId: 'all', followCurrent: true, detail: null, filter: 'all', refreshPromise: null, detailGeneration: 0, detailSignature: '', lastDetailTaskId: null, actionKeys: new Set(), imageURL: null, imageKey: null, imageGeneration: 0, imageLoading: false, pollFailures: 0, lastRefresh: null, accountSelected: new Set(), sessionGeneration: 0 };
  state.deleteAccountId = null;
  state.trashAccounts = []; state.purgeAccountId = null;
  function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined && text !== null) node.textContent = String(text); return node; }
  function text(id, value) { $(id).textContent = value === undefined || value === null ? '' : String(value); }
  function showNotice(message, kind = 'info') { text('notice-text', message); $('notice').className = 'notice' + (kind === 'error' ? ' is-error' : kind === 'success' ? ' is-success' : ''); $('notice').hidden = false; }
  function showError(error, status) { const e = normalizeError(error, status); showNotice(e.messageZh + ' ' + e.adviceZh, 'error'); }
  function taskById(id) { return state.tasks.find(task => task.id === id); }
  function catalog() {
    const used = new Set();
    return (Array.isArray(state.stages) && state.stages.length ? state.stages : FALLBACK_STAGES).map(stage => typeof stage === 'string' ? { id: stage, labelZh: FALLBACK_STAGES.find(x => x.id === stage)?.labelZh || stage } : { ...stage, id: stage.id || stage.stage, labelZh: stage.labelZh || stage.label || FALLBACK_STAGES.find(x => x.id === (stage.id || stage.stage))?.labelZh || '未识别阶段' }).filter(stage => { if (!stage.id || used.has(stage.id)) return false; used.add(stage.id); return true; });
  }
  function stageName(stage) { return catalog().find(x => x.id === stage)?.labelZh || FALLBACK_STAGES.find(x => x.id === stage)?.labelZh || (stage ? '未识别阶段' : '尚未开始'); }
  function statusBadge(status) { return element('span', 'status-badge status-' + (Object.hasOwn(STATUS, status) ? status : 'cancelled'), STATUS[status] || '未知状态'); }
  function canRetry(task) { return !!task && TERMINAL_RETRY.has(task.status) && task.lastError?.retryable !== false && Number(task.attemptCount || 0) < 5; }
  function hasPendingAction(key) { return state.actionKeys.has(key); }
  function setConnection(connected, label, error = false) { state.connected = connected; $('connection-state').className = 'connection-state' + (connected ? ' is-connected' : error ? ' is-error' : ''); text('connection-label', label); updateControls(); }
  function accountById(id) { return state.accounts.find(account => account.id === id); }
  function accountTask(account) { return taskById(account?.lastTaskId) || state.tasks.filter(task => task.accountId === account?.id || task.email?.toLowerCase() === account?.email?.toLowerCase()).sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]; }
  function accountBusy(account) { return ['queued', 'running'].includes(account.status) || state.tasks.some(task => (task.accountId === account.id || task.email?.toLowerCase() === account.email?.toLowerCase()) && ['queued', 'running'].includes(task.status)); }
  function selectedAccounts() { return state.accounts.filter(account => state.accountSelected.has(account.id)); }
  function verifiedRotationTask(account) { return state.tasks.filter(task => (task.accountId === account.id || task.email?.toLowerCase() === account.email?.toLowerCase()) && task.operation === 'rotate-mfa' && task.status === 'succeeded' && task.rotationVerified === true).sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0]; }
  function pageTasks() { return processingRecordPage(state.tasks, { accountId: state.logsAccountId, query: state.recordQuery, filter: state.filter, page: state.recordPage, pageSize: state.recordPageSize }).tasks; }
  function updateControls() {
    const connected = state.connected, importing = hasPendingAction('import'), processing = hasPendingAction('account-process') || hasPendingAction('account-delete'), selected = selectedAccounts();
    $('connect-button').disabled = state.connecting || state.actionKeys.size > 0; text('connect-button', state.connecting ? '正在连接…' : connected ? '重新连接' : '连接工作台');
    $('access-token').disabled = state.connecting; $('disconnect-button').disabled = !connected && !state.token;
    $('add-account-button').disabled = !connected || importing; $('accounts-refresh-button').disabled = !connected || !!state.refreshPromise;
    $('open-trash-button').disabled = !connected; text('trash-total',state.trashAccounts.length);
    $('accounts-input').disabled = !connected || importing; $('import-button').disabled = !connected || importing || !$('accounts-input').value.trim(); text('import-button', importing ? '正在保存…' : '保存账户');
    for (const id of ['close-add-account-dialog','cancel-add-account-dialog']) $(id).disabled = importing;
    $('proxy-template').disabled = !connected || hasPendingAction('settings-proxy'); $('proxy-save-button').disabled = !connected || hasPendingAction('settings-proxy') || !$('proxy-template').value.trim();
    for (const id of ['runtime-image','runtime-timeout','runtime-no-sandbox','runtime-http-continuation','runtime-save-button']) $(id).disabled = !connected || hasPendingAction('settings-runtime');
    $('concurrency').disabled = !connected || hasPendingAction('concurrency'); $('concurrency-button').disabled = $('concurrency').disabled;
    $('refresh-button').disabled = !connected || !!state.refreshPromise; $('record-search').disabled = !connected;
    $('retry-failed-button').disabled = !connected || !pageTasks().some(canRetry) || hasPendingAction('retry-failed');
    $('accounts-login-button').disabled = $('mfa-rotate-button').disabled = !connected || processing || !selected.length || selected.some(accountBusy);
    $('mfa-export-button').disabled = !connected || hasPendingAction('mfa-export') || !selected.some(verifiedRotationTask);
    text('accounts-selected-count','已选 ' + selected.length + ' 个账户');
    text('account-settings-status', !connected ? '连接后读取共享代理和运行配置。' : state.settings?.proxyConfigured ? '新任务使用已保存的共享代理和运行配置；在账户行选择所需处理功能。' : '尚未配置共享代理。旧账户可沿用已保存代理；新账户处理前请先到“代理”分类配置一次。');
    const recordPage = processingRecordPage(state.tasks, { accountId: state.logsAccountId, query: state.recordQuery, filter: state.filter, page: state.recordPage, pageSize: state.recordPageSize });
    $('records-prev-button').disabled = !connected || !!state.refreshPromise || recordPage.page <= 0;
    $('records-next-button').disabled = !connected || !!state.refreshPromise || recordPage.page >= recordPage.pageCount - 1;
    const eligible = state.accounts.filter(account => !accountBusy(account));
    $('accounts-select-all').disabled = !connected || !eligible.length || processing;
    $('accounts-select-all').checked = eligible.length > 0 && eligible.every(account => state.accountSelected.has(account.id));
    $('accounts-select-all').indeterminate = eligible.some(account => state.accountSelected.has(account.id)) && !$('accounts-select-all').checked;
  }
  function clearImage() { state.imageGeneration++; if (state.imageURL) URL.revokeObjectURL(state.imageURL); state.imageURL = null; state.imageKey = null; state.imageLoading = false; $('failure-image').removeAttribute('src'); $('evidence-figure').hidden = true; }
  function clearSensitiveInputs() {
    closeDeletePopover(false);
    $('access-token').value = ''; $('accounts-input').value = ''; $('proxy-template').value = ''; $('runtime-no-sandbox').checked = false; resetCredentialForm();
    if ($('add-account-dialog').open) $('add-account-dialog').close(); if ($('credential-dialog').open) $('credential-dialog').close();
    if ($('trash-dialog').open) $('trash-dialog').close(); state.purgeAccountId = null;
  }
  function disconnect(message) {
    state.trashAccounts = [];
    state.sessionGeneration++; state.token = ''; state.connected = false; state.detailGeneration++; state.detail = null; state.selectedTaskId = null; state.selectedAttemptId = 'all'; state.tasks = []; state.accounts = []; state.logs = []; state.logsAfterId = 0; state.logsNextAfterId = 0; state.logsCursors = []; state.logsAccountId = ''; state.recordPage = 0; state.settings = null; state.detailSignature = ''; state.accountSelected.clear();
    clearSensitiveInputs(); clearImage(); text('proxy-saved-summary','连接后读取'); text('runtime-save-status','连接后读取服务端配置。'); setConnection(false,'尚未连接'); renderState(); renderDetail(); text('refresh-status','等待连接'); if (message) showNotice(message);
  }
  function switchTab(name, focus = false) {
    closeDeletePopover(false);
    if (!['accounts','proxy','config','records'].includes(name)) return; state.currentTab = name;
    for (const button of document.querySelectorAll('[data-tab]')) { const selected = button.dataset.tab === name; button.classList.toggle('is-selected',selected); button.setAttribute('aria-selected',String(selected)); button.tabIndex = selected ? 0 : -1; $('panel-' + button.dataset.tab).hidden = !selected; }
    if (focus) $('tab-' + name).focus(); if (name === 'records' && state.connected) refresh({ forceDetail: true, silent: false });
  }
  function applySettings(response, applyRuntime = true) {
    const settings = response?.settings;
    if (!settings || !settings.runtime || typeof settings.proxyConfigured !== 'boolean') throw userError('共享配置格式不正确。','请确认设置接口返回 settings.proxyConfigured 和 runtime。','INVALID_API_RESPONSE');
    state.settings = settings; text('proxy-saved-summary', settings.proxyConfigured ? settings.proxyURLMasked || settings.proxy?.server || '认证信息已安全保存' : '尚未配置');
    if (applyRuntime) { const runtime = settings.runtime; $('runtime-image').value = runtime.image || 'sub2api-oauth-headless:dev-v1'; $('runtime-timeout').value = String((runtime.timeoutMS || 240000) / 1000); $('runtime-no-sandbox').checked = runtime.noSandbox === true; $('runtime-http-continuation').checked = runtime.httpContinuation !== false; text('runtime-save-status','已读取服务端保存的运行配置。'); }
    updateControls();
  }
  async function api(url, options = {}) {
    if (!state.token) throw userError('尚未连接工作台。', '请先输入访问令牌。', 'NOT_CONNECTED');
    const requestToken = state.token, headers = new Headers(options.headers || {}); headers.set('Authorization', 'Bearer ' + requestToken); headers.set('Accept', options.blob ? '*/*' : 'application/json');
    let body; if (options.body !== undefined) { body = JSON.stringify(options.body); headers.set('Content-Type', 'application/json'); }
    let response;
    try { response = await fetch(url, { method: options.method || 'GET', headers, body, credentials: 'same-origin', cache: 'no-store', redirect: 'error' }); }
    catch { throw normalizeError(null); }
    if (requestToken !== state.token) throw userError('连接已切换，本次响应已丢弃。', '请重新查看当前连接下的记录。', 'CONNECTION_CHANGED');
    if (!response.ok) {
      let json; try { json = await response.json(); } catch { json = null; }
      const error = normalizeError(json, response.status); error.httpStatus = response.status;
      if (response.status === 401) { disconnect(); setConnection(false, '认证已失效', true); }
      throw error;
    }
    if (options.blob) return response;
    let json; try { json = await response.json(); } catch { throw userError('服务返回的 JSON 无法读取。', '请检查工作台服务版本后刷新。', 'INVALID_API_RESPONSE'); }
    return json;
  }
  async function refresh({ forceDetail = false, silent = true } = {}) {
    if (!state.connected) return; if (state.refreshPromise) return state.refreshPromise;
    const session = state.sessionGeneration;
    state.refreshPromise = (async () => {
      try {
        const withDetail = state.currentTab === 'records' || forceDetail;
        const snapshot = await api('/api/state');
        if (session !== state.sessionGeneration || !state.connected) return;
        if (!Array.isArray(snapshot.tasks) || !Array.isArray(snapshot.accounts)) throw userError('账户或持久化日志格式不正确。','请确认前后端接口版本一致。','INVALID_API_RESPONSE');
        state.tasks = snapshot.tasks; state.accounts = snapshot.accounts; state.scheduler = snapshot.scheduler || {}; if (Array.isArray(snapshot.stages) && snapshot.stages.length) state.stages = snapshot.stages;
        state.trashAccounts = Array.isArray(snapshot.trashAccounts) ? snapshot.trashAccounts : [];
        if (snapshot.settings) { state.settings = snapshot.settings; text('proxy-saved-summary', snapshot.settings.proxyConfigured ? snapshot.settings.proxyURLMasked || '认证信息已安全保存' : '尚未配置'); }
        for (const id of state.accountSelected) if (!accountById(id)) state.accountSelected.delete(id);
        if (state.selectedTaskId && !taskById(state.selectedTaskId)) { state.selectedTaskId = null; state.detail = null; state.selectedAttemptId = 'all'; clearImage(); }
        if (!state.selectedTaskId && withDetail) { const first = pageTasks()[0]; if (first) { state.selectedTaskId = first.id; state.selectedAttemptId = 'all'; state.followCurrent = true; forceDetail = true; } }
        renderState(); if (withDetail && state.selectedTaskId) await loadDetail(state.selectedTaskId,forceDetail); else if (!state.selectedTaskId) renderDetail();
        state.pollFailures = 0; state.lastRefresh = Date.now(); text('refresh-status','每 2 秒同步 · ' + formatTime(state.lastRefresh,true));
      } catch (e) { if (session !== state.sessionGeneration) return; state.pollFailures++; text('refresh-status','同步失败，保留上次记录'); if (!silent || state.pollFailures === 1) showError(e); }
    })();
    updateControls(); try { await state.refreshPromise; } finally { state.refreshPromise = null; updateControls(); }
  }
  async function loadDetail(taskId, force = false) {
    const generation = ++state.detailGeneration, session = state.sessionGeneration, cached = !force && state.detail?.task?.id === taskId ? state.detail.events : [], allEvents = Array.isArray(cached) ? [...cached] : [], limit = 1000; let afterId = allEvents.at(-1)?.id || 0, detail = null;
    for (let page = 0; page < 10000; page++) {
      const query = new URLSearchParams({ afterId: String(afterId), limit: String(limit) });
      const chunk = await api('/api/tasks/' + encodeURIComponent(taskId) + '?' + query);
      if (generation !== state.detailGeneration || session !== state.sessionGeneration || state.selectedTaskId !== taskId || !state.connected) return;
      if (!detail) detail = chunk;
      if (!chunk || !Array.isArray(chunk.events)) throw userError('尝试详情格式不正确。', '请刷新记录后重选账号。', 'INVALID_API_RESPONSE');
      allEvents.push(...chunk.events);
      const next = Number.isSafeInteger(chunk.nextAfterId) ? chunk.nextAfterId : afterId;
      if (!chunk.hasMore) break;
      if (next <= afterId) throw userError('处理日志游标没有前进。', '请刷新记录；本次详情未标记为完整。', 'INVALID_API_RESPONSE');
      afterId = next;
      if (page === 9999) throw userError('处理日志页数超过上限。', '请缩小任务规模后重试。', 'BATCH_LIMIT_EXCEEDED');
    }
    detail.events = allEvents;
    if (generation !== state.detailGeneration || state.selectedTaskId !== taskId || !state.connected) return;
    if (!detail.task || detail.task.id !== taskId || !Array.isArray(detail.attempts) || !Array.isArray(detail.events)) throw userError('尝试详情格式不正确。', '请刷新记录后重选账号。', 'INVALID_API_RESPONSE');
    state.detail = detail;
    if (state.followCurrent && state.selectedAttemptId !== 'all') state.selectedAttemptId = 'all';
    if (state.selectedAttemptId !== 'all' && !detail.attempts.some(attempt => attempt.id === state.selectedAttemptId)) state.selectedAttemptId = 'all';
    const signature = JSON.stringify([taskId, state.selectedAttemptId, detail]);
    if (force || signature !== state.detailSignature) { state.detailSignature = signature; renderDetail(); }
    else updateAttemptDuration();
  }
  function rowAction(label, action, id, disabled = false, account = false) {
    const button = element('button','text-button',label); button.type = 'button'; button.dataset[account ? 'accountAction' : 'taskAction'] = action; button.dataset[account ? 'accountId' : 'taskId'] = id; button.dataset.focusKey = action + '-' + id; button.disabled = disabled; return button;
  }
  function restoreFocus(body, focused) { if (focused) for (const node of body.querySelectorAll('[data-focus-key]')) if (node.dataset.focusKey === focused) { node.focus({ preventScroll: true }); break; } }
  function renderAccounts() {
    const body = $('accounts-body'), focused = document.activeElement?.dataset?.focusKey; body.replaceChildren();
    for (const account of state.accounts) {
      const row = element('tr'); row.dataset.accountId = account.id;
      const checkCell = element('td'), checkbox = element('input','account-row-select'); checkbox.type = 'checkbox'; checkbox.dataset.accountId = account.id; checkbox.dataset.focusKey = 'check-' + account.id; checkbox.checked = state.accountSelected.has(account.id); checkbox.disabled = !state.connected || accountBusy(account) || hasPendingAction('account-process'); checkbox.setAttribute('aria-label','选择 ' + account.email); checkCell.append(checkbox);
      const emailCell = element('td'); emailCell.append(element('span','account-email',account.email),element('span','account-time','添加于 ' + formatTime(account.createdAt)));
      const task = accountTask(account), statusCell = element('td'); statusCell.append(task ? statusBadge(task.status) : element('span','account-idle','尚未处理')); if (task) statusCell.append(element('span','account-time',task.operation === 'rotate-mfa' ? '身份验证器换绑' : 'OAuth 恢复'));
      const mfaCell = element('td'), verified = verifiedRotationTask(account); mfaCell.append(element('span',verified ? 'rotation-saved' : 'account-idle',verified ? '新密钥已安全保存' : '未有已确认换绑记录'));
      const actionCell = element('td'), actions = element('div','row-actions'), busy = !state.connected || accountBusy(account) || hasPendingAction('account-process') || hasPendingAction('account-delete');
      actions.append(rowAction('OAuth 恢复','login',account.id,busy,true),rowAction('换绑验证器','rotate-mfa',account.id,busy,true),rowAction('处理记录','records',account.id,!task,true));
      const remove = rowAction('删除','delete',account.id,busy,true); remove.classList.add('text-danger'); remove.setAttribute('aria-label','删除账户 ' + account.email); remove.setAttribute('aria-haspopup','dialog'); remove.setAttribute('aria-controls','delete-account-popover'); remove.setAttribute('aria-expanded',String(state.deleteAccountId === account.id)); if (accountBusy(account)) remove.title = '请先取消任务并等待处理结束'; actions.append(remove);
      actionCell.append(actions); row.append(checkCell,emailCell,statusCell,mfaCell,actionCell); body.append(row);
    }
    $('accounts-empty').hidden = state.accounts.length > 0; text('account-total',state.accounts.length); text('accounts-visible-count',state.accounts.length + ' 个账户'); restoreFocus(body,focused);
    positionDeletePopover();
  }
  function deleteTrigger(id) { return [...$('accounts-body').querySelectorAll('[data-account-action="delete"]')].find(button => button.dataset.accountId === id); }
  function closeDeletePopover(restore = true) {
    const id = state.deleteAccountId, popover = $('delete-account-popover'); state.deleteAccountId = null;
    if (popover.matches(':popover-open')) popover.hidePopover();
    const trigger = deleteTrigger(id); if (trigger) { trigger.setAttribute('aria-expanded','false'); if (restore) trigger.focus({ preventScroll: true }); }
  }
  function positionDeletePopover() {
    const popover = $('delete-account-popover'); if (!popover.matches(':popover-open')) return;
    const trigger = deleteTrigger(state.deleteAccountId), account = accountById(state.deleteAccountId);
    if (!trigger || !account || accountBusy(account) || state.currentTab !== 'accounts') { closeDeletePopover(false); return; }
    const rect = trigger.getBoundingClientRect(), width = popover.offsetWidth, height = popover.offsetHeight;
    if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) { closeDeletePopover(false); return; }
    popover.style.left = Math.max(12,Math.min(rect.right - width,window.innerWidth - width - 12)) + 'px';
    popover.style.top = Math.max(12,Math.min(rect.bottom + height + 8 <= window.innerHeight - 12 ? rect.bottom + 8 : rect.top - height - 8,window.innerHeight - height - 12)) + 'px';
  }
  function openDeletePopover(id) {
    const account = accountById(id); if (!state.connected || !account || accountBusy(account) || hasPendingAction('account-delete')) return;
    closeDeletePopover(false); state.deleteAccountId = id; text('delete-account-email',account.email);
    $('delete-account-confirm').disabled = false; $('delete-account-confirm').textContent = '移入回收站'; $('delete-account-cancel').disabled = false;
    $('delete-account-popover').showPopover(); deleteTrigger(id)?.setAttribute('aria-expanded','true'); positionDeletePopover(); $('delete-account-cancel').focus({ preventScroll: true });
  }
  async function deleteAccount() {
    const id = state.deleteAccountId, account = accountById(id); if (!account || accountBusy(account) || hasPendingAction('account-delete')) return;
    await action('account-delete',async () => {
      $('delete-account-confirm').disabled = true; $('delete-account-confirm').textContent = '正在移入…';
      try {
        // Let any pre-delete snapshot finish before clearing local history.
        if (state.refreshPromise) await state.refreshPromise;
        const response = await api('/api/accounts/' + encodeURIComponent(id),{ method: 'DELETE' });
        if (response.deleted?.id !== id) throw userError('删除响应格式不正确。','请刷新列表确认账户状态。','INVALID_API_RESPONSE');
        state.accountSelected.delete(id); state.accounts = state.accounts.filter(item => item.id !== id);
        const removedTaskIds = new Set(state.tasks.filter(task => task.accountId === id || task.email.toLowerCase() === account.email.toLowerCase()).map(task => task.id));
        state.tasks = state.tasks.filter(task => !removedTaskIds.has(task.id)); state.logs = state.logs.filter(log => log.accountId !== id && !removedTaskIds.has(log.taskId));
        if (state.logsAccountId === id) state.logsAccountId = ''; state.logsAfterId = 0; state.logsCursors = []; state.recordPage = 0;
        if (removedTaskIds.has(state.selectedTaskId)) { state.detailGeneration++; state.selectedTaskId = null; state.selectedAttemptId = 'all'; state.detail = null; state.detailSignature = ''; clearImage(); }
        closeDeletePopover(false); $('add-account-button').focus({ preventScroll: true });
        showNotice('账户及历史日志已移入回收站，可在“回收站”中恢复。','success');
      } finally { $('delete-account-confirm').disabled = false; $('delete-account-confirm').textContent = '移入回收站'; }
    });
  }
  function renderTrash() {
    const list = $('trash-list'), focused = document.activeElement?.dataset?.focusKey; list.replaceChildren();
    const pending = hasPendingAction('trash-mutate');
    for (const account of state.trashAccounts) {
      const row = element('div','trash-row'), info = element('div','trash-info');
      info.append(element('strong','account-email',account.email),element('span','account-time','移入于 ' + formatTime(account.deletedAt)));
      const actions = element('div','row-actions');
      for (const [label,kind] of [['恢复','restore'],['永久删除','purge']]) { const button = element('button','button button-small ' + (kind === 'purge' ? 'button-danger' : 'button-secondary'),label); button.type = 'button'; button.dataset.trashAction = kind; button.dataset.accountId = account.id; button.dataset.focusKey = 'trash-' + kind + '-' + account.id; button.disabled = pending || !state.connected; actions.append(button); }
      row.append(info,actions);
      if (state.purgeAccountId === account.id) {
        const confirmation = element('div','trash-purge-confirm'); confirmation.setAttribute('role','group'); confirmation.setAttribute('aria-label','永久删除确认'); confirmation.append(element('p','','永久删除此账户及所有日志、任务文件？此操作无法撤销。'));
        for (const [label,kind] of [['取消','cancel-purge'],['确认永久删除','confirm-purge']]) { const button = element('button','button button-small ' + (kind === 'confirm-purge' ? 'button-danger' : 'button-secondary'),label); button.type = 'button'; button.dataset.trashAction = kind; button.dataset.accountId = account.id; button.dataset.focusKey = 'trash-' + kind + '-' + account.id; button.disabled = pending; confirmation.append(button); }
        row.append(confirmation);
      }
      list.append(row);
    }
    if (!state.trashAccounts.some(account => account.id === state.purgeAccountId)) state.purgeAccountId = null;
    $('trash-empty').hidden = state.trashAccounts.length > 0; text('trash-dialog-total',state.trashAccounts.length); restoreFocus(list,focused);
  }
  async function mutateTrash(id, kind) {
    if (!state.trashAccounts.some(account => account.id === id)) return;
    await action('trash-mutate',async () => {
      if (state.refreshPromise) await state.refreshPromise;
      await api('/api/trash/' + encodeURIComponent(id) + (kind === 'restore' ? '/restore' : ''),{ method: kind === 'restore' ? 'POST' : 'DELETE', ...(kind === 'restore' ? {body:{}} : {}) });
      state.trashAccounts = state.trashAccounts.filter(account => account.id !== id); state.purgeAccountId = null;
      state.logsAfterId = 0; state.logsCursors = []; showNotice(kind === 'restore' ? '账户及历史日志已恢复，未启动任何任务。' : '账户已永久删除，相关日志和本地任务文件已清理。','success');
      $('close-trash-dialog').focus();
    });
  }
  function renderState() {
    renderTrash();
    const recordPage = processingRecordPage(state.tasks, { accountId: state.logsAccountId, query: state.recordQuery, filter: state.filter, page: state.recordPage, pageSize: state.recordPageSize });
    const counts = recordPage.counts;
    for (const name of Object.keys(counts)) text('stat-' + name,counts[name]);
    for (const button of document.querySelectorAll('[data-filter]')) { const selected = button.dataset.filter === state.filter; button.classList.toggle('is-selected',selected); button.setAttribute('aria-pressed',String(selected)); }
    const scheduler = state.scheduler, running = Number(scheduler.activeCount) || 0, concurrency = Number(scheduler.concurrency) || 2;
    text('scheduler-status', state.connected ? (scheduler.running === false ? '调度器已停止，队列等待恢复' : '正在处理 ' + running + ' 个 / 上限 ' + concurrency + ' 个') : '连接后显示调度状态');
    if (document.activeElement !== $('concurrency')) $('concurrency').value = String(concurrency);
    const max = Math.min(8,Number(scheduler.maxConcurrency) || 8); for (const option of $('concurrency').options) option.disabled = Number(option.value) > max;
    const body = $('tasks-body'), focused = document.activeElement?.dataset?.focusKey; body.replaceChildren();
    for (const task of recordPage.tasks) {
      const row = element('tr',task.id === state.selectedTaskId ? 'is-selected' : ''); row.dataset.taskId = task.id;
      const timeCell = element('td','log-time',formatTime(task.createdAt,true)), accountCell = element('td'), select = rowAction(task.email || '未知账户','select',task.id); select.className = 'account-select'; select.dataset.attemptId = 'all'; select.dataset.focusKey = 'task-' + task.id;
      accountCell.append(select,element('span','account-time',task.operation === 'rotate-mfa' ? '身份验证器换绑' : 'OAuth 恢复'));
      const statusCell = element('td'); statusCell.append(statusBadge(task.status),element('p','table-stage',stageName(task.stage)));
      const attemptCell = element('td','attempt-column',(Number(task.attemptCount) || 0) + ' 次尝试');
      const actionCell = element('td'), detail = rowAction('查看详情','select',task.id); detail.dataset.attemptId = 'all'; detail.dataset.focusKey = 'task-detail-' + task.id; actionCell.append(detail);
      row.append(timeCell,accountCell,statusCell,attemptCell,actionCell); body.append(row);
    }
    $('queue-empty').hidden = recordPage.tasks.length > 0; text('queue-empty-title',recordPage.total ? '当前筛选没有处理任务' : state.connected ? '尚无处理任务' : '连接后查看处理记录');
    text('queue-empty-text',recordPage.total ? '调整邮箱关键词或状态筛选。' : '在账户列表选择处理功能后，这里显示持久化的处理任务。');
    text('queue-count',recordPage.total + ' 个任务'); text('queue-visible-count','本页显示 ' + recordPage.tasks.length + ' / ' + recordPage.total + ' 个处理任务'); text('records-page-label','第 ' + (recordPage.page + 1) + ' / ' + recordPage.pageCount + ' 页');
    text('records-account-filter',state.logsAccountId ? '当前账户：' + (accountById(state.logsAccountId)?.email || '已选账户') : '全部账户'); $('records-clear-filter').hidden = !state.logsAccountId;
    restoreFocus(body,focused); renderAccounts(); updateControls();
  }
  function selectedAttempt() { return state.detail?.attempts?.find(attempt => attempt.id === state.selectedAttemptId) || null; }
  function updateAttemptDuration() { const attempt = selectedAttempt() || (state.selectedAttemptId === 'all' ? state.detail?.attempts?.at(-1) : null); const started = Date.parse(attempt?.startedAt), finished = attempt?.finishedAt ? Date.parse(attempt.finishedAt) : ['running'].includes(attempt?.status) ? Date.now() : NaN; text('attempt-duration', formatDuration(finished - started)); }
  function renderTimeline(attempt, events) {
    const parent = $('stage-timeline'); parent.replaceChildren(); const rows = conciseStepEvents(events, { taskId: state.selectedTaskId, attemptId: state.selectedAttemptId === 'all' ? null : state.selectedAttemptId });
    for (const event of rows) {
      const actualState = event.state === 'failed' ? 'failed' : 'succeeded', item = element('li', 'stage-item state-' + actualState), title = element('div', 'stage-title-row');
      title.append(element('span', 'stage-title', stageName(event.stage)), element('span', 'stage-state', actualState === 'failed' ? '失败' : '成功'));
      if (event.attemptId) title.append(element('span', 'stage-attempt', '第 ' + (state.detail?.attempts?.find(item => item.id === event.attemptId)?.number || '?') + ' 次'));
      item.append(title);
      const line = element('div', 'stage-observation'), time = element('time', '', formatTime(event.at, true)); if (typeof event.at === 'string') time.dateTime = event.at; line.append(time);
      if (event.state === 'failed') line.append(element('p', 'stage-failure-reason', '失败原因：' + (event.failureReason || event.errorCode || '该环节失败。')));
      if (event.submitted && typeof event.submitted === 'object') { const snapshot = element('div','submitted-snapshot'), caption = element('span','submitted-label','提交数据'), data = element('pre','submitted-data'); data.textContent = JSON.stringify(safeSubmitted(event.submitted),null,2); snapshot.append(caption,data); line.append(snapshot); }
      if (event.submittedData && typeof event.submittedData === 'object') { const data = element('pre','submitted-data'); data.textContent = JSON.stringify(safeSubmitted(event.submittedData),null,2); line.append(element('span','submitted-label','提交明细'),data); }
      if (event.diagnostics && typeof event.diagnostics === 'object') { const data = element('pre','submitted-data'); data.textContent = JSON.stringify(safeSubmitted(event.diagnostics),null,2); line.append(element('span','submitted-label','诊断信息'),data); }
      item.append(line); parent.append(item);
    }
    text('timeline-count', rows.length ? rows.length + ' 个环节结果' : attempt ? '尚未收到环节最终结果' : '尚无尝试记录');
  }
  function renderDetail() {
    const detail = state.detail, task = detail?.task;
    const valid = !!task && task.id === state.selectedTaskId; $('detail-empty').hidden = valid; $('task-detail').hidden = !valid;
    if (!valid) { clearImage(); return; }
    const attempt = state.selectedAttemptId === 'all' ? null : selectedAttempt(), metaAttempt = attempt || detail.attempts?.find(item => item.id === task.currentAttemptId) || detail.attempts?.at(-1) || null, status = attempt?.status || task.status, current = !attempt || attempt.id === task.currentAttemptId;
    text('detail-email', task.email); text('detail-operation', task.operation === 'rotate-mfa' ? '身份验证器换绑' + (task.rotationVerified ? ' · 新密钥已安全保存' : '') : 'OAuth 恢复'); $('detail-status').replaceWith(Object.assign(statusBadge(status), { id: 'detail-status' }));
    const picker = $('attempt-select'); picker.replaceChildren();
    if (!detail.attempts.length) { const option = element('option', '', '尚未开始首次尝试'); option.value = ''; picker.append(option); picker.disabled = true; }
    else { picker.disabled = false; const all = element('option', '', '全部尝试 · 全部环节结果'); all.value = 'all'; picker.append(all); for (const a of [...detail.attempts].sort((x, y) => Number(y.number) - Number(x.number))) { const option = element('option', '', '第 ' + a.number + ' 次 · ' + (STATUS[a.status] || a.status) + (a.id === task.currentAttemptId ? '（当前）' : '')); option.value = a.id; picker.append(option); } picker.value = state.selectedAttemptId === 'all' ? 'all' : state.selectedAttemptId || 'all'; }
    text('attempt-start', formatTime(metaAttempt?.startedAt)); updateAttemptDuration();
    const stage = attempt?.stage || (current ? task.stage : ''), percent = safePercent(attempt?.percent ?? (current ? task.percent : 0), status); text('current-stage-label', stageName(stage)); text('current-percent', percent + '%'); $('detail-progress').value = percent;
    const error = attempt?.error || (current ? task.lastError : null), failed = ['failed', 'interrupted', 'cancelled'].includes(status);
    $('failure-panel').hidden = !failed;
    if (failed) { const normalized = error ? normalizeError(error) : { messageZh: attempt?.errorCode ? '该次尝试失败，错误代码：' + attempt.errorCode : '该次尝试未能完成。', adviceZh: '请查看自动化步骤结果和提交数据；如果服务未提供详细解释，请检查服务版本。', retryable: false }; text('failure-reason', normalized.messageZh); text('failure-advice', normalized.adviceZh); text('retry-guidance', normalized.retryable ? '可显式重试。每次重试创建新尝试，不覆盖这条失败记录。' : '不要用相同错误凭据盲目重试。请检查并修改凭据或配置后创建新尝试。'); }
    const busy = hasPendingAction('task-' + task.id), attemptsExhausted = Number(task.attemptCount || 0) >= 5; $('detail-retry-button').disabled = !state.connected || !canRetry(task) || busy; $('edit-credential-button').disabled = !state.connected || !TERMINAL_RETRY.has(task.status) || attemptsExhausted || busy; $('detail-cancel-button').disabled = !state.connected || !['running', 'queued'].includes(task.status) || busy; $('download-button').disabled = !state.connected || task.status !== 'succeeded' || (task.resultAvailable !== true || task.operation === 'rotate-mfa') || hasPendingAction('download-' + task.id);
    renderTimeline(attempt, taskLogEvents(detail.events, { taskId: task.id, attemptId: state.selectedAttemptId === 'all' ? null : state.selectedAttemptId })); renderEvidence(task, attempt);
  }
  function renderEvidence(task, attempt) {
    const evidence = attempt?.failureEvidence, key = task.id + ':' + (attempt?.id || 'none') + ':' + (evidence?.sha256 || evidence?.filename || 'none');
    if (key !== state.imageKey) { clearImage(); state.imageKey = key; }
    const eligible = screenshotEligible(evidence) && ['failed', 'interrupted', 'cancelled'].includes(attempt?.status), loading = state.imageLoading;
    $('evidence-load-button').disabled = !state.connected || !eligible || loading; text('evidence-load-button', loading ? '加载中…' : state.imageURL ? '重新加载' : '加载截图');
    if (!attempt) text('evidence-description', '任务尚未开始，没有失败现场。');
    else if (!['failed', 'interrupted', 'cancelled'].includes(attempt.status)) text('evidence-description', '此尝试尚未失败，不展示失败截图。');
    else if (!eligible) text('evidence-description', evidenceReason(evidence));
    else { text('evidence-description', '仅加载第 ' + attempt.number + ' 次尝试的脱敏现场，不混用其他尝试的图片。'); text('evidence-caption', formatTime(evidence.capturedAt) + ' · ' + stageName(evidence.stage) + ' · 已遮盖敏感内容'); }
  }
  async function loadEvidence() {
    const task = state.detail?.task, attempt = selectedAttempt(), evidence = attempt?.failureEvidence;
    if (!task || !attempt || !screenshotEligible(evidence) || !['failed', 'interrupted', 'cancelled'].includes(attempt.status) || state.imageLoading) return;
    const key = state.imageKey, generation = ++state.imageGeneration; state.imageLoading = true; $('evidence-load-button').disabled = true; text('evidence-load-button', '加载中…');
    try { const response = await api('/api/tasks/' + encodeURIComponent(task.id) + '/attempts/' + encodeURIComponent(attempt.id) + '/screenshot', { blob: true }); const type = response.headers.get('content-type') || ''; if (!/^image\/png(?:;|$)/i.test(type)) throw userError('服务返回的截图格式不正确。', '只展示服务端确认脱敏的 PNG，已拒绝本次内容。', 'INVALID_SCREENSHOT'); const blob = await response.blob(); if (blob.size > 10 * 1024 * 1024) throw userError('截图超过安全展示大小。', '请查看阶段记录或服务端脱敏诊断。', 'SCREENSHOT_TOO_LARGE'); if (generation !== state.imageGeneration || key !== state.imageKey) return; if (state.imageURL) URL.revokeObjectURL(state.imageURL); state.imageURL = URL.createObjectURL(blob); $('failure-image').src = state.imageURL; $('evidence-figure').hidden = false; }
    catch (e) { if (generation === state.imageGeneration) { const error = normalizeError(e); text('evidence-description', error.messageZh + ' ' + error.adviceZh); showError(error); } }
    finally { if (generation === state.imageGeneration) { state.imageLoading = false; $('evidence-load-button').disabled = !state.connected || !screenshotEligible(selectedAttempt()?.failureEvidence); text('evidence-load-button', state.imageURL ? '重新加载' : '加载截图'); } }
  }
  async function action(key, work) { if (!state.connected || hasPendingAction(key)) return; state.actionKeys.add(key); updateControls(); renderState(); renderDetail(); try { await work(); await refresh({ forceDetail: true }); } catch (e) { showError(e); } finally { state.actionKeys.delete(key); updateControls(); renderState(); renderDetail(); } }
  async function selectTask(id, attemptId = 'all') { if (!taskById(id)) return; state.selectedTaskId = id; state.selectedAttemptId = attemptId || 'all'; state.followCurrent = state.selectedAttemptId === 'all'; state.detail = null; state.detailSignature = ''; clearImage(); renderState(); renderDetail(); try { await loadDetail(id, true); } catch (e) { showError(e); } }
  async function retryTask(id) { const task = taskById(id); if (!canRetry(task)) { if (task?.lastError?.retryable === false) showNotice('这次错误不建议原值重试。请先修改凭据或配置。', 'info'); return; } if (!window.confirm('为“' + task.email + '”创建一次新尝试？旧尝试记录会保留。')) return; await action('task-' + id, async () => { await api('/api/tasks/' + encodeURIComponent(id) + '/retry', { method: 'POST', body: {} }); state.followCurrent = true; showNotice('已创建重试任务，旧尝试记录已保留。', 'success'); }); }
  async function cancelTask(id) { const task = taskById(id); if (!task || !['queued', 'running'].includes(task.status)) return; if (!window.confirm('取消“' + task.email + '”的当前处理？已经产生的尝试记录仍会保留。')) return; await action('task-' + id, async () => { await api('/api/tasks/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} }); showNotice('已提交取消，正在等待自有容器清理。', 'info'); }); }
  function resetCredentialForm() { const form = $('credential-form'); form.reset(); delete form.dataset.taskId; }
  function closeCredentialDialog() { $('credential-dialog').close(); resetCredentialForm(); }
  function editCredentials(id) { const task = taskById(id); if (!task || !TERMINAL_RETRY.has(task.status)) return; resetCredentialForm(); $('credential-form').dataset.taskId = id; $('retry-email').value = task.email; $('credential-dialog').showModal(); $('retry-password').focus(); }
  async function downloadTask(id) {
    const task = taskById(id); if (!task || task.status !== 'succeeded' || !task.resultAvailable) return;
    if (!window.confirm('下载文件包含访问令牌和刷新令牌，请只保存到可信位置，不要公开分享。\n\n确认下载“' + task.email + '”的账号 JSON？')) return;
    await action('download-' + id, async () => { const response = await api('/api/tasks/' + encodeURIComponent(id) + '/download', { blob: true }); const blob = await response.blob(); if (blob.size > 8 * 1024 * 1024) throw userError('导出文件超过预期大小。', '已停止下载，请检查服务端记录。', 'ARTIFACT_TOO_LARGE'); const url = URL.createObjectURL(blob), link = element('a'); link.href = url; link.download = (task.email || 'account').replace(/[^a-zA-Z0-9@._+-]/g, '_').slice(0, 150) + '.json'; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); showNotice('下载已交给浏览器。请妥善保管含令牌的 JSON。', 'success'); });
  }
  async function processAccounts(operation, ids = [...state.accountSelected]) {
    const accounts = ids.map(accountById).filter(Boolean);
    if (!accounts.length || accounts.some(accountBusy)) { showNotice('请先选择没有运行中任务的已保存账户。','error'); return; }
    if (!window.confirm('为 ' + accounts.length + ' 个已保存账户' + (operation === 'rotate-mfa' ? '换绑身份验证器？新密钥确认后才安全保存，原处理记录保留。' : '启动 OAuth 恢复？每个任务使用独立容器，原记录保留。'))) return;
    await action('account-process', async () => {
      const result = await api('/api/accounts/run',{ method: 'POST', body: { accountIds: accounts.map(account => account.id), operation } });
      state.accountSelected.clear(); state.logsAccountId = ''; state.recordQuery = ''; state.recordPage = 0; $('record-search').value = ''; state.logsAfterId = 0; state.logsCursors = [];
      if (result.tasks?.[0]?.id) { state.selectedTaskId = result.tasks[0].id; state.followCurrent = true; state.detailSignature = ''; }
      switchTab('records'); showNotice('已创建 ' + (result.tasks?.length || accounts.length) + ' 个处理任务，步骤日志将持久化到服务端。','success');
    });
  }
  async function exportMFA() {
    const ids = [...new Set(selectedAccounts().map(verifiedRotationTask).filter(Boolean).map(task => task.id))]; if (!ids.length) return;
    if (!window.confirm('导出选中账户已确认换绑的密码和新 TOTP 密钥？文件含敏感凭据，请只保存到可信位置。')) return;
    await action('mfa-export', async () => {
      const response = await api('/api/mfa/export',{ method: 'POST', body: { taskIds: ids }, blob: true }), blob = await response.blob();
      if (blob.size > 8 * 1024 * 1024) throw userError('导出文件超过预期大小。','已停止下载，请检查服务端记录。','ARTIFACT_TOO_LARGE');
      const url = URL.createObjectURL(blob), link = element('a'); link.href = url; link.download = 'mfa-accounts.txt'; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url),2000); showNotice('已导出确认后的新密钥，请立即移入安全存储。处理日志也包含明文提交数据。','success');
    });
  }
  function closeAddDialog() { if (hasPendingAction('import')) return; $('add-account-dialog').close(); $('accounts-input').value = ''; text('import-count','未输入账户'); updateControls(); }
  async function changeRecordPage(delta) {
    if (state.refreshPromise) return;
    const page = processingRecordPage(state.tasks, { accountId: state.logsAccountId, query: state.recordQuery, filter: state.filter, page: state.recordPage, pageSize: state.recordPageSize });
    state.recordPage = Math.max(0, Math.min(page.page + delta, page.pageCount - 1)); renderState();
  }
  $('connect-form').addEventListener('submit', async event => {
    event.preventDefault(); if (state.connecting || state.actionKeys.size) return;
    const token = $('access-token').value.trim(); if (!token || /[\r\n\x00]/.test(token)) { showNotice('请输入不含换行的工作台访问令牌。','error'); return; }
    disconnect(); state.connecting = true; state.token = token; const session = ++state.sessionGeneration; updateControls();
    try {
      const snapshot = await api('/api/state');
      if (session !== state.sessionGeneration) return;
      if (!Array.isArray(snapshot.tasks)) throw userError('服务响应不是预期工作台格式。','请检查本地服务版本。','INVALID_API_RESPONSE');
      state.tasks = snapshot.tasks; state.scheduler = snapshot.scheduler || {}; state.stages = snapshot.stages || FALLBACK_STAGES;
      applySettings(snapshot.settings ? { settings: snapshot.settings } : await api('/api/settings')); setConnection(true,'已连接本地服务'); state.pollFailures = 0;
      showNotice('已连接。账户、共享代理、运行配置与持久化处理记录已分开管理。','success'); await refresh({ forceDetail: true, silent: false });
    } catch (e) { if (session === state.sessionGeneration) { disconnect(); setConnection(false,'连接失败',true); showError(e); } }
    finally { state.connecting = false; updateControls(); }
  });
  $('disconnect-button').addEventListener('click',() => disconnect('本页令牌与秘密输入已清除。服务端任务和持久化记录仍保留。'));
  $('dismiss-notice').addEventListener('click',() => { $('notice').hidden = true; });
  for (const tab of document.querySelectorAll('[data-tab]')) {
    tab.addEventListener('click',() => switchTab(tab.dataset.tab));
    tab.addEventListener('keydown',event => { const tabs = [...document.querySelectorAll('[data-tab]')], index = tabs.indexOf(tab); let next; if (event.key === 'ArrowRight') next = (index + 1) % tabs.length; else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length; else if (event.key === 'Home') next = 0; else if (event.key === 'End') next = tabs.length - 1; if (next !== undefined) { event.preventDefault(); switchTab(tabs[next].dataset.tab,true); } });
  }
  $('add-account-button').addEventListener('click',() => { if (!state.connected) return; $('accounts-input').value = ''; text('import-count','未输入账户'); $('add-account-dialog').showModal(); updateControls(); $('accounts-input').focus(); });
  $('close-add-account-dialog').addEventListener('click',closeAddDialog); $('cancel-add-account-dialog').addEventListener('click',closeAddDialog);
  $('add-account-dialog').addEventListener('cancel',event => { if (hasPendingAction('import')) event.preventDefault(); else { $('accounts-input').value = ''; text('import-count','未输入账户'); updateControls(); } });
  $('accounts-input').addEventListener('input',() => { const count = $('accounts-input').value.split(/\r?\n/).filter(line => line.trim()).length; text('import-count',count ? count + ' 行待保存' : '未输入账户'); updateControls(); });
  $('import-form').addEventListener('submit',async event => {
    event.preventDefault(); let accounts; try { accounts = parseAccountLines($('accounts-input').value); } catch (e) { showError(e); return; }
    await action('import',async () => {
      try { const result = await api('/api/accounts/import',{ method: 'POST', body: { accounts } }); $('accounts-input').value = ''; $('add-account-dialog').close(); text('import-count','输入已清空'); showNotice('已保存 ' + (result.accounts?.length || accounts.length) + ' 个账户；请选择账户行的处理功能启动任务。','success'); }
      finally { for (const account of accounts) { account.password = ''; account.totpSecret = ''; } }
    });
  });
  $('proxy-template').addEventListener('input',updateControls);
  $('proxy-form').addEventListener('submit',async event => {
    event.preventDefault(); const proxyURL = $('proxy-template').value.trim(); try { proxyForEmail(proxyURL,'proxy-check@example.invalid'); } catch (e) { showError(e); return; }
    await action('settings-proxy',async () => { const response = await api('/api/settings',{ method: 'PUT', body: { proxyURL } }); applySettings(response,false); $('proxy-template').value = ''; showNotice('共享代理已保存，后续新任务统一使用；认证密码不回填。','success'); });
  });
  $('runtime-form').addEventListener('submit',async event => {
    event.preventDefault(); let runtime;
    try { runtime = buildRuntimeConfig({ image: $('runtime-image').value, timeoutSeconds: $('runtime-timeout').value, noSandbox: $('runtime-no-sandbox').checked, httpContinuation: $('runtime-http-continuation').checked }); } catch (e) { showError(e); return; }
    if (runtime.noSandbox && state.settings?.runtime?.noSandbox !== true && !window.confirm('确认允许禁用浏览器沙盒？只应在已确认容器沙盒权限受限时启用，不会自动修改 Docker 宿主配置。')) return;
    await action('settings-runtime',async () => { const response = await api('/api/settings',{ method: 'PUT', body: { runtime } }); applySettings(response); text('runtime-save-status','已保存；对新任务生效，普通重试沿用原配置。'); showNotice('运行配置已持久化保存。','success'); });
  });
  $('accounts-refresh-button').addEventListener('click',() => refresh({ silent: false })); $('refresh-button').addEventListener('click',() => refresh({ forceDetail: true, silent: false }));
  $('accounts-login-button').addEventListener('click',() => processAccounts('login')); $('mfa-rotate-button').addEventListener('click',() => processAccounts('rotate-mfa')); $('mfa-export-button').addEventListener('click',exportMFA);
  $('accounts-select-all').addEventListener('change',() => { const checked = $('accounts-select-all').checked; for (const account of state.accounts.filter(account => !accountBusy(account))) { if (checked) state.accountSelected.add(account.id); else state.accountSelected.delete(account.id); } renderAccounts(); updateControls(); });
  $('accounts-body').addEventListener('change',event => { const checkbox = event.target.closest('input.account-row-select'); if (!checkbox || checkbox.disabled) return; if (checkbox.checked) state.accountSelected.add(checkbox.dataset.accountId); else state.accountSelected.delete(checkbox.dataset.accountId); updateControls(); });
  $('accounts-body').addEventListener('click',event => {
    const button = event.target.closest('button[data-account-action]'); if (!button || button.disabled) return; const id = button.dataset.accountId;
    if (button.dataset.accountAction === 'records') { const account = accountById(id), task = accountTask(account); state.logsAccountId = id; state.recordQuery = ''; state.recordPage = 0; $('record-search').value = ''; state.logsAfterId = 0; state.logsCursors = []; state.filter = 'all'; switchTab('records'); if (task) selectTask(task.id, 'all'); }
    else if (button.dataset.accountAction === 'delete') openDeletePopover(id);
    else processAccounts(button.dataset.accountAction,[id]);
  });
  $('delete-account-cancel').addEventListener('click',() => closeDeletePopover());
  $('delete-account-confirm').addEventListener('click',deleteAccount);
  $('delete-account-popover').addEventListener('toggle',event => { if (event.newState === 'closed' && !$('delete-account-popover').matches(':popover-open')) closeDeletePopover(); });
  window.addEventListener('resize',positionDeletePopover); document.addEventListener('scroll',positionDeletePopover,true);
  $('open-trash-button').addEventListener('click',() => { if (!state.connected) return; closeDeletePopover(false); state.purgeAccountId = null; renderTrash(); $('trash-dialog').showModal(); refresh({silent:false}); });
  $('close-trash-dialog').addEventListener('click',() => { $('trash-dialog').close(); state.purgeAccountId = null; });
  $('trash-dialog').addEventListener('cancel',() => { state.purgeAccountId = null; });
  $('trash-list').addEventListener('click',event => {
    const button = event.target.closest('button[data-trash-action]'); if (!button || button.disabled) return;
    const id = button.dataset.accountId, kind = button.dataset.trashAction;
    if (kind === 'restore') mutateTrash(id,'restore');
    else if (kind === 'confirm-purge' && state.purgeAccountId === id) mutateTrash(id,'purge');
    else { state.purgeAccountId = kind === 'purge' ? id : null; renderTrash(); const focus = [...$('trash-list').querySelectorAll('[data-trash-action]')].find(node => node.dataset.accountId === id && node.dataset.trashAction === (kind === 'purge' ? 'cancel-purge' : 'purge')); focus?.focus(); }
  });
  $('records-clear-filter').addEventListener('click',() => { state.logsAccountId = ''; state.recordPage = 0; state.logsAfterId = 0; state.logsCursors = []; renderState(); });
  $('concurrency-form').addEventListener('submit',event => {
    event.preventDefault(); const concurrency = Number($('concurrency').value); if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) { showNotice('并发数只能是 1 到 8。','error'); return; }
    action('concurrency',async () => { const result = await api('/api/concurrency',{ method: 'POST', body: { concurrency } }); if (result.settings) applySettings({ settings: result.settings },false); showNotice('并发上限已更新并持久化，已运行任务继续处理。','success'); });
  });
  $('retry-failed-button').addEventListener('click',() => {
    const tasks = pageTasks().filter(canRetry); if (!tasks.length || !window.confirm('重试本页日志关联的 ' + tasks.length + ' 个可重试失败任务？旧尝试保持不变。')) return;
    action('retry-failed',async () => { let count = 0; for (const task of tasks) { await api('/api/tasks/' + encodeURIComponent(task.id) + '/retry',{ method: 'POST', body: {} }); count++; } state.followCurrent = true; showNotice('已为 ' + count + ' 个任务创建新尝试。','success'); });
  });
  $('record-search').addEventListener('input',() => { state.recordQuery = $('record-search').value.trim().toLowerCase(); state.recordPage = 0; renderState(); });
  $('records-prev-button').addEventListener('click',() => changeRecordPage(-1)); $('records-next-button').addEventListener('click',() => changeRecordPage(1));
  for (const button of document.querySelectorAll('[data-filter]')) button.addEventListener('click',() => { state.filter = button.dataset.filter; state.recordPage = 0; renderState(); });
  $('tasks-body').addEventListener('click',event => { const button = event.target.closest('button[data-task-action]'); if (button && !button.disabled && button.dataset.taskAction === 'select') { selectTask(button.dataset.taskId,button.dataset.attemptId || 'all'); return; } const row = event.target.closest('tr[data-task-id]'); if (row && !event.target.closest('button,details,summary')) selectTask(row.dataset.taskId,'all'); });
  $('attempt-select').addEventListener('change',() => { state.selectedAttemptId = $('attempt-select').value || 'all'; state.followCurrent = state.selectedAttemptId === 'all'; state.detailSignature = ''; clearImage(); renderDetail(); });
  $('detail-retry-button').addEventListener('click',() => { if (state.selectedTaskId) retryTask(state.selectedTaskId); }); $('edit-credential-button').addEventListener('click',() => { if (state.selectedTaskId) editCredentials(state.selectedTaskId); }); $('detail-cancel-button').addEventListener('click',() => { if (state.selectedTaskId) cancelTask(state.selectedTaskId); }); $('download-button').addEventListener('click',() => { if (state.selectedTaskId) downloadTask(state.selectedTaskId); }); $('evidence-load-button').addEventListener('click',loadEvidence);
  $('close-credential-dialog').addEventListener('click',closeCredentialDialog); $('cancel-credential-dialog').addEventListener('click',closeCredentialDialog); $('credential-dialog').addEventListener('cancel',resetCredentialForm);
  $('credential-form').addEventListener('submit',async event => {
    event.preventDefault(); const id = $('credential-form').dataset.taskId, task = taskById(id); if (!task || !TERMINAL_RETRY.has(task.status)) { closeCredentialDialog(); showNotice('任务已不在可重试状态，请刷新后重选。','error'); return; }
    let credential; try { if (!$('retry-password').value || !$('retry-totp').value.trim()) throw userError('请填写完整密码和 TOTP 密钥。','不会回填旧凭据。'); credential = { email: task.email, password: $('retry-password').value, totpSecret: $('retry-totp').value.trim() }; } catch (e) { showError(e); return; }
    $('save-credential-button').disabled = true;
    await action('task-' + id,async () => { try { await api('/api/tasks/' + encodeURIComponent(id) + '/retry',{ method: 'POST', body: { credential } }); closeCredentialDialog(); state.followCurrent = true; showNotice('凭据已更新并创建新尝试，旧记录保持不变。','success'); } finally { credential.password = ''; credential.totpSecret = ''; } }); $('save-credential-button').disabled = false;
  });
  document.addEventListener('visibilitychange',() => { if (document.visibilityState === 'visible' && state.connected) refresh(); });
  window.addEventListener('pagehide',() => { state.sessionGeneration++; state.token = ''; clearSensitiveInputs(); state.accountSelected.clear(); clearImage(); });
  setInterval(() => { if (state.connected && document.visibilityState === 'visible' && !state.connecting && !state.refreshPromise) refresh(); },2000);
  renderState(); renderDetail();
})();
