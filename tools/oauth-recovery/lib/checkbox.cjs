'use strict';
// Standard observable UI interaction only. No element.click(), script patches,
// navigator changes, guessed coordinates, or hidden-element interactions.
async function locateCheckbox({send,sessions,rootSession,allowedOrigins,namePattern,maxDepth=4}){
 const candidates=[],diagnostics=[];
 for(const [sid,info]of sessions){
  if(!info.ready||!['page','iframe'].includes(info.type))continue;
  try{
   const tree=await send('Page.getFrameTree',{},sid),frame=tree.frameTree.frame,u=new URL(frame.url);
   if(!allowedOrigins.has(u.origin))continue;
   const ax=await send('Accessibility.getFullAXTree',{},sid);
   const matches=(ax.nodes||[]).filter(n=>!n.ignored&&n.role?.value==='checkbox'&&namePattern.test(String(n.name?.value||''))&&n.backendDOMNodeId);
   for(const node of matches){
    const props=Object.fromEntries((node.properties||[]).map(p=>[p.name,p.value?.value]));
    if(props.disabled===true||props.hidden===true||props.checked===true||props.checked==='true')continue;
    const resolved=await send('DOM.resolveNode',{backendNodeId:node.backendDOMNodeId},sid);const objectId=resolved.object?.objectId;if(!objectId)continue;
    let measurement;
    try{const r=await send('Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){ const r=this.getBoundingClientRect(); const s=getComputedStyle(this); return {x:r.x,y:r.y,width:r.width,height:r.height,visible:r.width>0&&r.height>0&&s.visibility!=="hidden"&&s.display!=="none"&&s.pointerEvents!=="none",viewportWidth:innerWidth,viewportHeight:innerHeight}; }',returnByValue:true},sid);if(r.exceptionDetails)throw Error('MEASUREMENT_FAILED');measurement=r.result?.value;}finally{await send('Runtime.releaseObject',{objectId},sid).catch(()=>{});}
    if(!measurement?.visible||measurement.width<4||measurement.height<4)continue;
    const local={x:measurement.x+measurement.width/2,y:measurement.y+measurement.height/2};
    if(local.x<0||local.y<0||local.x>=measurement.viewportWidth||local.y>=measurement.viewportHeight)continue;
    let current=sid,point=local,depth=0;const mapping=[];
    while(current!==rootSession){
     if(++depth>maxDepth)throw Error('FRAME_DEPTH_LIMIT');const currentInfo=sessions.get(current);if(!currentInfo)throw Error('FRAME_SESSION_MISSING');
     const parentSid=currentInfo.parentSession||rootSession;if(parentSid===current||!sessions.get(parentSid)?.ready)throw Error('FRAME_PARENT_MISSING');
     const currentFrame=(await send('Page.getFrameTree',{},current)).frameTree.frame;
     const owner=await send('DOM.getFrameOwner',{frameId:currentFrame.id},parentSid);
     const box=await send('DOM.getBoxModel',{backendNodeId:owner.backendNodeId},parentSid),quad=box.model?.content;
     if(!quad||quad.length!==8)throw Error('FRAME_OWNER_BOX_MISSING');
     const viewport=await send('Runtime.evaluate',{expression:'JSON.stringify({width:innerWidth,height:innerHeight})',returnByValue:true},current);const size=JSON.parse(viewport.result.value);
     if(!(size.width>0&&size.height>0))throw Error('FRAME_VIEWPORT_MISSING');
     const px=point.x/size.width,py=point.y/size.height;
     point={x:quad[0]+px*(quad[2]-quad[0])+py*(quad[6]-quad[0]),y:quad[1]+px*(quad[3]-quad[1])+py*(quad[7]-quad[1])};
     mapping.push({parentSession:parentSid,frameOwnerBackendNodeId:owner.backendNodeId,quad});current=parentSid;
    }
    const rootViewport=await send('Runtime.evaluate',{expression:'JSON.stringify({width:innerWidth,height:innerHeight})',returnByValue:true},rootSession);const size=JSON.parse(rootViewport.result.value);
    if(!Number.isFinite(point.x)||!Number.isFinite(point.y)||point.x<0||point.y<0||point.x>=size.width||point.y>=size.height)throw Error('ROOT_POINT_OUTSIDE_VIEWPORT');
    candidates.push({sessionId:sid,backendNodeId:node.backendDOMNodeId,origin:u.origin,accessibleName:String(node.name.value),beforeChecked:props.checked??null,rootPoint:point,localPoint:local,frameDepth:depth,mapping});
   }
  }catch(e){diagnostics.push({type:info.type,method:e.cdpMethod||e.method||null,code:e.cdpCode??e.code??null,category:/^[A-Z_]+$/.test(e.message)?e.message:'LOCATOR_NOT_READY'});}
 }
 if(candidates.length!==1)return{status:candidates.length?'ambiguous':'not_found',candidateCount:candidates.length,diagnostics};
 return{status:'located',candidate:candidates[0],candidateCount:1,diagnostics};
}
async function clickOnce({send,rootSession,location,state}){
 if(state.attempted)throw Error('CLICK_ALREADY_ATTEMPTED');if(location.status!=='located')throw Error('CLICK_TARGET_NOT_UNIQUE');
 const c=location.candidate;state.attempted=true;
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:c.rootPoint.x,y:c.rootPoint.y,button:'none',buttons:0},rootSession);
 await send('Input.dispatchMouseEvent',{type:'mousePressed',x:c.rootPoint.x,y:c.rootPoint.y,button:'left',buttons:1,clickCount:1},rootSession);
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:c.rootPoint.x,y:c.rootPoint.y,button:'left',buttons:0,clickCount:1},rootSession);
 state.completed=true;
 return{performed:true,at:new Date().toISOString(),mechanism:'CDP Input.dispatchMouseEvent; one mouse press/release',origin:c.origin,accessibleName:c.accessibleName,beforeChecked:c.beforeChecked,rootPoint:c.rootPoint,localPoint:c.localPoint,frameDepth:c.frameDepth};
}
module.exports={locateCheckbox,clickOnce};
