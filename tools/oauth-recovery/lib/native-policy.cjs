'use strict';
function proxyChallengeMatches(challenge, configuredURL) {
  if (challenge?.source !== 'Proxy') return false;
  try { const offered = new URL(challenge.origin), configured = new URL(configuredURL); return offered.origin === configured.origin && !offered.username && !offered.password; } catch { return false; }
}
function genuineAuthChallengeObserved(events) {
  return events.some(e => e.origin === 'https://auth.openai.com' && e.mainFrameDocument === true && e.methodResource === 'Document' && e.cfMitigated === 'challenge' && e.status === 403);
}
function matchClearanceIssuer(cookies, issuance, fingerprint) {
  const target = cookies.filter(c => c.name === 'cf_clearance' && c.domain.replace(/^\./, '') === 'auth.openai.com');
  if (target.length !== 1) return { present: false, issuerLinked: false, tupleCount: target.length };
  const c = target[0];
  const issuerLinked = issuance.some(e => e.origin === 'https://auth.openai.com' && e.responseStatus >= 200 && e.responseStatus < 400 && e.domain === c.domain.replace(/^\./, '') && e.hostOnly === !c.domain.startsWith('.') && e.path === c.path && e.secure === c.secure && e.httpOnly === c.httpOnly && String(e.sameSite || '').toLowerCase() === String(c.sameSite || '').toLowerCase() && e.partitioned === !!c.partitionKey && e.valueFingerprint === fingerprint(c.value));
  return { present: true, issuerLinked, tupleCount: 1 };
}
function callbackRequestAllowed({ method, host, alreadyAccepted }) { return method === 'GET' && ['localhost:1455', '127.0.0.1:1455'].includes(host) && !alreadyAccepted; }
function challengeOperationPassed({ genuineChallengeObserved, authClearancePresent, clearanceValueServerLinked, loginPageReached, error }) { return genuineChallengeObserved === true && authClearancePresent === true && clearanceValueServerLinked === true && loginPageReached === true && !error; }
module.exports = { proxyChallengeMatches, genuineAuthChallengeObserved, matchClearanceIssuer, callbackRequestAllowed, challengeOperationPassed };
