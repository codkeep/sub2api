'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto');
const{createNativeHTTPContinuation}=require('../lib/native-http-continuation.cjs');
const enabled=process.platform==='linux'&&process.env.OAUTH_CONTAINER_RUNTIME==='1';
const cookie={name:'cf_clearance',value:'synthetic-server-value-not-real',domain:'.auth.openai.com',path:'/',secure:true,httpOnly:true,sameSite:'None',session:true,expires:-1,partitionKey:{topLevelSite:'https://openai.com',hasCrossSiteAncestor:false}};
const fp=s=>createHash('sha256').update(s).digest('hex');
test('container-only Cookie handover copies same fake value and context, then deletes own jar',{skip:!enabled},()=>{
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'http-continuation-test-')),report={submittedLoginSteps:[]};
 try{const c=createNativeHTTPContinuation({work,proxyURL:'http://fake-user:fake-password@127.0.0.1:9',userAgent:'SyntheticBrowser/1',browserCookies:[cookie,{...cookie,name:'fixture_path_cookie',path:'/api/accounts',value:'synthetic-path',partitionKey:undefined},{...cookie,domain:'.outside.invalid',value:'synthetic-outside'}],report,fingerprint:fp});const jar=fs.readFileSync(path.join(work,'protocol-cookie-jar'),'utf8');assert(jar.includes(cookie.value));assert(jar.includes('synthetic-path'));assert(!jar.includes('synthetic-outside'));assert.equal(report.protocolContinuation.cookies.length,2);assert(report.protocolContinuation.cookies[0].partitionKey);assert(!JSON.stringify(report).includes(cookie.value));assert(!JSON.stringify(report).includes('fake-password'));c.close();assert.equal(report.protocolContinuation.jarDeleted,true);}finally{fs.rmSync(work,{recursive:true,force:true})}
});
test('foreign partition cannot create accepted auth clearance',{skip:!enabled},()=>{
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'http-continuation-test-'));
 try{assert.throws(()=>createNativeHTTPContinuation({work,proxyURL:'http://127.0.0.1:9',userAgent:'SyntheticBrowser/1',browserCookies:[{...cookie,partitionKey:{topLevelSite:'https://cloudflare.com',hasCrossSiteAncestor:false}}],report:{},fingerprint:fp}),/CLEARANCE_EXPORT_REQUIRED/);assert.equal(fs.existsSync(path.join(work,'protocol-cookie-jar')),false);}finally{fs.rmSync(work,{recursive:true,force:true})}
});
test('duplicate tuple after partition selection fails without exporting jar',{skip:!enabled},()=>{
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'http-continuation-test-'));
 try{assert.throws(()=>createNativeHTTPContinuation({work,proxyURL:'http://127.0.0.1:9',userAgent:'SyntheticBrowser/1',browserCookies:[cookie,{...cookie,partitionKey:undefined}],report:{},fingerprint:fp}),/EXPORT_AMBIGUOUS/);assert.equal(fs.existsSync(path.join(work,'protocol-cookie-jar')),false);}finally{fs.rmSync(work,{recursive:true,force:true})}
});
