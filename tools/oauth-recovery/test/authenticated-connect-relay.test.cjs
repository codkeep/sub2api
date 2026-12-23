'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), http = require('node:http'), net = require('node:net');
const { createAuthenticatedConnectRelay } = require('../lib/authenticated-connect-relay.cjs');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function clientExchange(url, target, payload = null, spoofHeader = false) {
  const u = new URL(url);
  return await new Promise((resolve, reject) => {
    const socket = net.connect(Number(u.port), u.hostname); let bytes = Buffer.alloc(0), headerDone = false, body = Buffer.alloc(0), status;
    const timer = setTimeout(() => { socket.destroy(); reject(Error('LOCAL_TIMEOUT')); }, 3000);
    socket.once('connect', () => socket.write('CONNECT ' + target + ' HTTP/1.1\r\nHost: ' + target + '\r\n' + (spoofHeader ? 'Proxy-Authorization: Basic FORGED_CLIENT_VALUE\r\n' : '') + '\r\n'));
    socket.on('data', b => {
      if (!headerDone) { bytes = Buffer.concat([bytes, b]); const end = bytes.indexOf('\r\n\r\n'); if (end < 0) return; status = Number(bytes.toString('latin1').match(/^HTTP\/1.1 (\d{3})/)?.[1]); body = bytes.subarray(end + 4); headerDone = true; if (status === 200 && payload) socket.write(payload); else { clearTimeout(timer); socket.destroy(); resolve({ status, body }); return; } }
      else body = Buffer.concat([body, b]);
      if (payload && body.length >= payload.length) { clearTimeout(timer); socket.destroy(); resolve({ status, body }); }
    }); socket.once('error', e => { clearTimeout(timer); reject(e); });
  });
}
test('CONNECT relay preauthenticates configured upstream and preserves opaque tunnel bytes', async () => {
  const sockets = new Set(), received = [];
  const upstream = http.createServer((req, res) => res.writeHead(403).end());
  upstream.on('connection', s => { sockets.add(s); s.once('close', () => sockets.delete(s)); });
  upstream.on('connect', (req, socket, head) => { received.push({ url: req.url, auth: req.headers['proxy-authorization'] }); if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('fake-user:fake-password').toString('base64')) { socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return; } socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) socket.write(head); socket.on('data', b => socket.write(b)); });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const relay = createAuthenticatedConnectRelay({ proxyURL: 'http://fake-user:fake-password@127.0.0.1:' + upstream.address().port, allowedHosts: ['fixture.invalid'] });
  try {
    const address = await relay.listen(), payload = Buffer.from([0, 1, 2, 255, 17, 22, 3, 3, 33]);
    const result = await clientExchange(address, 'fixture.invalid:443', payload, true);
    assert.equal(result.status, 200); assert(result.body.equals(payload)); assert.equal(received.length, 1);
    assert.equal(received[0].auth, 'Basic ' + Buffer.from('fake-user:fake-password').toString('base64')); assert.equal(received[0].url, 'fixture.invalid:443');
    const deniedHost = await clientExchange(address, 'outside.invalid:443'); assert.equal(deniedHost.status, 403);
    const deniedPort = await clientExchange(address, 'fixture.invalid:80'); assert.equal(deniedPort.status, 403); assert.equal(received.length, 1);
    assert.equal(relay.metrics.upstreamConnectsWithAuthentication, 1); assert.deepEqual(relay.metrics.upstreamConnectStatuses, [200]);
    assert(!JSON.stringify(relay.metrics).includes('fake-password')); assert(!JSON.stringify(relay.metrics).includes(received[0].auth));
  } finally { await relay.close(); for (const s of sockets) s.destroy(); await new Promise(resolve => upstream.close(resolve)); }
});


test('relay uses email templates in either auth field including password-only credentials', async () => {
  const email='fixture+percent%tag@example.invalid',seen=[],sockets=new Set();
  const upstream=http.createServer();upstream.on('connection',s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));});
  upstream.on('connect',(req,socket)=>{seen.push(req.headers['proxy-authorization']);socket.end('HTTP/1.1 200 Connection Established\r\n\r\n');});
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  try { for(const [userinfo,expected] of [['{email}:pw',email+':pw'],['fixture:{email}','fixture:'+email],[':{email}',':'+email],['{email}:{email}',email+':'+email]]) {
    const relay=createAuthenticatedConnectRelay({proxyURL:'http://'+userinfo+'@127.0.0.1:'+upstream.address().port,email,allowedHosts:['fixture.invalid']});
    try { const address=await relay.listen();assert.equal((await clientExchange(address,'fixture.invalid:443')).status,200);assert.equal(seen.at(-1),'Basic '+Buffer.from(expected).toString('base64'));assert.equal(relay.metrics.upstreamConnectsWithAuthentication,1);assert(!JSON.stringify(relay.metrics).includes(email)); } finally { await relay.close(); }
  }}finally{for(const s of sockets)s.destroy();await new Promise(resolve=>upstream.close(resolve));}
});
