'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomBytes}=require('node:crypto');
const {expandProxyTemplate}=require('../web/proxy-template.js'),{proxyForEmail}=require('../web/app.js'),{BatchStore}=require('../lib/batch-store.cjs'),{BatchScheduler}=require('../lib/batch-scheduler.cjs'),{createBatchHTTPServer}=require('../lib/batch-http-server.cjs');
const credential=email=>({email,password:'FAKE_ONLY_PASSWORD',totpSecret:'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',proxyURL:'http://user-{email}:pass-{email}@127.0.0.1:2260'});
const auth=url=>{const u=new URL(url);return[decodeURIComponent(u.username),decodeURIComponent(u.password)];};
function fixture(fn){const directory=fs.mkdtempSync(path.join(os.tmpdir(),'proxy-template-test-')),key=randomBytes(32),store=new BatchStore({directory,key});return Promise.resolve().then(()=>fn(store)).finally(()=>{store.close();key.fill(0);fs.rmSync(directory,{recursive:true,force:true});});}
test('all proxy auth positions expand email once with safe URL encoding',()=>{
 for(const email of ['fixture+one@example.invalid','fixture+two@example.invalid','percent%tag@example.invalid'])for(const [template,expected]of[
 ['http://{email}:FAKE%40%3A%25@127.0.0.1:2260',[email,'FAKE@:%']],
 ['http://fixture:{email}@127.0.0.1:2260',['fixture',email]],
 ['http://user-{email}:pass-%7Bemail%7D@127.0.0.1:2260',['user-'+email,'pass-'+email]],
 ['http://:{email}@127.0.0.1:2260',['',email]],
 ['http://{email}-{email}:pw@127.0.0.1:2260',[email+'-'+email,'pw']]]){
 const result=expandProxyTemplate(template,email);assert.deepEqual(auth(result),expected);assert.equal(proxyForEmail(template,email),result);assert.equal(expandProxyTemplate(result,email),result);assert.equal(new URL(result).hostname,'127.0.0.1');}
 assert.equal(expandProxyTemplate('http://127.0.0.1:2260'),'http://127.0.0.1:2260/');
});
test('proxy templates reject host/path tokens, invalid encoding and control bytes without leaking secrets',()=>{
 for(const value of ['http://{email}:2260','http://127.0.0.1:2260/{email}','http://127.0.0.1:2260?x={email}','http://127.0.0.1:2260#{email}','socks5://user:pw@127.0.0.1:2260','http://fixture:FAKE_PRIVATE%zz@127.0.0.1:2260','http://fixture:FAKE_PRIVATE%0d%0a@127.0.0.1:2260'])assert.throws(()=>expandProxyTemplate(value,'fixture@example.invalid'),e=>e.code==='PROXY_TEMPLATE_INVALID'&&!String(e).includes('FAKE_PRIVATE'));
 assert.throws(()=>expandProxyTemplate('http://{email}:pw@127.0.0.1:2260'),{code:'PROXY_TEMPLATE_INVALID'});
});
test('store resolves direct API input, saved selections and retry replacements per account',()=>fixture(store=>{
 const first=credential('first+tag@example.invalid'),second=credential('second@example.invalid');const tasks=store.addTasks([first,second]);
 const one=store.claimNext(),two=store.claimNext();for(const work of [one,two])assert.deepEqual(auth(work.credential.proxyURL),['user-'+work.credential.email,'pass-'+work.credential.email]);
 for(const work of [one,two])store.finishAttempt(work.task.id,work.attempt.id,{status:'failed',errorCode:'INVALID_CREDENTIALS'});
 // Legacy encrypted records may contain a template rather than a resolved URL.
 store.db.prepare('UPDATE tasks SET credential=? WHERE id=?').run(store._encrypt(JSON.stringify(first),tasks[0].id),tasks[0].id);
 assert.deepEqual(auth(store.rotationAccounts({taskIds:[tasks[0].id]})[0].proxyURL),['user-'+first.email,'pass-'+first.email]);
 store.retryTasks([tasks[0].id],{credentials:{[tasks[0].id]:{proxyURL:'http://retry-{email}:{email}@127.0.0.1:2260'}}});
 const retry=store.claimNext();assert.deepEqual(auth(retry.credential.proxyURL),['retry-'+first.email,first.email]);
 assert(!JSON.stringify(store.listTasks()).includes('pass-'));assert(!JSON.stringify(store.listTasks()).includes('proxyURL'));
}));
test('HTTP login, rotate and retry routes all expand auth templates on the server',()=>fixture(async store=>{
 const scheduler=new BatchScheduler({store,executor:async()=>{throw Error('NOT_RUN');}}),token='fixture-token-not-real-'.repeat(3),api=createBatchHTTPServer({store,scheduler,token});
 try{const endpoint=await api.listen(),headers={authorization:'Bearer '+token,'content-type':'application/json'};const post=async(url,body)=>{const response=await fetch(endpoint+url,{method:'POST',headers,body:JSON.stringify(body)});assert(response.ok);return response.json();};
 const login=await post('/api/tasks',{accounts:[credential('api-login@example.invalid')]});const w=store.claimNext();assert.deepEqual(auth(w.credential.proxyURL),['user-'+w.credential.email,'pass-'+w.credential.email]);store.finishAttempt(w.task.id,w.attempt.id,{status:'failed',errorCode:'INVALID_CREDENTIALS'});
 await post('/api/tasks/'+login.tasks[0].id+'/retry',{credential:{proxyURL:'http://{email}:{email}@127.0.0.1:2260'}});const retry=store.claimNext();assert.deepEqual(auth(retry.credential.proxyURL),[retry.credential.email,retry.credential.email]);store.finishAttempt(retry.task.id,retry.attempt.id,{status:'cancelled'});
 const rotation=await post('/api/mfa/rotate',{accounts:[credential('api-rotate@example.invalid')]});const m=store.claimNext();assert.equal(m.task.id,rotation.tasks[0].id);assert.deepEqual(auth(m.credential.proxyURL),['user-'+m.credential.email,'pass-'+m.credential.email]);store.finishAttempt(m.task.id,m.attempt.id,{status:'cancelled'});
 const shared=await fetch(endpoint+'/proxy-template.js');assert.equal(shared.status,200);assert((await shared.text()).includes('expandProxyTemplate'));
 }finally{await api.close();await scheduler.stop();}
}));
