'use strict';

// Persist the exact local step inputs requested by the operator. This tool is
// local-only; the operator explicitly chose full, non-redacted step records.
const REDACTED = '[REDACTED]';
const operations = new Set(['login', 'rotate-mfa']);
const bindingStates = new Set(['requested', 'old-authenticator-removed', 'new-secret-read', 'confirmation-submitted', 'verified', 'not-verified']);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const safeText = (value, max = 4096) => typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const emailOK = value => safeText(value) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

function normalizeSubmission(raw) {
  if (!isObject(raw)) return null;
  const out = {};
  if (operations.has(raw.operation)) out.operation = raw.operation;
  if (emailOK(raw.email)) out.email = raw.email;
  if (safeText(raw.password, 4096)) out.password = raw.password;
  if (safeText(raw.totpSecret, 1024)) out.totpSecret = raw.totpSecret;
  if (safeText(raw.verificationCode, 1024)) out.verificationCode = raw.verificationCode;
  if (isObject(raw.proxy)) {
    const proxy = raw.proxy;
    if (['http:', 'socks5:'].includes(proxy.protocol) && safeText(proxy.host, 253) && /^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)$/.test(proxy.host) && Number.isInteger(proxy.port) && proxy.port > 0 && proxy.port <= 65535) {
      out.proxy = { protocol: proxy.protocol, host: proxy.host, port: proxy.port, authenticated: proxy.authenticated === true };
      if (safeText(proxy.username, 4096)) out.proxy.username = proxy.username;
      if (safeText(proxy.password, 4096)) out.proxy.password = proxy.password;
    }
  }
  if (isObject(raw.runtime)) {
    const runtime = raw.runtime, clean = {};
    if (safeText(runtime.image, 256) && /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/.test(runtime.image)) clean.image = runtime.image;
    if (Number.isInteger(runtime.timeoutMS) && runtime.timeoutMS >= 10000 && runtime.timeoutMS <= 300000) clean.timeoutMS = runtime.timeoutMS;
    if (typeof runtime.noSandbox === 'boolean') clean.noSandbox = runtime.noSandbox;
    if (typeof runtime.httpContinuation === 'boolean') clean.httpContinuation = runtime.httpContinuation;
    if (['native', 'http1'].includes(runtime.transport)) clean.transport = runtime.transport;
    if (Object.keys(clean).length) out.runtime = clean;
  }
  if (isObject(raw.newBinding) && bindingStates.has(raw.newBinding.status)) {
    out.newBinding = { method: 'TOTP', status: raw.newBinding.status, secret: safeText(raw.newBinding.secret, 256) ? raw.newBinding.secret : '', encryptedCredentialUpdated: raw.newBinding.encryptedCredentialUpdated === true };
  }
  return Object.keys(out).length ? out : null;
}

function buildStepSubmission(stage, { credential = {}, runtime = {}, state, rotationVerified = false, rotationSecret = '', newTotpSecret = '', verificationCode } = {}) {
  const operation = runtime.operation === 'rotate-mfa' ? 'rotate-mfa' : 'login';
  const out = { operation, email: credential.email };
  if (['preparing', 'container_start', 'browser_start'].includes(stage)) out.runtime = runtime;
  if (['preparing', 'proxy_connect'].includes(stage)) {
    try {
      const proxy = new URL(credential.proxyURL);
      out.proxy = { protocol: proxy.protocol, host: proxy.hostname, port: Number(proxy.port || (proxy.protocol === 'http:' ? 80 : 1080)), authenticated: !!(proxy.username || proxy.password) };
      if (proxy.username) out.proxy.username = decodeURIComponent(proxy.username);
      if (proxy.password) out.proxy.password = decodeURIComponent(proxy.password);
    } catch { /* An invalid proxy must not become raw diagnostic text. */ }
  }
  if (stage === 'password_verify') out.password = credential.password;
  if (['mfa_issue', 'totp_wait', 'mfa_verify', 'mfa_disable', 'mfa_confirm'].includes(stage)) {
    out.totpSecret = stage === 'mfa_confirm' ? (newTotpSecret || rotationSecret || credential.totpSecret) : credential.totpSecret;
    if (verificationCode !== undefined) out.verificationCode = verificationCode;
  }
  if (operation === 'rotate-mfa' && ['preparing', 'mfa_settings', 'mfa_disable', 'mfa_secret', 'mfa_confirm', 'export_verify', 'completed', 'cleanup'].includes(stage)) {
    const status = rotationVerified ? 'verified'
      : state === 'failed' ? 'not-verified'
      : stage === 'mfa_disable' && state === 'succeeded' ? 'old-authenticator-removed'
      : stage === 'mfa_secret' && state === 'succeeded' ? 'new-secret-read'
      : stage === 'mfa_confirm' ? 'confirmation-submitted' : 'requested';
    out.newBinding = { method: 'TOTP', status, secret: newTotpSecret || rotationSecret || '', encryptedCredentialUpdated: rotationVerified };
  }
  return normalizeSubmission(out);
}

module.exports = { REDACTED, normalizeSubmission, buildStepSubmission };
