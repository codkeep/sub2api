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
    500: ['本地处理服务发生内部错误。', '请查看服务端脱敏日志，并保留任务编号以便定位。'],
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
  function proxyForEmail(template, email) {
    if (typeof template !== 'string' || !template.trim() || template.length > 16384 || /[\r\n\x00]/.test(template)) throw userError('请填写有效的上游代理 URL。', '使用 http://用户名:密码@主机:端口；不要填写额外换行。');
    let parsed;
    try { parsed = new URL(template.trim()); } catch { throw userError('上游代理 URL 无法解析。', '请检查 http://、主机、端口，以及用户名和密码的 URL 编码。'); }
    if (parsed.protocol !== 'http:' || !parsed.hostname || parsed.pathname !== '/' || parsed.search || parsed.hash || /\{|\}|%7b|%7d/i.test(parsed.hostname)) throw userError('上游代理地址不符合支持的格式。', '只接受 HTTP 代理，不带路径、查询或片段；{email} 只能放在认证用户名或密码中。');
    try {
      const username = decodeURIComponent(parsed.username), password = decodeURIComponent(parsed.password);
      if (/[\r\n\x00]/.test(username + password)) throw Error('bad');
      parsed.username = username.replaceAll('{email}', email);
      parsed.password = password.replaceAll('{email}', email);
    } catch { throw userError('代理认证部分存在无效编码。', '请检查用户名和密码中的百分号编码，再重新提交。'); }
    return parsed.href;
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
  const helpers = { STATUS, EVENT_STATE, FALLBACK_STAGES, normalizeError, parseAccountLines, proxyForEmail, buildRuntimeConfig, buildTaskPayload, safePercent, formatDuration, formatTime, attemptEvents, screenshotEligible, evidenceReason };
  if (typeof module !== 'undefined' && module.exports) module.exports = helpers;
  if (typeof document === 'undefined') return;

  const $ = id => document.getElementById(id);
  const state = { token: '', connected: false, connecting: false, tasks: [], scheduler: {}, stages: FALLBACK_STAGES, selectedTaskId: null, selectedAttemptId: null, followCurrent: true, detail: null, filter: 'all', refreshPromise: null, detailGeneration: 0, detailSignature: '', lastDetailTaskId: null, actionKeys: new Set(), imageURL: null, imageKey: null, imageGeneration: 0, imageLoading: false, pollFailures: 0, lastRefresh: null };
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
  function updateControls() {
    const connected = state.connected, globalBusy = hasPendingAction('import');
    $('connect-button').disabled = state.connecting; $('connect-button').textContent = state.connecting ? '正在连接…' : connected ? '重新连接' : '连接工作台';
    $('disconnect-button').disabled = !connected && !state.token; $('access-token').disabled = state.connecting;
    for (const id of ['accounts-input', 'proxy-template', 'runtime-image', 'runtime-timeout', 'runtime-no-sandbox', 'runtime-http-continuation']) $(id).disabled = !connected || globalBusy;
    $('import-button').disabled = !connected || globalBusy; $('import-button').textContent = globalBusy ? '正在加入…' : '加入处理队列';
    $('concurrency').disabled = !connected || hasPendingAction('concurrency'); $('concurrency-button').disabled = !connected || hasPendingAction('concurrency');
    $('concurrency-button').textContent = hasPendingAction('concurrency') ? '应用中…' : '应用';
    $('refresh-button').disabled = !connected || !!state.refreshPromise;
    const eligible = state.tasks.filter(task => canRetry(task));
    $('retry-failed-button').disabled = !connected || !eligible.length || hasPendingAction('retry-failed');
    $('retry-failed-button').textContent = hasPendingAction('retry-failed') ? '正在重排…' : '重试可重试失败';
  }
  function clearImage() { state.imageGeneration++; if (state.imageURL) URL.revokeObjectURL(state.imageURL); state.imageURL = null; state.imageKey = null; state.imageLoading = false; $('failure-image').removeAttribute('src'); $('evidence-figure').hidden = true; }
  function disconnect(message) {
    state.token = ''; state.connected = false; state.detailGeneration++; state.detail = null; state.selectedTaskId = null; state.selectedAttemptId = null; state.tasks = []; state.detailSignature = ''; $('access-token').value = ''; $('accounts-input').value = ''; $('proxy-template').value = ''; $('runtime-no-sandbox').checked = false; resetCredentialForm(); clearImage();
    setConnection(false, '尚未连接'); renderState(); renderDetail(); text('refresh-status', '等待连接'); if (message) showNotice(message, 'info');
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
    if (!state.connected) return;
    if (state.refreshPromise) return state.refreshPromise;
    state.refreshPromise = (async () => {
      try {
        const result = await api('/api/state');
        if (!Array.isArray(result.tasks)) throw userError('任务列表格式不正确。', '请确认前端与处理服务来自相同版本。', 'INVALID_API_RESPONSE');
        state.tasks = result.tasks; state.scheduler = result.scheduler || {}; if (Array.isArray(result.stages) && result.stages.length) state.stages = result.stages;
        if (state.selectedTaskId && !taskById(state.selectedTaskId)) { state.selectedTaskId = null; state.detail = null; state.selectedAttemptId = null; clearImage(); }
        if (!state.selectedTaskId && state.tasks.length) { state.selectedTaskId = state.tasks[0].id; state.followCurrent = true; forceDetail = true; }
        renderState();
        if (state.selectedTaskId) await loadDetail(state.selectedTaskId, forceDetail);
        else renderDetail();
        state.pollFailures = 0; state.lastRefresh = Date.now(); text('refresh-status', '每秒同步 · ' + formatTime(state.lastRefresh, true));
      } catch (e) {
        state.pollFailures++; text('refresh-status', '同步失败，保留上次记录');
        if (!silent || state.pollFailures === 1) showError(e);
      }
    })(); updateControls();
    try { await state.refreshPromise; } finally { state.refreshPromise = null; updateControls(); }
  }
  async function loadDetail(taskId, force = false) {
    const generation = ++state.detailGeneration, detail = await api('/api/tasks/' + encodeURIComponent(taskId));
    if (generation !== state.detailGeneration || state.selectedTaskId !== taskId || !state.connected) return;
    if (!detail.task || detail.task.id !== taskId || !Array.isArray(detail.attempts) || !Array.isArray(detail.events)) throw userError('尝试详情格式不正确。', '请刷新记录后重选账号。', 'INVALID_API_RESPONSE');
    state.detail = detail;
    if (state.followCurrent || !detail.attempts.some(attempt => attempt.id === state.selectedAttemptId)) state.selectedAttemptId = detail.task.currentAttemptId || detail.attempts.at(-1)?.id || null;
    const signature = JSON.stringify([taskId, state.selectedAttemptId, detail]);
    if (force || signature !== state.detailSignature) { state.detailSignature = signature; renderDetail(); }
    else updateAttemptDuration();
  }
  function renderState() {
    const counts = { all: state.tasks.length, queued: 0, running: 0, succeeded: 0, failed: 0 };
    for (const task of state.tasks) { if (Object.hasOwn(counts, task.status)) counts[task.status]++; else if (['interrupted', 'cancelled'].includes(task.status)) counts.failed++; }
    for (const name of ['all', 'queued', 'running', 'succeeded', 'failed']) text('stat-' + name, counts[name]);
    for (const button of document.querySelectorAll('[data-filter]')) { const selected = button.dataset.filter === state.filter; button.classList.toggle('is-selected', selected); button.setAttribute('aria-pressed', String(selected)); }
    const scheduler = state.scheduler; const running = Number(scheduler.activeCount) || 0, concurrency = Number(scheduler.concurrency) || 2;
    text('scheduler-status', state.connected ? (scheduler.running === false ? '调度器已停止，队列等待恢复' : '正在处理 ' + running + ' 个 / 上限 ' + concurrency + ' 个') : '连接后显示调度状态');
    if (document.activeElement !== $('concurrency')) $('concurrency').value = String(concurrency);
    const max = Math.min(8, Number(scheduler.maxConcurrency) || 8); for (const option of $('concurrency').options) option.disabled = Number(option.value) > max;
    const visible = state.tasks.filter(task => state.filter === 'all' || (state.filter === 'failed' ? ['failed', 'interrupted', 'cancelled'].includes(task.status) : task.status === state.filter));
    const body = $('tasks-body'), focused = document.activeElement?.dataset?.focusKey; body.replaceChildren();
    for (const task of visible) {
      const row = element('tr', task.id === state.selectedTaskId ? 'is-selected' : ''); row.dataset.taskId = task.id;
      const accountCell = element('td'), select = element('button', 'account-select', task.email || '未知账号'); select.type = 'button'; select.dataset.taskAction = 'select'; select.dataset.taskId = task.id; select.dataset.focusKey = 'select-' + task.id; select.setAttribute('aria-label', '查看 ' + (task.email || '账号') + ' 的尝试详情'); accountCell.append(select, element('span', 'account-time', formatTime(task.updatedAt || task.createdAt)));
      const statusCell = element('td'); statusCell.append(statusBadge(task.status)); const percent = safePercent(task.percent, task.status); statusCell.append(element('p', 'table-stage', (task.status === 'queued' && !task.stage ? '等待分配容器' : stageName(task.stage)) + ' · ' + percent + '%'));
      const progress = element('progress', 'table-progress'); progress.max = 100; progress.value = percent; progress.setAttribute('aria-label', '阶段权重 ' + percent + '%'); statusCell.append(progress);
      const attemptCell = element('td', 'attempt-column', task.attemptCount || 0), actionCell = element('td'), actions = element('div', 'row-actions');
      const detailButton = element('button', 'text-button', '详情'); detailButton.type = 'button'; detailButton.dataset.taskAction = 'select'; detailButton.dataset.taskId = task.id; detailButton.dataset.focusKey = 'detail-' + task.id; actions.append(detailButton);
      if (TERMINAL_RETRY.has(task.status)) { const retry = element('button', 'text-button', task.lastError?.retryable === false ? '修改凭据' : '重试'); retry.type = 'button'; retry.dataset.taskAction = task.lastError?.retryable === false ? 'edit' : 'retry'; retry.dataset.taskId = task.id; retry.dataset.focusKey = 'retry-' + task.id; retry.disabled = !state.connected || Number(task.attemptCount || 0) >= 5 || hasPendingAction('task-' + task.id); if (Number(task.attemptCount || 0) >= 5) retry.title = '已达到此任务的 5 次尝试上限，请检查记录后新建任务'; actions.append(retry); }
      if (['queued', 'running'].includes(task.status)) { const cancel = element('button', 'text-button danger', '取消'); cancel.type = 'button'; cancel.dataset.taskAction = 'cancel'; cancel.dataset.taskId = task.id; cancel.dataset.focusKey = 'cancel-' + task.id; cancel.disabled = !state.connected || hasPendingAction('task-' + task.id); actions.append(cancel); }
      actionCell.append(actions); row.append(accountCell, statusCell, attemptCell, actionCell); body.append(row);
    }
    $('queue-empty').hidden = visible.length > 0;
    text('queue-empty-title', state.tasks.length ? '这个分类下没有记录' : state.connected ? '还没有处理记录' : '连接后查看处理记录');
    text('queue-empty-text', state.tasks.length ? '切换其他状态查看已有账号。' : state.connected ? '从上方添加账号。每次尝试的阶段、原因和结果都会保留。' : '输入访问令牌连接本地服务。历史任务保留在服务端，不保存在浏览器。');
    text('queue-count', state.tasks.length + ' 个'); text('queue-visible-count', '显示 ' + visible.length + ' / ' + state.tasks.length + ' 条');
    if (focused) for (const button of body.querySelectorAll('button')) if (button.dataset.focusKey === focused) { button.focus({ preventScroll: true }); break; }
    updateControls();
  }
  function selectedAttempt() { return state.detail?.attempts?.find(attempt => attempt.id === state.selectedAttemptId) || null; }
  function updateAttemptDuration() { const attempt = selectedAttempt(); const started = Date.parse(attempt?.startedAt), finished = attempt?.finishedAt ? Date.parse(attempt.finishedAt) : ['running'].includes(attempt?.status) ? Date.now() : NaN; text('attempt-duration', formatDuration(finished - started)); }
  function renderTimeline(attempt, events) {
    const parent = $('stage-timeline'); parent.replaceChildren(); const stages = catalog(); const known = new Set(stages.map(stage => stage.id));
    for (const event of events) if (!known.has(event.stage)) { known.add(event.stage); stages.push({ id: event.stage, labelZh: event.labelZh || '其他已记录阶段' }); }
    for (const stage of stages) {
      const observations = events.filter(event => event.stage === stage.id), latest = observations.at(-1), actualState = latest && Object.hasOwn(EVENT_STATE, latest.state) ? latest.state : 'not-started';
      const item = element('li', 'stage-item state-' + actualState), title = element('div', 'stage-title-row'); title.append(element('span', 'stage-title', stage.labelZh), element('span', 'stage-state', EVENT_STATE[actualState])); item.append(title);
      if (observations.length) { const list = element('ul', 'stage-observations'); for (const event of observations) { const line = element('li', 'stage-observation'), time = element('time', '', formatTime(event.at, true)); if (typeof event.at === 'string') time.dateTime = event.at; line.append(time, document.createTextNode(typeof event.detailZh === 'string' && event.detailZh ? event.detailZh : EVENT_STATE[event.state] || '已记录'));
        const metrics = element('span', 'stage-detail-metrics'), details = event.details && typeof event.details === 'object' ? event.details : {};
        if (Number.isInteger(details.httpStatus)) metrics.append(element('span', '', 'HTTP ' + details.httpStatus));
        if (Number.isFinite(details.elapsedMs)) metrics.append(element('span', '', formatDuration(details.elapsedMs)));
        if (Number.isInteger(details.requestCount)) metrics.append(element('span', '', details.requestCount + ' 次请求'));
        if (Number.isInteger(details.retryAfterSeconds)) metrics.append(element('span', '', '等待 ' + details.retryAfterSeconds + ' 秒'));
        if (Number.isInteger(details.exitCode)) metrics.append(element('span', '', '退出码 ' + details.exitCode));
        if (metrics.childElementCount) line.append(metrics); list.append(line); } item.append(list); }
      parent.append(item);
    }
    text('timeline-count', events.length ? events.length + ' 条实际事件' : attempt ? '尚未收到阶段事件' : '尚无尝试记录');
  }
  function renderDetail() {
    const detail = state.detail, task = detail?.task;
    const valid = !!task && task.id === state.selectedTaskId; $('detail-empty').hidden = valid; $('task-detail').hidden = !valid;
    if (!valid) { clearImage(); return; }
    const attempt = selectedAttempt(), status = attempt?.status || task.status, current = !attempt || attempt.id === task.currentAttemptId;
    text('detail-email', task.email); $('detail-status').replaceWith(Object.assign(statusBadge(status), { id: 'detail-status' }));
    const picker = $('attempt-select'); picker.replaceChildren();
    if (!detail.attempts.length) { const option = element('option', '', '尚未开始首次尝试'); option.value = ''; picker.append(option); picker.disabled = true; }
    else { picker.disabled = false; for (const a of [...detail.attempts].sort((x, y) => Number(y.number) - Number(x.number))) { const option = element('option', '', '第 ' + a.number + ' 次 · ' + (STATUS[a.status] || a.status) + (a.id === task.currentAttemptId ? '（当前）' : '')); option.value = a.id; picker.append(option); } picker.value = attempt?.id || ''; }
    text('attempt-start', formatTime(attempt?.startedAt)); updateAttemptDuration();
    const stage = attempt?.stage || (current ? task.stage : ''), percent = safePercent(attempt?.percent ?? (current ? task.percent : 0), status); text('current-stage-label', stageName(stage)); text('current-percent', percent + '%'); $('detail-progress').value = percent;
    const error = attempt?.error || (current ? task.lastError : null), failed = ['failed', 'interrupted'].includes(status);
    $('failure-panel').hidden = !failed;
    if (failed) { const normalized = error ? normalizeError(error) : { messageZh: attempt?.errorCode ? '该次尝试失败，错误代码：' + attempt.errorCode : '该次尝试未能完成。', adviceZh: '请查看阶段记录；如果服务未提供详细解释，请检查服务版本或脱敏日志。', retryable: false }; text('failure-reason', normalized.messageZh); text('failure-advice', normalized.adviceZh); text('retry-guidance', normalized.retryable ? '可显式重试。每次重试创建新尝试，不覆盖这条失败记录。' : '不要用相同错误凭据盲目重试。请检查并修改凭据或配置后创建新尝试。'); }
    const busy = hasPendingAction('task-' + task.id), attemptsExhausted = Number(task.attemptCount || 0) >= 5; $('detail-retry-button').disabled = !state.connected || !canRetry(task) || busy; $('edit-credential-button').disabled = !state.connected || !TERMINAL_RETRY.has(task.status) || attemptsExhausted || busy; $('detail-cancel-button').disabled = !state.connected || !['running', 'queued'].includes(task.status) || busy; $('download-button').disabled = !state.connected || task.status !== 'succeeded' || task.resultAvailable !== true || hasPendingAction('download-' + task.id);
    renderTimeline(attempt, attemptEvents(detail.events, attempt?.id)); renderEvidence(task, attempt);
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
  async function selectTask(id) { if (!taskById(id)) return; state.selectedTaskId = id; state.selectedAttemptId = null; state.followCurrent = true; state.detail = null; state.detailSignature = ''; clearImage(); renderState(); renderDetail(); try { await loadDetail(id, true); } catch (e) { showError(e); } }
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

  $('connect-form').addEventListener('submit', async event => { event.preventDefault(); if (state.connecting) return; const token = $('access-token').value.trim(); if (!token || /[\r\n\x00]/.test(token)) { showNotice('请输入不含换行的工作台访问令牌。', 'error'); return; } state.connecting = true; state.token = token; state.connected = false; updateControls(); try { const result = await api('/api/state'); if (!Array.isArray(result.tasks)) throw userError('服务响应不是预期的工作台格式。', '请检查本地服务地址与版本。', 'INVALID_API_RESPONSE'); state.tasks = result.tasks; state.scheduler = result.scheduler || {}; state.stages = result.stages || FALLBACK_STAGES; $('access-token').value = ''; state.pollFailures = 0; setConnection(true, '已连接本地服务'); state.lastRefresh = Date.now(); showNotice('已连接。可导入账号或查看已保存的处理记录。', 'success'); renderState(); await refresh({ forceDetail: true, silent: false }); } catch (e) { state.token = ''; setConnection(false, '连接失败', true); showError(e); } finally { state.connecting = false; updateControls(); } });
  $('disconnect-button').addEventListener('click', () => disconnect('本页认证与秘密输入已清除。服务端任务继续运行，需要停止时请先取消任务。'));
  $('dismiss-notice').addEventListener('click', () => { $('notice').hidden = true; });
  $('refresh-button').addEventListener('click', () => refresh({ forceDetail: true, silent: false }));
  $('accounts-input').addEventListener('input', () => { const count = $('accounts-input').value.split(/\r?\n/).filter(line => line.trim()).length; text('import-count', count ? count + ' 行待导入' : '未输入账号'); });
  $('import-form').addEventListener('submit', async event => {
    event.preventDefault(); let payload;
    try { payload = buildTaskPayload($('accounts-input').value, $('proxy-template').value, { image: $('runtime-image').value, timeoutSeconds: $('runtime-timeout').value, noSandbox: $('runtime-no-sandbox').checked, httpContinuation: $('runtime-http-continuation').checked }); }
    catch (e) { showError(e); return; }
    await action('import', async () => {
      try {
        const result = await api('/api/tasks', { method: 'POST', body: payload });
        $('accounts-input').value = ''; $('proxy-template').value = ''; $('runtime-no-sandbox').checked = false; text('import-count', '输入已清空');
        const added = Array.isArray(result.tasks) ? result.tasks.length : payload.accounts.length;
        if (result.tasks?.[0]?.id) { state.selectedTaskId = result.tasks[0].id; state.followCurrent = true; state.detailSignature = ''; }
        showNotice('已加入 ' + added + ' 个账号，并保存本批运行配置。秘密输入已清空；禁用沙盒选项已复位。', 'success');
      } finally { for (const account of payload.accounts) { account.password = ''; account.totpSecret = ''; account.proxyURL = ''; } payload = null; }
    });
  });
  $('concurrency-form').addEventListener('submit', event => { event.preventDefault(); const concurrency = Number($('concurrency').value); if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) { showNotice('并发数只能是 1 到 8。', 'error'); return; } action('concurrency', async () => { await api('/api/concurrency', { method: 'POST', body: { concurrency } }); showNotice('并发上限已设为 ' + concurrency + ' 个。降低上限不会让已运行任务的记录丢失。', 'success'); }); });
  $('retry-failed-button').addEventListener('click', () => { const tasks = state.tasks.filter(task => canRetry(task)); if (!tasks.length) return; if (!window.confirm('为 ' + tasks.length + ' 个可重试失败账号创建新尝试？凭据错误等不可直接重试的账号需要先修改。旧记录保留。')) return; action('retry-failed', async () => { const result = await api('/api/retry-failed', { method: 'POST', body: {} }); state.followCurrent = true; showNotice('已提交 ' + (Array.isArray(result.tasks) ? result.tasks.length : tasks.length) + ' 个失败账号的重试。', 'success'); }); });
  for (const button of document.querySelectorAll('[data-filter]')) button.addEventListener('click', () => { state.filter = button.dataset.filter; renderState(); });
  $('tasks-body').addEventListener('click', event => { const button = event.target.closest('button[data-task-action]'); if (!button || button.disabled) return; const id = button.dataset.taskId; if (button.dataset.taskAction === 'select') selectTask(id); else if (button.dataset.taskAction === 'retry') retryTask(id); else if (button.dataset.taskAction === 'edit') editCredentials(id); else if (button.dataset.taskAction === 'cancel') cancelTask(id); });
  $('attempt-select').addEventListener('change', () => { state.selectedAttemptId = $('attempt-select').value || null; state.followCurrent = state.selectedAttemptId === state.detail?.task.currentAttemptId; state.detailSignature = ''; clearImage(); renderDetail(); });
  $('detail-retry-button').addEventListener('click', () => { if (state.selectedTaskId) retryTask(state.selectedTaskId); });
  $('edit-credential-button').addEventListener('click', () => { if (state.selectedTaskId) editCredentials(state.selectedTaskId); });
  $('detail-cancel-button').addEventListener('click', () => { if (state.selectedTaskId) cancelTask(state.selectedTaskId); });
  $('download-button').addEventListener('click', () => { if (state.selectedTaskId) downloadTask(state.selectedTaskId); });
  $('evidence-load-button').addEventListener('click', loadEvidence);
  $('close-credential-dialog').addEventListener('click', closeCredentialDialog); $('cancel-credential-dialog').addEventListener('click', closeCredentialDialog);
  $('credential-dialog').addEventListener('cancel', () => { resetCredentialForm(); });
  $('credential-form').addEventListener('submit', async event => { event.preventDefault(); const id = $('credential-form').dataset.taskId, task = taskById(id); if (!task || !TERMINAL_RETRY.has(task.status)) { closeCredentialDialog(); showNotice('任务已不在可重试状态，请刷新后重选。', 'error'); return; } let credential; try { const email = $('retry-email').value.trim(); if (email !== task.email) throw userError('不能在重试中更换账号邮箱。', '请为新邮箱单独添加任务。'); if (!$('retry-password').value || !$('retry-totp').value.trim()) throw userError('请重新填写完整的密码和 TOTP 密钥。', '不会回填旧凭据。'); credential = { email, password: $('retry-password').value, totpSecret: $('retry-totp').value.trim(), proxyURL: proxyForEmail($('retry-proxy').value, email) }; } catch (e) { showError(e); return; } $('save-credential-button').disabled = true; await action('task-' + id, async () => { try { await api('/api/tasks/' + encodeURIComponent(id) + '/retry', { method: 'POST', body: { credential } }); closeCredentialDialog(); state.followCurrent = true; showNotice('凭据已更新，并创建新的尝试；旧尝试保留。', 'success'); } finally { credential.password = ''; credential.totpSecret = ''; credential.proxyURL = ''; } }); $('save-credential-button').disabled = false; });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.connected) refresh(); });
  window.addEventListener('pagehide', () => { state.token = ''; $('access-token').value = ''; $('accounts-input').value = ''; $('proxy-template').value = ''; $('runtime-no-sandbox').checked = false; resetCredentialForm(); clearImage(); });
  setInterval(() => { if (state.connected && document.visibilityState === 'visible' && !state.connecting && !state.refreshPromise) refresh(); }, 1000);
  renderState(); renderDetail();
})();
