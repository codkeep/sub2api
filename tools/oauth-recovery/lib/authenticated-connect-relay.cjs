'use strict';
// Same-container CONNECT-only forwarding, no TLS interception. Authorization is
// sent only to the explicitly configured upstream HTTP proxy, never page HTTPS.
const http = require('node:http'), net = require('node:net');
function createAuthenticatedConnectRelay({ proxyURL, email, allowedHosts = ['auth.openai.com', 'challenges.cloudflare.com', 'cdn.oaistatic.com'], allowedPorts = [443], connectTimeoutMS = 12000, maxConnections = 48 }) {
  const proxy = new URL(require('../web/proxy-template.js').expandProxyTemplate(proxyURL, email));
  if (proxy.protocol !== 'http:' || !proxy.hostname || proxy.pathname !== '/' || proxy.search || proxy.hash) throw Error('HTTP_PROXY_RELAY_CONFIGURATION_REJECTED');
  const user = decodeURIComponent(proxy.username), password = decodeURIComponent(proxy.password);
  if (/[\r\n\x00]/.test(user + password)) throw Error('PROXY_RELAY_CREDENTIAL_REJECTED');
  const credential = proxy.username || proxy.password ? 'Basic ' + Buffer.from(user + ':' + password).toString('base64') : null;
  const hosts = new Set(allowedHosts), ports = new Set(allowedPorts), sockets = new Set();
  const metrics = { scope: 'Same Linux container CONNECT relay only; native browser TLS is not decrypted or rewritten', preemptiveUpstreamAuthenticationConfigured: !!credential, connectRequests: 0, upstreamConnectsWithAuthentication: 0, upstreamConnectStatuses: [], deniedDestinations: 0, unexpectedPlainHTTPRejected: 0, activeSockets: 0 };
  const server = http.createServer((req, res) => { metrics.unexpectedPlainHTTPRejected++; res.writeHead(403, { connection: 'close' }).end('CONNECT only'); });
  const own = socket => { sockets.add(socket); metrics.activeSockets = sockets.size; socket.on('close', () => { sockets.delete(socket); metrics.activeSockets = sockets.size; }); socket.on('error', () => {}); return socket; };
  server.on('connection', own);
  server.on('connect', (req, client, head) => {
    metrics.connectRequests++;
    const match = String(req.url || '').match(/^([A-Za-z0-9.-]+):(\d{1,5})$/), host = match?.[1]?.toLowerCase(), port = Number(match?.[2]);
    if (!match || !hosts.has(host) || !ports.has(port) || sockets.size >= maxConnections * 2) { metrics.deniedDestinations++; client.end('HTTP/1.1 403 Relay Destination Rejected\r\nConnection: close\r\n\r\n'); return; }
    const upstream = own(net.connect({ host: proxy.hostname, port: Number(proxy.port || 80) }));
    let connected = false, response = Buffer.alloc(0), timer = setTimeout(() => { upstream.destroy(); client.destroy(); }, connectTimeoutMS);
    const endBoth = () => { clearTimeout(timer); upstream.destroy(); client.destroy(); };
    client.once('error', endBoth); client.once('close', () => { clearTimeout(timer); upstream.destroy(); }); upstream.once('error', () => { clearTimeout(timer); if (!connected) client.end('HTTP/1.1 502 Upstream Proxy Unavailable\r\nConnection: close\r\n\r\n'); else client.destroy(); });
    upstream.once('connect', () => {
      const target = host + ':' + port;
      if (credential) metrics.upstreamConnectsWithAuthentication++;
      upstream.write('CONNECT ' + target + ' HTTP/1.1\r\nHost: ' + target + '\r\n' + (credential ? 'Proxy-Authorization: ' + credential + '\r\n' : '') + 'Proxy-Connection: Keep-Alive\r\n\r\n');
    });
    const onHeader = data => {
      response = Buffer.concat([response, data]); if (response.length > 32768) { endBoth(); return; }
      const end = response.indexOf('\r\n\r\n'); if (end < 0) return;
      upstream.removeListener('data', onHeader); clearTimeout(timer); timer = null;
      const header = response.subarray(0, end + 4), status = Number(header.toString('latin1').match(/^HTTP\/1\.[01]\s+(\d{3})/)?.[1] || 0);
      metrics.upstreamConnectStatuses.push(status); if (metrics.upstreamConnectStatuses.length > 128) metrics.upstreamConnectStatuses.shift();
      if (status !== 200) { client.end('HTTP/1.1 ' + (status === 407 ? '407 Proxy Authentication Required' : '502 Upstream Proxy Rejected') + '\r\nConnection: close\r\n\r\n'); upstream.destroy(); return; }
      connected = true; client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      const remaining = response.subarray(end + 4); if (remaining.length) client.write(remaining); if (head?.length) upstream.write(head);
      upstream.pipe(client); client.pipe(upstream); upstream.on('end', () => client.end()); client.on('end', () => upstream.end());
    };
    upstream.on('data', onHeader);
  });
  server.requestTimeout = 10000; server.headersTimeout = 10000;
  return { metrics, async listen() { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); return 'http://127.0.0.1:' + server.address().port; }, async close() { for (const s of sockets) s.destroy(); if (server.listening) await new Promise(resolve => server.close(resolve)); for (let i = 0; i < 20 && sockets.size; i++) await new Promise(resolve => setTimeout(resolve, 10)); return { closed: !server.listening, socketsRemaining: sockets.size }; } };
}
module.exports = { createAuthenticatedConnectRelay };
