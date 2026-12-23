'use strict';
// Official visible forms only. Ambiguous/unrecognized controls stop the operation.
const { generateTOTP } = require('./native-oauth.cjs');
const { delay } = require('./native-cdp.cjs');
function createMFAPage({ browser, signal, onProgress = () => {}, timeoutMS = 30000 }) {
  const evaluate = (fn, ...args) => browser.evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const guard = () => {
    browser.throwIfFailed?.();
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : Error('ABORTED');
  };
  async function wait(fn) {
    const end = Date.now() + timeoutMS;
    while (Date.now() < end) {
      guard(); const value = await fn(); guard();
      if (value !== null && value !== undefined && value !== false) return value;
      await delay(500);
    }
    guard(); throw Error('MFA_UI_UNSUPPORTED');
  }
  const click = pattern => evaluate(source => {
    if (!['https://chatgpt.com', 'https://auth.openai.com'].includes(location.origin)) return false;
    const re = new RegExp(source, 'i'), nodes = [...document.querySelectorAll('button,[role="button"],a')].filter(e => e.getClientRects().length && !e.disabled && re.test((e.innerText || e.getAttribute('aria-label') || '').trim()));
    if (nodes.length !== 1) return false; nodes[0].click(); return true;
  }, pattern);
  const fill = (selector, value, origins = ['https://auth.openai.com', 'https://chatgpt.com']) => evaluate((selector, value, origins) => {
    if (!origins.includes(location.origin)) return false;
    const nodes = [...document.querySelectorAll(selector)].filter(e => e.getClientRects().length && !e.disabled);
    if (nodes.length !== 1) return false;
    const input = nodes[0]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    if (input.form) input.form.requestSubmit(); else { const modal = input.closest('[role="dialog"],dialog'); const buttons = [...(modal || document).querySelectorAll('button')].filter(e => !e.disabled && e.getClientRects().length && /^(verify|confirm|continue|验证|确认|继续)$/i.test(e.innerText.trim())); if (buttons.length !== 1) return false; buttons[0].click(); }
    return true;
  }, selector, value, origins);
  const probe = () => evaluate(() => {
    const visible = selector => [...document.querySelectorAll(selector)].some(e => e.getClientRects().length && !e.disabled), body = document.body?.innerText || '';
    return { origin: location.origin, challenge: !!window._cf_chl_opt, email: visible('input[type="email"],input[name="username"]'), password: visible('input[type="password"]'), otp: visible('input[autocomplete="one-time-code"],input[name="code"],input[name="otp"]'), invalidPassword: /incorrect password|invalid password|密码错误|密码不正确/i.test(body), invalidCode: /invalid code|incorrect code|验证码无效|验证码不正确/i.test(body), emailVerification: /check your inbox|check your email|检查您的收件箱|查看您的邮箱/i.test(body) };
  });
  async function identity() { return evaluate(async () => { if (location.origin !== 'https://chatgpt.com') return null; try { const r = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' }); if (!r.ok) return null; const s = await r.json(); return typeof s.user?.email === 'string' ? s.user.email : null; } catch { return null; } }); }
  const toggle = action => evaluate(action => {
    if (location.origin !== 'https://chatgpt.com') return null;
    const labels = [...document.querySelectorAll('div,label,p,span,h3,h4')].filter(e => e.getClientRects().length && /^(authenticator app|身份验证器应用|身份验证器应用程序)$/i.test(e.textContent.trim()));
    const found = new Set();
    for (const label of labels) { let row = label; for (let i = 0; row && i < 5; i++, row = row.parentElement) { const switches = [...row.querySelectorAll('[role="switch"],input[type="checkbox"]')].filter(e => e.getClientRects().length && !e.disabled); if (switches.length === 1) { found.add(switches[0]); break; } if (switches.length > 1) break; } }
    if (found.size !== 1) return null; const node = [...found][0], enabled = node.matches('input') ? node.checked : node.getAttribute('aria-checked') === 'true';
    if (action === 'state') return { enabled };
    if (enabled !== (action === 'disable')) return null;
    node.click(); return { clicked: true };
  }, action);
  return {
    identity,
    async login({ email, password, totpSecret }) {
      await browser.navigate('https://chatgpt.com/');
      const submitted = new Set(), challenge = { attempted: false, completed: false }; let last = 0;
      await wait(async () => {
        const page = await probe();
        if (!['https://chatgpt.com', 'https://auth.openai.com'].includes(page.origin)) return false;
        if (page.invalidPassword) throw Error('INVALID_CREDENTIALS'); if (page.invalidCode) throw Error('INVALID_TOTP'); if (page.emailVerification) throw Error('MFA_UI_UNSUPPORTED');
        if (page.challenge) { onProgress('challenge_wait', 'waiting'); if (!challenge.attempted) await browser.clickChallenge(challenge); return false; }
        if (page.origin === 'https://chatgpt.com') { if (await identity()) return true; await click('^(log in|login|登录)$'); return false; }
        if (Date.now() - last < 2500) return false;
        if (page.password && !submitted.has('password')) { onProgress('password_verify', 'started'); if (await fill('input[type="password"]', password, ['https://auth.openai.com'])) { submitted.add('password'); last = Date.now(); } }
        else if (page.otp && !submitted.has('otp')) { if (Date.now() / 1000 % 30 > 25) return false; onProgress('mfa_verify', 'started'); if (await fill('input[autocomplete="one-time-code"],input[name="code"],input[name="otp"]', generateTOTP(totpSecret), ['https://auth.openai.com'])) { submitted.add('otp'); last = Date.now(); } }
        else if (page.email && !submitted.has('email')) { onProgress('email_submit', 'started'); if (await fill('input[type="email"],input[name="username"]', email, ['https://auth.openai.com'])) { submitted.add('email'); last = Date.now(); } }
        return false;
      });
    },
    async settings() { await browser.navigate('https://chatgpt.com/#settings/Security'); await wait(() => toggle('state')); },
    async enabled() { const state = await toggle('state'); return state ? state.enabled : null; },
    async disable({ password, totpSecret }) {
      if (!await toggle('disable')) throw Error('MFA_UI_UNSUPPORTED');
      let confirmed = false, reauthenticated = false;
      await wait(async () => {
        const p = await probe(); if (p.invalidCode) throw Error('INVALID_TOTP'); if (p.invalidPassword) throw Error('INVALID_CREDENTIALS');
        if (!reauthenticated && (p.otp || p.password)) { if (p.otp && Date.now() / 1000 % 30 > 25) return false; const selector = p.otp ? 'input[autocomplete="one-time-code"],input[name="code"],input[name="otp"]' : 'input[type="password"]'; if (await fill(selector, p.otp ? generateTOTP(totpSecret) : password)) reauthenticated = true; return false; }
        if (!confirmed) confirmed = await click('^(disable|turn off|remove authenticator|关闭|停用|移除身份验证器)$');
        const state = await toggle('state'); return state?.enabled === false;
      });
    },
    async enable() { if (!await toggle('enable')) throw Error('MFA_UI_UNSUPPORTED'); },
    async secret() {
      await click('^(key|setup key|密钥)$');
      return wait(() => evaluate(() => {
        if (location.origin !== 'https://chatgpt.com') return null;
        const dialogs = [...document.querySelectorAll('[role="dialog"],dialog')].filter(e => e.getClientRects().length && /authenticator|身份验证器/i.test(e.textContent));
        const candidates = new Set();
        for (const d of dialogs) { const matches = d.innerText.match(/(?:[A-Z2-7][ \t\r\n]*){16,256}/g) || []; for (const value of matches) { const seed = value.replace(/\s/g, ''); if (seed.length >= 16 && seed.length <= 256) candidates.add(seed); } }
        return candidates.size === 1 ? [...candidates][0] : null;
      }));
    },
    async confirm(code) {
      const p = await probe(); if (!p.otp) await wait(() => click('^(continue|next|继续|下一步)$'));
      await wait(async () => { const p = await probe(); return p.otp; });
      if (!await fill('input[autocomplete="one-time-code"],input[name="code"],input[name="otp"],input[inputmode="numeric"]', code, ['https://chatgpt.com'])) throw Error('MFA_UI_UNSUPPORTED');
    },
    async verified() {
      return wait(async () => { const p = await probe(); if (p.invalidCode) throw Error('INVALID_TOTP'); if (p.otp) return false; const state = await toggle('state'); return state?.enabled === true; });
    }
  };
}
module.exports = { createMFAPage };
