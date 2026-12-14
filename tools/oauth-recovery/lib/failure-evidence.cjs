'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {redactPNG}=require('./png-redaction.cjs');
const {generateTOTP}=require('./native-oauth.cjs');
const unavailable=(code,reason)=>({available:false,reasonCode:code,reasonZh:reason,redacted:true});
async function captureFailureEvidence({browser,report,outputDirectory,stage,errorCode,sensitiveValues=[],expectedOrigins=['https://auth.openai.com','http://localhost:1455']}) {
  if(!browser?.send||!browser.rootSession)return unavailable('SCREENSHOT_BROWSER_UNAVAILABLE','浏览器未就绪或已经退出，无法取得本次失败现场。');
  if(typeof stage!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(stage))stage='preparing';
  const destination=path.resolve(outputDirectory,'failure.png');
  if(path.dirname(destination)!==path.resolve(outputDirectory)||fs.existsSync(destination))return unavailable('SCREENSHOT_OUTPUT_REJECTED','本次截图输出位置已被占用，未覆盖历史图片。');
  const values=[...new Set(sensitiveValues.filter(v=>typeof v==='string'&&v.length>0))];
  for(const value of [...values])if(/^[A-Z2-7=\s]{16,128}$/i.test(value)){for(let offset=-2;offset<=2;offset++){try{values.push(generateTOTP(value,Date.now()/1000+offset*30));}catch{}}}
  let frozen=false;
  try {
    await browser.send('Page.setWebLifecycleState',{state:'frozen'},browser.rootSession);frozen=true;
    const before=(await browser.send('Page.getFrameTree',{},browser.rootSession)).frameTree.frame;
    // Geometry-only inspection. Nothing is inserted into the document, styles,
    // scripts or validation code. All form and iframe rectangles are masked.
    const expression=`(()=>{const hidden=${JSON.stringify(values)},rects=[];const add=(r)=>{if(r&&r.width>0&&r.height>0)rects.push({x:r.x,y:r.y,width:r.width,height:r.height});};for(const e of document.querySelectorAll('input,textarea,[contenteditable="true"],form,iframe,canvas,video'))add(e.getBoundingClientRect());for(const e of document.querySelectorAll('*'))if(e.shadowRoot||e.localName.includes('-'))add(e.getBoundingClientRect());const w=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT);let n,count=0;while((n=w.nextNode())&&count++<20000){if(hidden.some(v=>(n.nodeValue||'').includes(v))){const r=document.createRange();r.selectNodeContents(n);for(const box of r.getClientRects())add(box);}}return JSON.stringify({origin:location.origin,width:innerWidth,height:innerHeight,rectangles:rects,complete:count<20000});})()`;
    const geometry=JSON.parse(await browser.evaluate(expression));
    if(!Array.isArray(expectedOrigins)||!expectedOrigins.includes(geometry.origin)||geometry.complete!==true)return unavailable('SCREENSHOT_CONTEXT_UNVERIFIED','页面来源或敏感区域无法完整核对，本次未保存图片。');
    const captured=await browser.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false},browser.rootSession);
    const after=(await browser.send('Page.getFrameTree',{},browser.rootSession)).frameTree.frame;
    if(before.id!==after.id||before.loaderId!==after.loaderId||before.url!==after.url)return unavailable('SCREENSHOT_CONTEXT_UNVERIFIED','截图期间页面发生跳转，未保存无法验证的图片。');
    const original=Buffer.from(captured.data,'base64'),redacted=redactPNG(original,{rectangles:geometry.rectangles,viewportWidth:geometry.width,viewportHeight:geometry.height});
    original.fill(0);captured.data='';
    fs.writeFileSync(destination,redacted.bytes,{flag:'wx',mode:0o600});
    const saved=fs.readFileSync(destination);if(!saved.equals(redacted.bytes))throw Error('SCREENSHOT_FILE_MISMATCH');
    return{available:true,filename:'failure.png',sha256:createHash('sha256').update(saved).digest('hex'),bytes:saved.length,capturedAt:new Date().toISOString(),stage,redacted:true,redaction:{method:'offline-pixel-mask',rectangleCount:redacted.rectangleCount,redactedPixels:redacted.redactedPixels,width:redacted.width,height:redacted.height},source:'actual-owned-headless-browser'};
  } catch {return unavailable('SCREENSHOT_CAPTURE_FAILED','浏览器已跳转、退出或图像格式无法安全处理，本次截图不可用。');}
  finally {if(frozen){try{await browser.send('Page.setWebLifecycleState',{state:'active'},browser.rootSession);}catch{}}values.fill('');}
}
module.exports={captureFailureEvidence};
