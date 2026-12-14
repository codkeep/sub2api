'use strict';
// Scoped projection for this fresh-profile HTTP bridge. Partitioned cookies are
// selected BEFORE Netscape serialization, so a jar is never a partition store.
const siteOf=raw=>{const u=new URL(raw);if(!['http:','https:'].includes(u.protocol))throw Error('COOKIE_URL_SCHEME');const h=u.hostname;if(h==='openai.com'||h.endsWith('.openai.com'))return u.protocol+'//openai.com';if(h==='cloudflare.com'||h.endsWith('.cloudflare.com'))return u.protocol+'//cloudflare.com';if(h==='localhost'||h==='127.0.0.1')return u.origin;throw Error('COOKIE_SITE_UNSUPPORTED');};
const pathMatches=(cookiePath,requestPath)=>requestPath===cookiePath||(requestPath.startsWith(cookiePath)&&(cookiePath.endsWith('/')||requestPath[cookiePath.length]==='/'));
function projectBrowserCookies({cookies,requestURL,topLevelSite,hasCrossSiteAncestor,method='GET',topLevelNavigation=false,now=Date.now()/1000}){
 const u=new URL(requestURL),requestSite=siteOf(u.href);if(typeof hasCrossSiteAncestor!=='boolean'||typeof topLevelSite!=='string')throw Error('COOKIE_PARTITION_CONTEXT_UNKNOWN');
 const selected=[],rejected=[];let partitionedSelected=0;
 for(const c of cookies){
  const domain=String(c.domain||''),plain=domain.replace(/^\./,'').toLowerCase(),host=u.hostname.toLowerCase();
  if(!(host===plain||(domain.startsWith('.')&&host.endsWith('.'+plain))))continue;
  const cp=c.path||'/';if(!pathMatches(cp,u.pathname))continue;
  if(c.secure&&u.protocol!=='https:'){rejected.push({name:c.name,reason:'secure'});continue;}
  if(!c.session&&Number.isFinite(c.expires)&&c.expires>0&&c.expires<=now){rejected.push({name:c.name,reason:'expired'});continue;}
  if(c.partitionKeyOpaque)throw Error('OPAQUE_COOKIE_PARTITION_UNSUPPORTED');
  if(c.partitionKey){const k=c.partitionKey;if(typeof k!=='object'||typeof k.topLevelSite!=='string'||typeof k.hasCrossSiteAncestor!=='boolean')throw Error('COOKIE_PARTITION_CONTEXT_UNKNOWN');if(k.topLevelSite!==topLevelSite||k.hasCrossSiteAncestor!==hasCrossSiteAncestor){rejected.push({name:c.name,reason:'partition_context'});continue;}partitionedSelected++;}
  const sameSite=String(c.sameSite||'Lax').toLowerCase();if(requestSite!==topLevelSite&&sameSite!=='none'&&!(sameSite==='lax'&&topLevelNavigation&&method==='GET')){rejected.push({name:c.name,reason:'same_site'});continue;}
  if(typeof c.name!=='string'||typeof c.value!=='string'||/[\x00-\x20;\x7f]/.test(c.name)||/[\r\n\t\x00]/.test(c.value)||/[\r\n\t\x00]/.test(domain+cp))throw Error('COOKIE_SERIALIZATION_REJECTED');
  selected.push({domain,httpOnly:!!c.httpOnly,includeSubdomains:domain.startsWith('.'),path:cp,secure:!!c.secure,expires:c.session?0:c.expires,name:c.name,value:c.value});
 }
 selected.sort((a,b)=>b.path.length-a.path.length||a.name.localeCompare(b.name));
 const tuples=new Set();for(const c of selected){const key=c.domain+'\n'+c.path+'\n'+c.name;if(tuples.has(key))throw Error('COOKIE_TUPLE_AMBIGUOUS_AFTER_PARTITION_SELECTION');tuples.add(key);}
 return{cookies:selected,metadata:{source:'Browser Storage.getCookies',topLevelSite,hasCrossSiteAncestor,selectedCount:selected.length,partitionedSelected,rejected}};
}
module.exports={siteOf,pathMatches,projectBrowserCookies};
