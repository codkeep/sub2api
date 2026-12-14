'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
function restrictNewPrivatePath(file,{directory=false}={}){
  const absolute=path.resolve(file),stat=fs.lstatSync(absolute);if(stat.isSymbolicLink()||directory&&!stat.isDirectory()||!directory&&!stat.isFile())throw Error('PRIVATE_PATH_REJECTED');
  fs.chmodSync(absolute,directory?0o700:0o600);
  if(process.platform==='win32'){
    const who=spawnSync('whoami',['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true,timeout:10000}),sid=who.stdout?.match(/S-1-5-\d+(?:-\d+)+/)?.[0];if(who.status!==0||!sid)throw Error('PRIVATE_PATH_PERMISSIONS_FAILED');
    const grant='*'+sid+':'+(directory?'(OI)(CI)F':'F');const r=spawnSync('icacls',[absolute,'/inheritance:r','/grant:r',grant],{encoding:'utf8',windowsHide:true,timeout:10000});if(r.status!==0)throw Error('PRIVATE_PATH_PERMISSIONS_FAILED');
  }
  return absolute;
}
function ensurePrivateDirectory(directory){const absolute=path.resolve(directory);if(fs.existsSync(absolute)){if(!fs.lstatSync(absolute).isDirectory()||fs.lstatSync(absolute).isSymbolicLink())throw Error('PRIVATE_PATH_REJECTED');return absolute;}fs.mkdirSync(absolute,{recursive:true,mode:0o700});return restrictNewPrivatePath(absolute,{directory:true});}
function writeNewPrivateFile(file,bytes){const absolute=path.resolve(file);if(fs.existsSync(absolute))throw Error('PRIVATE_FILE_ALREADY_EXISTS');fs.writeFileSync(absolute,bytes,{flag:'wx',mode:0o600});return restrictNewPrivatePath(absolute);}
function verifyPrivatePath(file,{directory=false}={}){
  const absolute=path.resolve(file),stat=fs.lstatSync(absolute);if(stat.isSymbolicLink()||fs.realpathSync(absolute)!==absolute||directory&&!stat.isDirectory()||!directory&&!stat.isFile())throw Error('PRIVATE_PATH_REJECTED');
  if(process.platform==='win32'){
    const script="$a=Get-Acl -LiteralPath $env:OAUTH_PERM_PATH; $id=[System.Security.Principal.SecurityIdentifier]; $rules=@($a.GetAccessRules($true,$true,$id) | Where-Object {$_.AccessControlType -eq 'Allow'} | ForEach-Object {$_.IdentityReference.Value}); [pscustomobject]@{Owner=$a.GetOwner($id).Value;Allow=$rules} | ConvertTo-Json -Compress";
    const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const r=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true,timeout:10000,env:{...process.env,OAUTH_PERM_PATH:absolute}}),who=spawnSync('whoami',['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true,timeout:10000}),sid=who.stdout?.match(/S-1-5-\d+(?:-\d+)+/)?.[0];
    if(r.status!==0||who.status!==0||!sid)throw Error('PRIVATE_PATH_PERMISSIONS_FAILED');let acl;try{acl=JSON.parse(r.stdout)}catch{throw Error('PRIVATE_PATH_PERMISSIONS_FAILED')}
    const allowed=new Set([sid,'S-1-5-18','S-1-5-32-544']);if(acl.Owner!==sid||!Array.isArray(acl.Allow)||!acl.Allow.length||acl.Allow.some(s=>!allowed.has(s)))throw Error('PRIVATE_PATH_PERMISSIONS_FAILED');
  }else if((stat.mode&0o077)!==0||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw Error('PRIVATE_PATH_PERMISSIONS_FAILED');
  return absolute;
}
module.exports={restrictNewPrivatePath,ensurePrivateDirectory,writeNewPrivateFile,verifyPrivatePath};
