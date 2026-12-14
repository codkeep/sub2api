'use strict';
// PNG pixel redaction. The original screenshot is never written to disk. Only
// non-interlaced 8-bit RGB/RGBA PNGs are supported; all other formats fail closed.
const zlib = require('node:zlib');
const signature = Buffer.from([137,80,78,71,13,10,26,10]);
const crcTable = new Uint32Array(256);
for (let n=0;n<256;n++) { let c=n; for(let k=0;k<8;k++) c=c&1?0xedb88320^(c>>>1):c>>>1; crcTable[n]=c>>>0; }
function crc32(bytes) { let c=0xffffffff; for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8); return(c^0xffffffff)>>>0; }
function chunk(type,data) { const kind=Buffer.from(type),out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);kind.copy(out,4);data.copy(out,8);out.writeUInt32BE(crc32(Buffer.concat([kind,data])),8+data.length);return out; }
function paeth(a,b,c) { const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c; }
function decodePNG(bytes) {
  if(!Buffer.isBuffer(bytes)||bytes.length>16*1024*1024||!bytes.subarray(0,8).equals(signature))throw Error('SCREENSHOT_PNG_UNSUPPORTED');
  let width,height,bpp,offset=8,ended=false,seenHeader=false;const idat=[];
  while(offset+12<=bytes.length){const len=bytes.readUInt32BE(offset);if(len>16*1024*1024||offset+12+len>bytes.length)throw Error('SCREENSHOT_PNG_INVALID');const kind=bytes.subarray(offset+4,offset+8),type=kind.toString('ascii'),data=bytes.subarray(offset+8,offset+8+len);if(crc32(bytes.subarray(offset+4,offset+8+len))!==bytes.readUInt32BE(offset+8+len))throw Error('SCREENSHOT_PNG_CRC_FAILED');
    if(type==='IHDR'){if(seenHeader||len!==13)throw Error('SCREENSHOT_PNG_INVALID');seenHeader=true;width=data.readUInt32BE(0);height=data.readUInt32BE(4);if(!width||!height||width>4096||height>4096||width*height>8*1024*1024||data[8]!==8||![2,6].includes(data[9])||data[10]||data[11]||data[12])throw Error('SCREENSHOT_PNG_UNSUPPORTED');bpp=data[9]===6?4:3;}
    else if(type==='IDAT'){if(!seenHeader)throw Error('SCREENSHOT_PNG_INVALID');idat.push(data);}
    else if(type==='IEND'){ended=true;break;}
    offset+=12+len;
  }
  if(!seenHeader||!ended||!idat.length)throw Error('SCREENSHOT_PNG_INVALID');
  const stride=width*bpp,expected=height*(stride+1),raw=zlib.inflateSync(Buffer.concat(idat),{maxOutputLength:expected+1});if(raw.length!==expected)throw Error('SCREENSHOT_PNG_INVALID');
  const pixels=Buffer.alloc(width*height*4);let prior=Buffer.alloc(stride);
  for(let y=0;y<height;y++){const filter=raw[y*(stride+1)],row=Buffer.from(raw.subarray(y*(stride+1)+1,(y+1)*(stride+1)));if(filter>4)throw Error('SCREENSHOT_PNG_INVALID');for(let x=0;x<stride;x++){const a=x>=bpp?row[x-bpp]:0,b=prior[x],c=x>=bpp?prior[x-bpp]:0;row[x]=(row[x]+(filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):filter===4?paeth(a,b,c):0))&255;}for(let x=0;x<width;x++){const s=x*bpp,d=(y*width+x)*4;pixels[d]=row[s];pixels[d+1]=row[s+1];pixels[d+2]=row[s+2];pixels[d+3]=bpp===4?row[s+3]:255;}prior=row;}
  return{width,height,pixels};
}
function encodePNG({width,height,pixels}) { if(pixels.length!==width*height*4)throw Error('SCREENSHOT_PIXEL_SIZE_INVALID');const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;const raw=Buffer.alloc(height*(width*4+1));for(let y=0;y<height;y++)pixels.copy(raw,y*(width*4+1)+1,y*width*4,(y+1)*width*4);return Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]); }
function redactPNG(bytes,{rectangles,viewportWidth,viewportHeight,padding=6}) {const image=decodePNG(bytes);if(!Array.isArray(rectangles)||rectangles.length>2048||!(viewportWidth>0)||!(viewportHeight>0))throw Error('SCREENSHOT_REDACTION_CONTEXT_INVALID');const sx=image.width/viewportWidth,sy=image.height/viewportHeight;let redactedPixels=0;for(const rect of rectangles){if(!['x','y','width','height'].every(k=>Number.isFinite(rect[k]))||rect.width<0||rect.height<0)throw Error('SCREENSHOT_REDACTION_CONTEXT_INVALID');const x1=Math.max(0,Math.floor((rect.x-padding)*sx)),y1=Math.max(0,Math.floor((rect.y-padding)*sy)),x2=Math.min(image.width,Math.ceil((rect.x+rect.width+padding)*sx)),y2=Math.min(image.height,Math.ceil((rect.y+rect.height+padding)*sy));for(let y=y1;y<y2;y++)for(let x=x1;x<x2;x++){const i=(y*image.width+x)*4;image.pixels[i]=22;image.pixels[i+1]=40;image.pixels[i+2]=56;image.pixels[i+3]=255;redactedPixels++;}}
 return{bytes:encodePNG(image),width:image.width,height:image.height,rectangleCount:rectangles.length,redactedPixels};}
module.exports={decodePNG,encodePNG,redactPNG};
