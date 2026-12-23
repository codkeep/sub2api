'use strict';
// Real Linux Chromium + HTTP + SQLite, synthetic executor and identities only.
// Run with --network none. This is UI/storage evidence, NOT a real MFA rotation.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const { BatchStore } = require('../lib/batch-store.cjs');
const { BatchScheduler } = require('../lib/batch-scheduler.cjs');
const { createBatchHTTPServer } = require('../lib/batch-http-server.cjs');
const { launchNativeBrowser, delay } = require('../lib/native-cdp.cjs');

async function main() {
  assert.equal(process.platform, 'linux'); assert.equal(process.env.OAUTH_CONTAINER_RUNTIME, '1'); assert(fs.existsSync('/.dockerenv'));
  const out = path.resolve(process.argv[2] || '/output'); assert(fs.statSync(out).isDirectory());
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-ui-')), key = randomBytes(32), token = randomBytes(32).toString('base64url');
  const password = 'SYNTHETIC_WB_PASSWORD', proxyPassword = 'SYNTHETIC_WB_PROXY_PASSWORD';
  const seed = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', newSeed = 'KRSXG5DSNFXGOZLQKRSXG5DSNFXGOZLQ';
  const emails = ['wb+one@example.invalid', 'wb.two@example.invalid'];
  const report = { scope: 'Real Linux Chromium UI, SQLite, loopback API; synthetic executor; network none; no real account submitted', startedAt: new Date().toISOString(), checks: {}, steps: [], layouts: [], screenshots: [] };
  let store, scheduler, api, browser, endpoint, calls = [];
  const executor = async ({taskId,attemptId,credential,runtime,onProgress}) => {
    calls.push({ email: credential.email, operation: runtime.operation || 'login', noSandbox: runtime.noSandbox, timeoutMS: runtime.timeoutMS, proxyMatches: new URL(credential.proxyURL).hostname === 'proxy.example.invalid' && decodeURIComponent(new URL(credential.proxyURL).username) === 'user-' + credential.email });
    let seq = 0;
    for (const stage of ['container_start','browser_start','proxy_connect','email_submit','password_verify','mfa_verify', ...(runtime.operation === 'rotate-mfa' ? ['mfa_settings','mfa_disable','mfa_secret','mfa_confirm'] : ['token_exchange']), 'export_verify','cleanup']) {
      onProgress({ seq: ++seq, at: new Date().toISOString(), stage, state: 'started', details: {} });
      await delay(15);
      onProgress({ seq: ++seq, at: new Date().toISOString(), stage, state: 'succeeded', details: {} });
    }
    const resultPath = path.join(directory, 'attempts', taskId, attemptId, 'account.json');
    fs.mkdirSync(path.dirname(resultPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(resultPath, JSON.stringify({ fixture: true, operation: runtime.operation || 'login' }) + '\n', { flag: 'wx', mode: 0o600 });
    return {success:true,resultPath,...(runtime.operation === 'rotate-mfa' ? {newTotpSecret:newSeed} : {})};
  };
  async function start(port=0) {
    store = new BatchStore({directory,key}); scheduler = new BatchScheduler({store,executor,concurrency:store.getSettings().concurrency});
    api = createBatchHTTPServer({store,scheduler,token}); endpoint = await api.listen({port}); scheduler.start();
  }
  async function stop() { if(api) await api.close(); if(scheduler) await scheduler.stop(); if(store) store.close(); }
  const evaluate = expression => browser.evaluate(expression);
  async function wait(name,predicate,timeout=15000) {
    const start=Date.now(); for(;;) { try { if(await predicate()) {report.steps.push({name,elapsedMS:Date.now()-start});return;} } catch {}
      if(Date.now()-start>timeout)throw Error('UI_TIMEOUT_'+name); await delay(80); }
  }
  const fill = (id,value) => evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e||e.disabled)throw Error('FIELD_UNAVAILABLE_'+${JSON.stringify(id)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
  const click = id => evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e||e.disabled||!e.getClientRects().length)throw Error('BUTTON_UNAVAILABLE_'+${JSON.stringify(id)});e.click();return true;})()`);
  const clickText = pattern => evaluate(`(()=>{const r=new RegExp(${JSON.stringify(pattern)});const e=[...document.querySelectorAll('button')].find(e=>!e.disabled&&e.getClientRects().length&&r.test(e.textContent.trim()));if(!e)throw Error('BUTTON_TEXT_NOT_FOUND');e.click();return true;})()`);
  const submitFor = id => evaluate(`(()=>{const e=document.getElementById(${JSON.stringify(id)}),f=e&&e.closest('form');if(!f)throw Error('FORM_NOT_FOUND');f.requestSubmit();return true;})()`);
  async function connect() { await fill('access-token',token); await click('connect-button'); await wait('connected',()=>evaluate(`document.getElementById('connection-label').textContent.includes('已连接')`)); await evaluate('window.confirm=()=>true;true'); }
  async function screenshot(name) {
    const safe=await evaluate(`['access-token','accounts-input','proxy-template','retry-password','retry-totp','retry-proxy'].every(id=>!document.getElementById(id)||document.getElementById(id).value==='')`);
    assert(safe,'all credential inputs empty before capture');
    const capture=await browser.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false},browser.rootSession),bytes=Buffer.from(capture.data,'base64');
    fs.writeFileSync(path.join(out,name+'.png'),bytes,{flag:'wx',mode:0o600});report.screenshots.push({name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),syntheticOnly:true});
  }
  try {
    await start(); const port=Number(new URL(endpoint).port);
    browser=await launchNativeBrowser({chromePath:'/usr/bin/chromium',proxyURL:'http://127.0.0.1:9',noSandbox:true,report});
    await browser.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false},browser.rootSession);
    await browser.send('Page.navigate',{url:endpoint+'/'},browser.rootSession);
    await wait('ready',()=>evaluate(`document.readyState==='complete'&&!!document.getElementById('connect-button')`));
    await connect();
    report.checks.safeSandboxDefault=await evaluate(`document.getElementById('runtime-no-sandbox').checked===false`);
    await clickText('^代理$');
    await fill('proxy-template','http://user-{email}:'+proxyPassword+'@proxy.example.invalid:2260'); await submitFor('proxy-template');
    await wait('proxy_saved',()=>store.getSettings().proxyConfigured);
    report.checks.proxyInputCleared=await evaluate(`document.getElementById('proxy-template').value===''`);
    await clickText('^配置$'); await fill('runtime-timeout','123');
    await evaluate(`(()=>{const e=document.getElementById('runtime-no-sandbox');e.checked=true;e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`); await submitFor('runtime-timeout');
    await wait('runtime_saved',()=>store.getSettings().runtime.timeoutMS===123000&&store.getSettings().runtime.noSandbox===true);
    await click('tab-accounts'); await click('add-account-button');
    await wait('add_modal_open',()=>evaluate(`!!document.getElementById('accounts-input').closest('dialog[open]')`));
    await fill('accounts-input',emails.map(email=>[email,password,seed].join('----')).join('\n')); await submitFor('accounts-input');
    await wait('accounts_saved_without_jobs',()=>store.listAccounts().length===2);
    assert.equal(store.listTasks().length,0);assert.equal(calls.length,0);
    report.checks.importDoesNotExecute=true;
    report.checks.modalClosedAndCredentialsCleared=await evaluate(`!document.getElementById('accounts-input').closest('dialog').open&&document.getElementById('accounts-input').value===''`);
    await wait('accounts_list_visible',()=>evaluate(`document.querySelector('#accounts-body')?.textContent.includes(${JSON.stringify(emails[0])})`));
    await screenshot('accounts-desktop');
    await evaluate(`(()=>{const row=[...document.querySelectorAll('#accounts-body tr')].find(e=>e.textContent.includes(${JSON.stringify(emails[0])}));const b=row&&[...row.querySelectorAll('button')].find(e=>/换绑/.test(e.textContent));if(!b||b.disabled)throw Error('ROTATE_ROW_ACTION_MISSING');b.click();return true;})()`);
    await wait('rotation_succeeded',()=>store.listTasks().length===1&&store.listTasks()[0].status==='succeeded');
    const rotated=store.listTasks()[0];assert.equal(rotated.operation,'rotate-mfa');
    report.checks.rotationActionOnSavedAccount=true;
    await click('tab-accounts');
    await wait('second_account_action_ready',()=>evaluate(`(()=>{const row=[...document.querySelectorAll('#accounts-body tr')].find(e=>e.textContent.includes(${JSON.stringify(emails[1])}));return row&&[...row.querySelectorAll('button')].some(e=>!e.disabled&&/登录|OAuth/.test(e.textContent));})()`));
    await evaluate(`(()=>{const row=[...document.querySelectorAll('#accounts-body tr')].find(e=>e.textContent.includes(${JSON.stringify(emails[1])}));const b=[...row.querySelectorAll('button')].find(e=>/登录|OAuth/.test(e.textContent));b.click();return true;})()`);
    await wait('login_succeeded',()=>store.listTasks().length===2&&store.listTasks().every(task=>task.status==='succeeded'));
    report.checks.singleProxyConfigUsedForBothOperations=calls.length===2&&calls.every(call=>call.proxyMatches&&call.noSandbox&&call.timeoutMS===123000)&&calls[0].operation==='rotate-mfa'&&calls[1].operation==='login';
    const audit=store.listLogs({limit:10000}),logText=JSON.stringify(audit);
    for(const secret of [password,proxyPassword,seed,newSeed])assert(!logText.includes(secret));
    const completed=audit.find(event=>event.taskId===rotated.id&&event.stage==='completed');assert.equal(completed.submitted.newBinding.status,'verified');assert.equal(completed.submitted.newBinding.encryptedCredentialUpdated,true);
    report.checks.safeStepAuditPersisted=true;
    await clickText('^处理记录$');
    await wait('record_refresh_available',()=>evaluate(`!document.getElementById('refresh-button').disabled`)); await click('refresh-button');
    await wait('processing_records_visible',()=>evaluate(`document.querySelector('#tasks-body')?.textContent.includes(${JSON.stringify(emails[0])})&&document.querySelector('#tasks-body')?.textContent.includes(${JSON.stringify(emails[1])})`));
    await evaluate(`(()=>{const row=[...document.querySelectorAll('#tasks-body tr')].find(e=>e.textContent.includes(${JSON.stringify(emails[0])}));const b=row&&row.querySelector('[data-task-action="select"]');if(!b)throw Error('RECORD_DETAILS_ACTION_MISSING');b.click();return true;})()`);
    await wait('submitted_data_visible',()=>evaluate(`document.getElementById('stage-timeline').textContent.includes('[REDACTED]')&&document.getElementById('stage-timeline').textContent.includes('proxy.example.invalid')`));
    report.checks.stepAuditVisibleInUI=true; await screenshot('records-desktop');
    for(const width of [375,768,1024,1440,1920]) {
      await browser.send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<500},browser.rootSession);
      for(const [name,id] of [['账户列表','tab-accounts'],['代理','tab-proxy'],['配置','tab-config'],['处理记录','tab-records']]) {await click(id);const layout=await evaluate(`({viewport:window.innerWidth,documentWidth:document.documentElement.scrollWidth})`);report.layouts.push({width,section:name,...layout});assert(layout.documentWidth<=layout.viewport+1,'no page overflow '+width+' '+name);}
      if(width===375) await screenshot('records-mobile');
    }
    const beforeTasks=store.listTasks().length,beforeLogs=store.listLogs({limit:10000}).length;
    await stop(); await start(port);
    assert.equal(store.listAccounts().length,2);assert.equal(store.listTasks().length,beforeTasks);assert.equal(store.listLogs({limit:10000}).length,beforeLogs);assert.equal(store.getSettings().runtime.timeoutMS,123000);assert(store.getSettings().proxyConfigured);
    await browser.send('Page.navigate',{url:endpoint+'/'},browser.rootSession);await wait('reloaded',()=>evaluate(`document.readyState==='complete'&&document.getElementById('connection-label').textContent.includes('尚未连接')`)); await connect();
    await wait('reopened_accounts_visible',()=>evaluate(`document.querySelector('#accounts-body')?.textContent.includes(${JSON.stringify(emails[0])})`));
    report.checks.databaseAndSettingsSurviveRestart=true;report.checks.refreshRequiresToken=await evaluate(`document.getElementById('access-token').value===''`);
    report.checks.noCredentialsInDOM=await evaluate(`!document.body.textContent.includes(${JSON.stringify(password)})&&!document.body.textContent.includes(${JSON.stringify(proxyPassword)})&&!document.body.textContent.includes(${JSON.stringify(seed)})&&!document.body.textContent.includes(${JSON.stringify(newSeed)})`);
    assert(Object.values(report.checks).every(Boolean));report.passed=true;
  } catch(error) {
    report.passed=false;report.error={name:error.name,code:error.code||null,message:error.message};
    try{report.failureDOM=await evaluate(`({title:document.title,notice:document.getElementById('notice-text')?.textContent,connection:document.getElementById('connection-label')?.textContent,visibleButtons:[...document.querySelectorAll('button')].filter(e=>e.getClientRects().length).map(e=>({id:e.id,text:e.textContent.trim(),disabled:e.disabled}))})`);}catch{}
    process.exitCode=1;
  } finally {
    try{await browser?.close();}catch{report.passed=false;process.exitCode=1;}await stop();key.fill(0);fs.rmSync(directory,{recursive:true,force:true});
    report.finishedAt=new Date().toISOString();report.executorCalls=calls;fs.writeFileSync(path.join(out,'verification.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log(JSON.stringify({passed:report.passed,checks:report.checks,error:report.error||null,layoutChecks:report.layouts.length}));
  }
}
main().catch(()=>{console.error('WORKBENCH_UI_HARNESS_FAILED');process.exitCode=1;});
