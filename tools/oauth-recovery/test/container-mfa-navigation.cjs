'use strict';
const http=require('node:http'),assert=require('node:assert/strict'),path=require('node:path');
const {launchNativeBrowser,delay}=require(path.join(path.resolve(process.argv[2] || path.join(__dirname, '..')),'lib/native-cdp.cjs'));
(async()=>{
 const sockets=new Set(),targets=[];let status=200;const proxy=http.createServer();proxy.on('connection',s=>{sockets.add(s);s.once('close',()=>sockets.delete(s))});proxy.on('connect',(req,s)=>{targets.push(req.url);if(status!==200){s.end('HTTP/1.1 '+status+' Fixture\r\n\r\n');return}s.write('HTTP/1.1 200 Connection Established\r\n\r\n');s.once('data',()=>s.end('HTTP/1.1 400 Not TLS\r\nConnection: close\r\n\r\n'));});
 const page=http.createServer((req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<html><body>Local fixture<iframe src="https://auth.openai.com/"></iframe></body></html>'));
 await new Promise(r=>proxy.listen(0,'127.0.0.1',r));await new Promise(r=>page.listen(0,'127.0.0.1',r));
 const opts={chromePath:'/usr/bin/chromium',proxyURL:'http://127.0.0.1:'+proxy.address().port,noSandbox:true};let browser;const checks=[];
 try{
  let report={};browser=await launchNativeBrowser({...opts,report});await assert.rejects(browser.navigate('https://chatgpt.com/'),/START_ORIGIN_REJECTED/);await assert.rejects(browser.navigate('https://outside.invalid/'),/START_ORIGIN_REJECTED/);checks.push('default OAuth scope still rejects ChatGPT and unrelated origins');await browser.close();browser=null;
  report={};browser=await launchNativeBrowser({...opts,report,navigationOrigins:['https://auth.openai.com','https://chatgpt.com']});await assert.rejects(browser.navigate('https://chatgpt.com/'),/TLS_ERROR/);assert(targets.includes('chatgpt.com:443'));assert.equal(report.navigationFailureCode,'TLS_ERROR');assert(report.upstreamProxyConnectRelay.upstreamConnectStatuses.includes(200));assert(report.documentFailures.some(f=>/SSL|TLS/.test(f.category)));checks.push('rotation forwards ChatGPT CONNECT and retains strict TLS failure');await browser.close();browser=null;
  status=502;report={};browser=await launchNativeBrowser({...opts,report});await browser.send('Page.navigate',{url:'http://127.0.0.1:'+page.address().port},browser.rootSession);for(let n=0;n<40&&!targets.includes('auth.openai.com:443');n++)await delay(100);await delay(800);assert(targets.includes('auth.openai.com:443'));assert.equal(report.navigationFailureCode,undefined);browser.throwIfFailed();checks.push('failed iframe document does not fail root authorization');await browser.close();browser=null;
  assert.equal(report.upstreamProxyConnectRelayCleanup.closed,true);console.log(JSON.stringify({passed:checks.length,checks,realAccountRequests:0,externalNetwork:'none'}));
 }finally{await browser?.close();for(const s of sockets)s.destroy();page.closeAllConnections();await new Promise(r=>page.close(r));await new Promise(r=>proxy.close(r));}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
