'use strict';
// One resolver for the page, HTTP API, persisted credentials and Docker workers.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OAuthProxy = api;
})(globalThis, function () {
  function expandProxyTemplate(template, email) {
    const fail = () => { const error = Error('PROXY_TEMPLATE_INVALID'); error.code = 'PROXY_TEMPLATE_INVALID'; throw error; };
    if (typeof template !== 'string' || !template.trim() || template.length > 16384 || /[\x00-\x1f\x7f]/.test(template)) fail();
    let proxy, username, password;
    try { proxy = new URL(template.trim()); username = decodeURIComponent(proxy.username); password = decodeURIComponent(proxy.password); } catch { fail(); }
    if (proxy.protocol !== 'http:' || !proxy.hostname || proxy.pathname !== '/' || proxy.search || proxy.hash || /\{|\}|%7b|%7d/i.test(proxy.hostname) || /[\x00-\x1f\x7f]/.test(username + password)) fail();
    if (username.includes('{email}') || password.includes('{email}')) {
      if (typeof email !== 'string' || email.length > 320 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(email)) fail();
      username = username.replaceAll('{email}', email); password = password.replaceAll('{email}', email);
    }
    // Explicit encoding also preserves literal % in mailbox local parts. URL's
    // username/password setters alone do not escape percent signs.
    proxy.username = encodeURIComponent(username); proxy.password = encodeURIComponent(password);
    if (proxy.href.length > 16384) fail();
    return proxy.href;
  }
  return Object.freeze({ expandProxyTemplate });
});
