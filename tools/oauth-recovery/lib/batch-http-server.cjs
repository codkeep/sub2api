'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');const{timingSafeEqual,createHash}=require('node:crypto');
const {explainError}=require('./errors-zh.cjs');const {STAGES}=require('./progress.cjs');
function fail(code){const e=Error(code);e.code=code;return e;}
function createBatchHTTPServer({store,scheduler,token,webDirectory=path.resolve(__dirname,'../web')}){
 if(typeof token!=='string'||token.length<32||token.length>256||/[\r\n\x00]/.test(token))throw fail('API_UNAUTHORIZED');const expected=Buffer.from(token),publicRoot=path.resolve(webDirectory);let endpoint='';
 const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
 const authorize=req=>{const value=String(req.headers.authorization||'');if(!value.startsWith('Bearer '))return false;const supplied=Buffer.from(value.slice(7));return supplied.length===expected.length&&timingSafeEqual(supplied,expected);};
 async function body(req){let size=0;const chunks=[];for await(const b of req){size+=b.length;if(size>1024*1024)throw fail('BATCH_LIMIT_EXCEEDED');chunks.push(b)}try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value}catch{throw fail('API_BAD_REQUEST')}}
 const snapshot=()=>typeof scheduler.getState==='function'?scheduler.getState():{concurrency:scheduler.concurrency,activeCount:scheduler.activeCount??scheduler.active?.size??0,maxConcurrency:scheduler.maxConcurrency||8,running:scheduler.running!==false};
 function taskOrThrow(id){const task=store.getTask(id);if(!task)throw fail('BATCH_TASK_NOT_FOUND');return task;}
 function attemptOrThrow(taskId,attemptId){taskOrThrow(taskId);const attempt=store.listAttempts(taskId).find(x=>x.id===attemptId);if(!attempt)throw fail('BATCH_TASK_NOT_FOUND');return attempt;}
 function safeArtifact(file,{filename,sha256,maxBytes}){if(!file||typeof file!=='string')throw fail('RESULT_NOT_AVAILABLE');const absolute=path.resolve(file),root=fs.realpathSync(store.directory);if(!absolute.startsWith(root+path.sep)||path.basename(absolute)!==filename)throw fail('BATCH_RESULT_PATH_REJECTED');const stat=fs.lstatSync(absolute);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxBytes||fs.realpathSync(absolute)!==absolute)throw fail('BATCH_RESULT_PATH_REJECTED');const bytes=fs.readFileSync(absolute);if(sha256&&createHash('sha256').update(bytes).digest('hex')!==sha256)throw fail('BATCH_RESULT_PATH_REJECTED');return bytes;}
 const server=http.createServer(async(req,res)=>{
  try{
   res.setHeader('x-content-type-options','nosniff');res.setHeader('referrer-policy','no-referrer');res.setHeader('x-frame-options','DENY');res.setHeader('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
   const address=server.address(),port=address&&typeof address==='object'?address.port:0,host=String(req.headers.host||'');if(!['127.0.0.1:'+port,'localhost:'+port].includes(host))throw fail('API_UNAUTHORIZED');
   const url=new URL(req.url,'http://'+host);if(url.username||url.password||url.hash)throw fail('API_BAD_REQUEST');
   if(req.headers.origin&&req.headers.origin!=='http://'+host)throw fail('API_UNAUTHORIZED');
   if(url.pathname.startsWith('/api/')){
    if(!authorize(req))return json(res,401,{error:explainError('API_UNAUTHORIZED')});
    const method=req.method;
    if(method==='GET'&&url.pathname==='/api/state')return json(res,200,{tasks:store.listTasks(),scheduler:snapshot(),stages:STAGES});
    if(method==='POST'&&url.pathname==='/api/tasks'){const input=await body(req);return json(res,201,{tasks:await scheduler.enqueue(input.accounts,input.runtime||{})});}
    if(method==='POST'&&url.pathname==='/api/concurrency'){const input=await body(req);await scheduler.setConcurrency(input.concurrency);return json(res,200,{scheduler:snapshot()});}
    if(method==='POST'&&url.pathname==='/api/retry-failed'){await body(req);const ids=store.listTasks().filter(t=>['failed','interrupted','cancelled'].includes(t.status)&&t.attemptCount<5&&t.lastError?.retryable!==false).map(t=>t.id);return json(res,200,{tasks:ids.length?await scheduler.retry(ids):[]});}
    const match=url.pathname.match(/^\/api\/tasks\/([A-Za-z0-9_-]{1,80})(?:\/(retry|cancel|download|attempts)(?:\/([A-Za-z0-9_-]{1,80})\/(screenshot))?)?$/);if(!match)throw fail('BATCH_TASK_NOT_FOUND');const[,id,action,attemptId,last]=match;
    if(method==='GET'&&!action){const task=taskOrThrow(id),attempts=store.listAttempts(id).map(a=>({...a,error:a.errorCode?explainError(a.errorCode):null})),queryAttempt=url.searchParams.get('attemptId');if(queryAttempt&&!attempts.some(a=>a.id===queryAttempt))throw fail('BATCH_TASK_NOT_FOUND');const events=store.listEvents(id,{...(queryAttempt?{attemptId:queryAttempt}:{}),limit:1000});return json(res,200,{task,attempts,events});}
    if(method==='POST'&&action==='retry'){taskOrThrow(id);const input=await body(req),options=input.credential?{credentials:{[id]:input.credential}}:{};return json(res,200,{tasks:await scheduler.retry([id],options)});}
    if(method==='POST'&&action==='cancel'){await body(req);taskOrThrow(id);await scheduler.cancel(id);return json(res,200,{ok:true});}
    if(method==='GET'&&action==='download'){const task=taskOrThrow(id);if(!task.resultAvailable)throw fail('RESULT_NOT_AVAILABLE');const bytes=safeArtifact(store.getResultPath(id),{filename:'account.json',maxBytes:1024*1024});res.writeHead(200,{'content-type':'application/json','content-disposition':'attachment; filename="oauth-account-'+id+'.json"','cache-control':'no-store'});res.end(bytes);return;}
    if(method==='GET'&&action==='attempts'&&last==='screenshot'){const attempt=attemptOrThrow(id,attemptId),meta=attempt.failureEvidence;if(!meta?.available||!meta.redacted||meta.filename!=='failure.png')throw fail('SCREENSHOT_NOT_AVAILABLE');const file=path.join(store.directory,'attempts',id,attemptId,'failure.png'),bytes=safeArtifact(file,{filename:'failure.png',sha256:meta.sha256,maxBytes:16*1024*1024});if(bytes.length!==meta.bytes)throw fail('BATCH_RESULT_PATH_REJECTED');res.writeHead(200,{'content-type':'image/png','cache-control':'no-store','content-disposition':'inline; filename="failure.png"'});res.end(bytes);return;}
    throw fail('API_BAD_REQUEST');
   }
   if(req.method!=='GET')throw fail('API_BAD_REQUEST');const table={'/':['index.html','text/html; charset=utf-8'],'/index.html':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8']},file=table[url.pathname];if(!file){res.writeHead(404).end();return;}const absolute=path.join(publicRoot,file[0]);res.writeHead(200,{'content-type':file[1],'cache-control':'no-store'});res.end(fs.readFileSync(absolute));
  }catch(e){if(res.headersSent){res.destroy();return;}const code=typeof e.code==='string'?e.code:'API_INTERNAL_ERROR',known=explainError(code),status=code==='API_UNAUTHORIZED'?401:code==='BATCH_TASK_NOT_FOUND'||code==='SCREENSHOT_NOT_AVAILABLE'||code==='RESULT_NOT_AVAILABLE'?404:/LOCKED|BUSY|RETRY_NOT_ALLOWED|ATTEMPT_LIMIT/.test(code)?409:code==='API_INTERNAL_ERROR'?500:400;json(res,status,{error:known});}
 });
 server.requestTimeout=15000;server.headersTimeout=15000;server.maxRequestsPerSocket=100;
 return{server,async listen({port=0,host='127.0.0.1'}={}){if(host!=='127.0.0.1')throw fail('API_UNAUTHORIZED');await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve)});endpoint='http://127.0.0.1:'+server.address().port;return endpoint;},async close(){if(server.listening)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});return{closed:!server.listening};}};
}
module.exports={createBatchHTTPServer};
