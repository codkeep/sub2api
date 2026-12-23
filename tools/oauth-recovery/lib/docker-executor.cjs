'use strict';
// Scheduler-host Docker lifecycle only. Each account/attempt receives an isolated
// Linux worker, private output directory and stdin. No browser or HTTP on host.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{createHash}=require('node:crypto');
const {normalizeProgress}=require('./progress.cjs');
const SAFE_ID=/^[A-Za-z0-9_-]{1,80}$/;
function coded(code){const e=Error(code);e.code=code;return e;}
function command(exe,args,{input,timeoutMS=15000,maxBytes=262144}={}){return new Promise(resolve=>{let out=Buffer.alloc(0),errBytes=0,settled=false,timedOut=false;const p=spawn(exe,args,{windowsHide:true,stdio:['pipe','pipe','pipe']}),timer=setTimeout(()=>{timedOut=true;p.kill('SIGKILL')},timeoutMS);const finish=result=>{if(settled)return;settled=true;clearTimeout(timer);resolve({...result,timedOut,stdout:out.toString('utf8'),stderrBytes:errBytes})};p.stdout.on('data',b=>{if(out.length+b.length<=maxBytes)out=Buffer.concat([out,b]);else p.kill('SIGKILL')});p.stderr.on('data',b=>errBytes+=b.length);p.stdin.on('error',()=>{});p.stdin.end(input);p.once('error',()=>finish({exitCode:null,errorCode:'DOCKER_UNAVAILABLE'}));p.once('close',exitCode=>finish({exitCode}));});}
function createDockerExecutor({directory,sourceDirectory=path.resolve(__dirname,'..'),dockerPath='docker',testWorker=false}){
 if(typeof testWorker!=='boolean')throw coded('BATCH_INPUT_REJECTED');
 const entryFor = runtime => testWorker ? '/app/test/batch-container-worker.cjs' : runtime?.operation === 'rotate-mfa' ? '/app/container-rotate.cjs' : '/app/container-run.cjs';
 const root=fs.realpathSync(directory),source=fs.realpathSync(sourceDirectory),instance=createHash('sha256').update(root).digest('hex').slice(0,24);
 if(!fs.statSync(root).isDirectory()||!fs.statSync(path.join(source,'container-run.cjs')).isFile())throw coded('BATCH_INPUT_REJECTED');
 async function inspectOwned(name,taskId,attemptId){const r=await command(dockerPath,['container','inspect','--format','{{json .Config.Labels}}',name]);if(r.exitCode!==0){const listed=await command(dockerPath,['ps','-a','--filter','name=^/'+name+'$','--format','{{.ID}}']);if(listed.exitCode===0&&!listed.stdout.trim())return null;throw coded('CONTAINER_CLEANUP_FAILED');}let labels;try{labels=JSON.parse(r.stdout)}catch{throw coded('CONTAINER_CLEANUP_FAILED')};if(labels['oauth.batch.store']!==instance||taskId&&labels['oauth.batch.task']!==taskId||attemptId&&labels['oauth.batch.attempt']!==attemptId)throw coded('CONTAINER_CLEANUP_FAILED');return labels;}
 async function removeOwned(name,taskId,attemptId,{graceful=false}={}){if(!await inspectOwned(name,taskId,attemptId))return true;if(graceful)await command(dockerPath,['stop','--time','5',name],{timeoutMS:10000});if(await inspectOwned(name,taskId,attemptId))await command(dockerPath,['rm','-f',name],{timeoutMS:15000});return!await inspectOwned(name,taskId,attemptId);}
 const execute=async({taskId,attemptId,credential,runtime={},signal,onProgress=()=>{}})=>{
  if(!SAFE_ID.test(taskId)||!SAFE_ID.test(attemptId))throw coded('BATCH_INPUT_REJECTED');
  let lastProgressSeq=0,lastWorkerSeq=0;const emit=(stage,state,details={},errorCode)=>{const e=normalizeProgress({schema:'oauth-progress-v1',seq:++lastProgressSeq,at:new Date().toISOString(),stage,state,details,errorCode});if(e)onProgress(e);};
  emit('container_start','started');
  const taskRoot=path.join(root,'attempts',taskId),output=path.join(taskRoot,attemptId);fs.mkdirSync(taskRoot,{recursive:true,mode:0o700});if(fs.existsSync(output))throw coded('BATCH_RESULT_PATH_REJECTED');fs.mkdirSync(output,{mode:0o700});if(fs.realpathSync(output)!==output||fs.lstatSync(taskRoot).isSymbolicLink())throw coded('BATCH_RESULT_PATH_REJECTED');
  const image=runtime.image||'sub2api-oauth-headless:dev-v1';if(typeof image!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,511}$/.test(image))throw coded('BATCH_INPUT_REJECTED');const timeoutMS=runtime.timeoutMS||240000;if(!Number.isInteger(timeoutMS)||timeoutMS<10000||timeoutMS>300000)throw coded('BATCH_INPUT_REJECTED');
  const check=await command(dockerPath,['image','inspect','--format','{{.Id}}',image]);if(check.errorCode)throw coded('DOCKER_UNAVAILABLE');if(check.exitCode!==0)throw coded('DOCKER_IMAGE_UNAVAILABLE');if(signal?.aborted)return{success:false,errorCode:'TASK_CANCELLED'};
  const name='oauth-batch-'+instance.slice(0,8)+'-'+attemptId.toLowerCase();
  const args=['create','-i','--name',name,'--label','oauth.batch.store='+instance,'--label','oauth.batch.task='+taskId,'--label','oauth.batch.attempt='+attemptId,'--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','2g','--cpus','2','--pids-limit','256','--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=768m,uid=1000,gid=1000,mode=700','--mount',`type=bind,source=${source},target=/app,readonly`,'--mount',`type=bind,source=${output},target=/output`,'-e','OAUTH_CONTAINER_RUNTIME=1','-e','HOME=/tmp','--workdir','/app',image,'node',entryFor(runtime)];
  if(testWorker)args.splice(1,0,'--network','none');
  const created=await command(dockerPath,args,{timeoutMS:30000});
  if(created.exitCode!==0||created.timedOut||!/^[a-f0-9]{64}$/.test(created.stdout.trim())){let cleaned=false;try{cleaned=await removeOwned(name,taskId,attemptId)}catch{}fs.writeFileSync(path.join(output,'creation.json'),JSON.stringify({taskId,attemptId,containerName:name,creationConfirmed:false,creationTimedOut:created.timedOut,containerCleanupConfirmed:cleaned&&!created.timedOut,needsOwnedLabelRecovery:created.timedOut||!cleaned},null,2)+'\n',{flag:'wx',mode:0o600});return{success:false,errorCode:created.timedOut||!cleaned?'CONTAINER_CLEANUP_FAILED':created.errorCode||'DOCKER_START_FAILED'};}
  try{if(!await inspectOwned(name,taskId,attemptId))return{success:false,errorCode:'CONTAINER_CLEANUP_FAILED'};}catch{try{await removeOwned(name,taskId,attemptId)}catch{}return{success:false,errorCode:'CONTAINER_CLEANUP_FAILED'};}
  if(signal?.aborted){const removed=await removeOwned(name,taskId,attemptId);return{success:false,errorCode:removed?'TASK_CANCELLED':'CONTAINER_CLEANUP_FAILED'};}
  emit('container_start','succeeded');
  const payload=runtime.operation === 'rotate-mfa'
    ? { mode: 'rotate-mfa', attemptId, rotationKey: credential.rotationKey, email: credential.email, password: credential.password, totpSecret: credential.totpSecret, proxyURL: credential.proxyURL, chromePath: '/usr/bin/chromium', outputDirectory: '/output', timeoutMS, noSandbox: runtime.noSandbox === true }
    : { mode: 'login', requireChallenge: false, email: credential.email, password: credential.password, totpSecret: credential.totpSecret, proxyURL: credential.proxyURL, chromePath: '/usr/bin/chromium', outputDirectory: '/output', timeoutMS, noSandbox: runtime.noSandbox === true, httpContinuation: runtime.httpContinuation !== false, transport: runtime.transport || 'native' };
  let timedOut=false,protocolError=false,cancelPromise,stderrBytes=0,eventCount=0,workerSummary=null,buffer='',processError=false;const deadline=setTimeout(()=>{timedOut=true;cancel()},timeoutMS+20000);let child;
  const cancel=()=>{if(!cancelPromise)cancelPromise=(async()=>{try{await removeOwned(name,taskId,attemptId,{graceful:true})}catch{}if(child&&child.exitCode===null)child.kill('SIGKILL')})();};
  const handleLine=line=>{if(!line.trim())return;let value;try{value=JSON.parse(line)}catch{return}if(value?.schema==='oauth-progress-v1'){if(++eventCount>4000){protocolError=true;cancel();return}const event=normalizeProgress(value);if(!event||event.seq<=lastWorkerSeq){protocolError=true;cancel();return}lastWorkerSeq=event.seq;event.seq=++lastProgressSeq;try{onProgress(event)}catch{protocolError=true;cancel()}}else if(value&&typeof value==='object'&&typeof value.operationSucceeded==='boolean')workerSummary={operationSucceeded:value.operationSucceeded,pureDockerChallengeToJSONVerified:value.pureDockerChallengeToJSONVerified===true,errorCode:typeof value.error==='string'&&/^[A-Z0-9_]{1,100}$/.test(value.error)?value.error:null};};
  signal?.addEventListener('abort',cancel,{once:true});
  let exitCode;
  try{exitCode=await new Promise(resolve=>{child=spawn(dockerPath,['start','--attach','--interactive',name],{windowsHide:true,stdio:['pipe','pipe','pipe']});child.stdout.on('data',b=>{buffer+=b.toString('utf8');if(buffer.length>131072){protocolError=true;cancel();return}let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);handleLine(line)}});child.stderr.on('data',b=>stderrBytes+=b.length);child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(payload));child.once('error',()=>{processError=true;resolve(null)});child.once('close',code=>resolve(code));if(signal?.aborted)cancel();});if(buffer)handleLine(buffer);}
  finally{clearTimeout(deadline);signal?.removeEventListener('abort',cancel);payload.password='';payload.totpSecret='';payload.proxyURL='';if(cancelPromise)await cancelPromise;}
  let cleaned=false;try{cleaned=await removeOwned(name,taskId,attemptId)}catch{};
  const lifecycle={schema:'oauth-batch-attempt-v1',taskId,attemptId,image,imageID:check.stdout.trim(),exitCode,stderrBytes,eventCount,timedOut,cancelled:signal?.aborted===true,containerRemoved:cleaned,hostBrowserOrHTTPUsed:false,finishedAt:new Date().toISOString()};
  fs.writeFileSync(path.join(output,'lifecycle.json'),JSON.stringify(lifecycle,null,2)+'\n',{flag:'wx',mode:0o600});
  if(!cleaned)return{success:false,errorCode:'CONTAINER_CLEANUP_FAILED'};if(signal?.aborted)return{success:false,errorCode:'TASK_CANCELLED'};if(timedOut)return{success:false,errorCode:'WORKER_TIMEOUT'};if(processError)return{success:false,errorCode:'DOCKER_START_FAILED'};if(protocolError)return{success:false,errorCode:'WORKER_PROTOCOL_INVALID'};
  const verification=path.join(output,'verification.json');let result;try{const info=fs.lstatSync(verification);if(!info.isFile()||info.isSymbolicLink()||info.size>4*1024*1024)throw Error();result=JSON.parse(fs.readFileSync(verification,'utf8'));}catch{return{success:false,errorCode:exitCode===0?'WORKER_REPORT_MISSING':'DOCKER_PROCESS_FAILED'}};
  if((result.fixture===true)!==testWorker)return{success:false,errorCode:'WORKER_RESULT_INVALID'};
  const failureEvidence=await safeFailureEvidence(output,result.failureEvidence);
  const errorCode=typeof result.error==='string'&&/^[A-Z0-9_]{1,100}$/.test(result.error)?result.error:workerSummary?.errorCode;
  const operationPassed = runtime.operation === 'rotate-mfa'
    ? result.rotationVerified === true && result.jsonGenerated === true && result.cleanup?.passed === true && result.operationSucceeded === true
    : (result.pureDockerChallengeToJSONVerified === true || result.containerOAuthToJSONVerified === true && result.genuineChallengeObserved === false) && result.jsonGenerated === true && result.cleanup?.passed === true;
  if(exitCode!==0 || !operationPassed){if(typeof result.failureStage==='string'){const failed=normalizeProgress({schema:'oauth-progress-v1',seq:lastProgressSeq+1,at:new Date().toISOString(),stage:result.failureStage,state:'failed',errorCode:errorCode||'WORKER_RESULT_INVALID',details:{exitCode:Number.isInteger(exitCode)?exitCode:1}});if(failed)onProgress(failed);}return{success:false,errorCode:errorCode||'WORKER_RESULT_INVALID',failureEvidence};}
  const artifact=path.join(output,'account.json');let newTotpSecret;
  try {
    const stat=fs.lstatSync(artifact); if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)throw Error();
    const bytes=fs.readFileSync(artifact),hash=createHash('sha256').update(bytes).digest('hex'),json=JSON.parse(bytes.toString('utf8'));
    if(hash!==result.artifact?.sha256||bytes.length!==result.artifact?.bytes)throw Error();
    if(runtime.operation === 'rotate-mfa') {
      const c=json.accounts?.[0]?.credentials;
      if(json.type!=='sub2api-mfa-rotation'||json.version!==1||json.accounts?.length!==1||c?.email?.toLowerCase()!==credential.email.toLowerCase()||typeof c?.totp_secret!=='string'||!/^[A-Z2-7]{16,256}$/.test(c.totp_secret))throw Error();
      newTotpSecret=c.totp_secret;
    } else {
      const c=json.accounts?.[0]?.credentials;
      if(json.type!=='sub2api-data'||json.version!==1||json.accounts?.length!==1||c?.email?.toLowerCase()!==credential.email.toLowerCase()||['access_token','refresh_token','id_token'].some(k=>typeof c[k]!=='string'||!c[k].trim())||!Number.isFinite(Date.parse(c.expires_at))||Date.parse(c.expires_at)<=Date.now())throw Error();
    }
  } catch { return{success:false,errorCode:'WORKER_RESULT_INVALID',failureEvidence}; }
  return{success:true,resultPath:artifact,failureEvidence,newTotpSecret};
 };
 async function safeFailureEvidence(output,meta){if(!meta||typeof meta!=='object')return{available:false,redacted:true,reasonCode:'SCREENSHOT_NOT_AVAILABLE'};if(!meta.available)return{available:false,redacted:true,reasonCode:/^[A-Z0-9_]{1,100}$/.test(meta.reasonCode||'')?meta.reasonCode:'SCREENSHOT_NOT_AVAILABLE'};if(meta.filename!=='failure.png'||meta.redacted!==true)return{available:false,redacted:true,reasonCode:'SCREENSHOT_NOT_AVAILABLE'};const file=path.join(output,'failure.png');try{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16*1024*1024)throw Error();const bytes=fs.readFileSync(file);if(createHash('sha256').update(bytes).digest('hex')!==meta.sha256||bytes.length!==meta.bytes)throw Error();return{available:true,filename:'failure.png',redacted:true,sha256:meta.sha256,bytes:meta.bytes,capturedAt:meta.capturedAt,stage:meta.stage};}catch{return{available:false,redacted:true,reasonCode:'SCREENSHOT_NOT_AVAILABLE'}}}
 execute.recoverOwnedContainers=async()=>{const r=await command(dockerPath,['ps','-a','--filter','label=oauth.batch.store='+instance,'--format','{{.Names}}']);if(r.errorCode||r.exitCode!==0)throw coded('DOCKER_UNAVAILABLE');let count=0;for(const name of r.stdout.trim().split(/\r?\n/).filter(Boolean)){if(!/^oauth-batch-[a-z0-9_-]+$/.test(name))throw coded('CONTAINER_CLEANUP_FAILED');const labels=await inspectOwned(name);if(labels){if(!await removeOwned(name,labels['oauth.batch.task'],labels['oauth.batch.attempt'],{graceful:true}))throw coded('CONTAINER_CLEANUP_FAILED');count++}}return{removedOwnedContainers:count}};
 execute.preflight=async()=>{if(process.platform==='linux'&&typeof process.getuid==='function'&&process.getuid()!==1000)throw coded('WORKER_UID_MISMATCH');const r=await command(dockerPath,['version','--format','{{.Server.Os}}/{{.Server.Arch}}']);if(r.exitCode!==0)throw coded('DOCKER_UNAVAILABLE');return{dockerServer:r.stdout.trim()}};
 execute.directory=root;return execute;
}
module.exports={createDockerExecutor};
