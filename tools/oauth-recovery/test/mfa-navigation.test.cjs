'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createMFAPage}=require('../lib/mfa-browser.cjs');
const credentials={email:'navigation@example.invalid',password:'SYNTHETIC_PASSWORD',totpSecret:'JBSWY3DPEHPK3PXP'};
for(const code of ['PROXY_CONNECT_FAILED','PROXY_AUTH_FAILED','TLS_ERROR','RATE_LIMITED','BROWSER_SESSION_SETUP_FAILED','INVALID_CREDENTIALS']){
 test('MFA wait stops on '+code+' before evaluating or submitting credentials',async()=>{
  let evaluated=0;const browser={navigate:async()=>{},throwIfFailed(){throw Error(code)},evaluate:async()=>{evaluated++;return null}};
  const start=Date.now();await assert.rejects(createMFAPage({browser,timeoutMS:10000}).login(credentials),new RegExp('^Error: '+code+'$'));
  assert.equal(evaluated,0);assert(Date.now()-start<1000);
 });
}
test('MFA wait rechecks navigation after evaluation before accepting success',async()=>{
 let failed=false;const browser={navigate:async()=>{},throwIfFailed(){if(failed)throw Error('TLS_ERROR')},evaluate:async expression=>{if(expression.includes('const visible'))return {origin:'https://chatgpt.com'};failed=true;return credentials.email}};
 await assert.rejects(createMFAPage({browser}).login(credentials),/TLS_ERROR/);
});
for(const code of ['OAUTH_TIMEOUT','USER_CANCELLED'])test('MFA wait preserves '+code+' abort reason',async()=>{
 const controller=new AbortController();controller.abort(Error(code));let evaluated=false;
 const browser={navigate:async()=>{},evaluate:async()=>{evaluated=true}};
 await assert.rejects(createMFAPage({browser,signal:controller.signal}).login(credentials),new RegExp(code));assert.equal(evaluated,false);
});
test('healthy MFA login still accepts a confirmed current session',async()=>{
 let checks=0;const browser={navigate:async url=>assert.equal(url,'https://chatgpt.com/'),throwIfFailed(){checks++},evaluate:async expression=>expression.includes('const visible')?{origin:'https://chatgpt.com'}:credentials.email};
 await createMFAPage({browser}).login(credentials);assert.equal(checks,2);
});
