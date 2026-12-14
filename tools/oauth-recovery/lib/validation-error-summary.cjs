'use strict';
// Explicitly bounded error shape projection; never logs arbitrary messages,
// opaque tokens or response content. Digest still anchors the complete body.
const { createHash } = require('node:crypto');
function validationErrorSummary(bytes) {
  const result = { bytes: bytes.length, responseSHA256: createHash('sha256').update(bytes).digest('hex'), format: 'non-json-or-oversized', topLevelKeys: [], errorCodes: [] };
  if (bytes.length > 16384) return result;
  let parsed; try { parsed = JSON.parse(bytes.toString('utf8')); } catch { return result; }
  result.format = 'json';
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) result.topLevelKeys = Object.keys(parsed).slice(0, 16).filter(k => /^[A-Za-z_]{1,40}$/.test(k));
  const allowedCode = value => typeof value === 'number' && Number.isSafeInteger(value) || typeof value === 'string' && /^[A-Za-z0-9_:-]{1,64}$/.test(value);
  const codes = [parsed?.code, parsed?.error?.code, typeof parsed?.error === 'string' ? parsed.error : undefined, ...(Array.isArray(parsed?.errors) ? parsed.errors.slice(0, 8).map(e => typeof e === 'object' ? e?.code : typeof e === 'number' ? e : undefined) : [])];
  result.errorCodes = [...new Set(codes.filter(allowedCode))].slice(0, 8);
  if (typeof parsed?.success === 'boolean') result.success = parsed.success;
  return result;
}
module.exports = { validationErrorSummary };
