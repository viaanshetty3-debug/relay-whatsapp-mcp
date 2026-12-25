import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,openSync,ftruncateSync,closeSync,statSync,writeFileSync,existsSync,utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { Store } from '../src/store.js';
import { Bridge, mcpServer } from '../src/tools.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { WhatsApp } from '../src/whatsapp.js';
import { MEDIA_LIMIT,MEDIA_LIMITED,INLINE_MEDIA_LIMIT,DISK_RESERVE,mediaLimitFrom,messageContent,mediaToolResult } from '../src/media.js';
import { spawnSync } from 'node:child_process';
const chat='15550100001@s.whatsapp.net',other='15550100002@s.whatsapp.net';
function fixture(t,options={}){
  const dir=mkdtempSync(resolve(tmpdir(),'relay-media-large-')),store=new Store(':memory:'),config={dir,allowed:new Set(),readOnly:false,statfs:()=>({bavail:1e9,bsize:4096}),...options};
  const wa={status:()=>({state:'connected'}),send:async(c,content)=>({chat:c,content,status:'submitted'}),downloadToFile:async(c,id,path)=>{writeFileSync(path,'hello');return {filename:'notes.txt',mimeType:'text/plain',sizeBytes:5};}};
  const bridge=new Bridge(store,wa,config);
  store.message({chat,id:'doc',timestamp:1,text:'',kind:'documentMessage',hasMedia:true,raw:JSON.stringify({message:{documentMessage:{mimetype:'text/plain',fileName:'notes.txt'}}})});
  t.after(()=>{bridge.analysis.stop();store.close();rmSync(dir,{recursive:true,force:true});});return {dir,store,wa,bridge,config};
}
test('there is no Relay size limit: a 600 MB upload is accepted and sent from a private disk file',async t=>{
  assert.equal(MEDIA_LIMITED,false);assert.equal(MEDIA_LIMIT,Number.MAX_SAFE_INTEGER);
  const {bridge}=fixture(t),size=600*1024*1024;
  const status=await bridge.call('status',{});assert.equal(status.maxAttachmentBytes,null);assert.match(status.attachmentLimit,/none/);
  const upload=await bridge.call('create_media_upload',{chat,sizeBytes:size,mimeType:'application/octet-stream',filename:'large.bin'});
  assert.equal(upload.sizeBytes,size);assert.ok(!('path' in upload));
  // A sparse fixture checks the end of a 600 MB file without allocating 600 MB in memory.
  const entry=bridge.mediaFile(upload.fileId),fd=openSync(entry.path,'r+');ftruncateSync(fd,size-1);closeSync(fd);
  const chunk=await bridge.call('upload_media_chunk',{fileId:upload.fileId,offset:size-1,base64:Buffer.from('Z').toString('base64')});assert.equal(chunk.complete,true);
  const sent=await bridge.call('send_media',{chat,fileId:upload.fileId,mimeType:'application/octet-stream',kind:'document'});
  assert.equal(sent.content.document.url,entry.path);assert.equal(statSync(entry.path).size,size);
  const tail=await bridge.call('read_media_chunk',{fileId:upload.fileId,offset:size-1,length:1});assert.equal(Buffer.from(tail.base64,'base64').toString(),'Z');assert.equal(tail.eof,true);
});
test('free disk space is checked instead: an upload or download that would leave less than the reserve is refused',async t=>{
  const free=1024*1024*1024,{bridge}=fixture(t,{statfs:()=>({bavail:free/4096,bsize:4096})});
  await bridge.call('create_media_upload',{chat,sizeBytes:free-DISK_RESERVE-1,mimeType:'application/octet-stream',filename:'fits.bin'});
  await assert.rejects(bridge.call('create_media_upload',{chat,sizeBytes:free-DISK_RESERVE+1,mimeType:'application/octet-stream',filename:'big.bin'}),/Not enough free disk space.*1,024 MB is free/);
  // Downloads check the size WhatsApp declares before streaming anything.
  const store=new Store(':memory:');t.after(()=>store.close());let requests=0;
  const library={normalizeMessageContent:messageContent,downloadMediaMessage:async()=>{requests++;return Readable.from([Buffer.from('x')]);}};
  const wa=new WhatsApp(store,{allowed:new Set()},library);wa.state='connected';wa.sock={updateMediaMessage:()=>{}};
  store.message({chat,id:'big',timestamp:1,text:'',raw:JSON.stringify({message:{documentMessage:{mediaKey:'k',directPath:'/d',mimetype:'video/mp4',fileLength:3*free}}})});
  const dir=mkdtempSync(resolve(tmpdir(),'relay-disk-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const { checkDiskSpace }=await import('../src/media.js');
  await assert.rejects(wa.downloadToFile(chat,'big',resolve(dir,'out.bin'),{checkSpace:b=>checkDiskSpace(dir,b,()=>({bavail:free/4096,bsize:4096}))}),/Not enough free disk space/);
  assert.equal(requests,0);assert.equal(existsSync(resolve(dir,'out.bin')),false);
  // A disk that fills up mid-download leaves no partial file and says what happened.
  library.downloadMediaMessage=async()=>({async *[Symbol.asyncIterator](){yield Buffer.from('a');const e=new Error('no space');e.code='ENOSPC';throw e;}});
  store.message({chat,id:'fill',timestamp:1,text:'',raw:JSON.stringify({message:{documentMessage:{mediaKey:'k',directPath:'/d',mimetype:'video/mp4'}}})});
  await assert.rejects(wa.downloadToFile(chat,'fill',resolve(dir,'fill.bin')),/disk filled up/);assert.equal(existsSync(resolve(dir,'fill.bin')),false);
});
test('RELAY_MEDIA_LIMIT_MB sets a limit when you want one',()=>{
  assert.equal(mediaLimitFrom(undefined),Number.MAX_SAFE_INTEGER);assert.equal(mediaLimitFrom('none'),Number.MAX_SAFE_INTEGER);assert.equal(mediaLimitFrom('0'),Number.MAX_SAFE_INTEGER);
  assert.equal(mediaLimitFrom('2048'),2048*1024*1024);assert.throws(()=>mediaLimitFrom('lots'),/whole number/);assert.throws(()=>mediaLimitFrom('1.5'),/whole number/);
  const run=spawnSync(process.execPath,['--input-type=module','-e',"const m=await import('./src/media.js');console.log(JSON.stringify([m.MEDIA_LIMIT,m.MEDIA_SIZE,m.MEDIA_LIMIT_ERROR]))"],{env:{...process.env,RELAY_MEDIA_LIMIT_MB:'500'},encoding:'utf8'});
  assert.deepEqual(JSON.parse(run.stdout),[500*1024*1024,'up to 500 MB','Media exceeds the 500 MB attachment limit set in RELAY_MEDIA_LIMIT_MB']);
});
test('chunked uploads serialize concurrent retries and reject conflicts, gaps and forbidden chats',async t=>{
  const {bridge,config}=fixture(t,{allowed:new Set([chat])});
  const upload=await bridge.call('create_media_upload',{chat,sizeBytes:3,mimeType:'text/plain',filename:'a.txt'});
  const args={fileId:upload.fileId,offset:0,base64:Buffer.from('abc').toString('base64')};
  const [a,b]=await Promise.all([bridge.call('upload_media_chunk',args),bridge.call('upload_media_chunk',args)]);assert.equal(a.complete,true);assert.equal(b.received,3);
  await assert.rejects(bridge.call('upload_media_chunk',{...args,base64:Buffer.from('xyz').toString('base64')}),/Conflicting/);
  await assert.rejects(bridge.call('upload_media_chunk',{...args,offset:4}),/exceeds/);
  config.allowed=new Set([other]);await assert.rejects(bridge.call('read_media_chunk',{fileId:upload.fileId}),/ALLOWED_CHATS/);
  config.allowed=new Set([chat]);config.readOnly=true;await assert.rejects(bridge.call('upload_media_chunk',args),/read-only/);
});
test('attachments above the old limit stream to disk and return chunk handles instead of huge base64 responses',async t=>{
  const {bridge,config,store}=fixture(t);const block=Buffer.alloc(1024*1024,7);
  const library={normalizeMessageContent:messageContent,downloadMediaMessage:async()=>Readable.from((async function*(){for(let n=0;n<17;n++)yield block;})())};
  const wa=new WhatsApp(store,config,library);wa.state='connected';wa.sock={updateMediaMessage:()=>{}};
  store.message({...store.getMessage(chat,'doc'),raw:JSON.stringify({message:{documentMessage:{mediaKey:'test',directPath:'/test',fileLength:17*1024*1024,mimetype:'application/octet-stream'}}})});
  bridge.wa.downloadToFile=wa.downloadToFile.bind(wa);
  const file=await bridge.call('download_media',{chat,id:'doc',delivery:'inline'});assert.equal(file.sizeBytes,17*1024*1024);assert.equal(file.base64,undefined);assert.equal(file.delivery,'file');
  const response=mediaToolResult('read_media',await bridge.call('read_media',{chat,id:'doc'}));assert.match(response.content[0].text,/analyze_media/);assert.ok(response.content[0].text.length<2000);
  const chunk=await bridge.call('read_media_chunk',{fileId:file.fileId,length:12,offset:16*1024*1024});assert.deepEqual(Buffer.from(chunk.base64,'base64'),Buffer.alloc(12,7));
  await bridge.call('delete_cached_media',{fileId:file.fileId});await assert.rejects(bridge.call('read_media_chunk',{fileId:file.fileId}),/not found/);
});
test('MCP downloads save a moderately sized attachment without putting bytes in the default response',async t=>{
  const {bridge,wa,config,store}=fixture(t,{allowed:new Set([chat]),readOnly:true});
  const bytes=Buffer.alloc(470000,0xa7);let downloads=0;
  wa.downloadToFile=async(c,id,path)=>{downloads++;writeFileSync(path,bytes);return {filename:'notes.txt',mimeType:'text/plain',sizeBytes:bytes.length};};
  const server=mcpServer(bridge),client=new Client({name:'file-handle-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);t.after(async()=>{await client.close();await server.close();});
  const call=(name,args)=>client.callTool({name,arguments:args});
  const result=await call('download_media',{chat,id:'doc'});assert.ok(!result.isError);
  assert.ok(result.content[0].text.length<1024);
  const metadata=JSON.parse(result.content[0].text);
  assert.equal(metadata.delivery,'file');assert.equal(metadata.filename,'notes.txt');assert.equal(metadata.sizeBytes,bytes.length);
  for(const field of ['base64','path','url'])assert.ok(!(field in metadata),field);
  const chunk=JSON.parse((await call('read_media_chunk',{fileId:metadata.fileId,offset:bytes.length-4,length:4})).content[0].text);
  assert.deepEqual(Buffer.from(chunk.base64,'base64'),bytes.subarray(-4));assert.equal(chunk.eof,true);
  const inline=JSON.parse((await call('download_media',{chat,id:'doc',delivery:'inline'})).content[0].text);
  assert.equal(inline.delivery,'inline');assert.equal(inline.fileId,metadata.fileId);assert.deepEqual(Buffer.from(inline.base64,'base64'),bytes);
  assert.equal(downloads,1);
  config.allowed=new Set([other]);assert.equal((await call('read_media_chunk',{fileId:metadata.fileId})).isError,true);
  config.allowed=new Set([chat]);store.message({...store.getMessage(chat,'doc'),deleted:true});
  assert.equal((await call('read_media_chunk',{fileId:metadata.fileId})).isError,true);
});
test('downloaded file handles preserve source-chat permissions and reject deleted messages',async t=>{
  const {bridge,store,config}=fixture(t);const file=await bridge.call('read_media',{chat,id:'doc'});assert.ok(file.base64);
  config.allowed=new Set([other]);assert.throws(()=>bridge.mediaFile(file.fileId),/ALLOWED_CHATS/);
  config.allowed=new Set();store.message({...store.getMessage(chat,'doc'),deleted:true});assert.throws(()=>bridge.mediaFile(file.fileId),/deleted/);
});
test('analysis jobs return promptly, expose paginated results, enforce permissions and survive restart records',async t=>{
  const {bridge,config}=fixture(t);let release;const gate=new Promise(r=>release=r);
  bridge.analysis.run=async()=>{await gate;return {text:'transcript sample',mode:'transcribe'};};
  const job=await bridge.call('analyze_media',{chat,id:'doc',mode:'transcribe'});assert.ok(['queued','running'].includes(job.status));
  const pending=await bridge.call('get_media_analysis',{jobId:job.jobId});assert.notEqual(pending.status,'complete');
  release();await bridge.analysis.get(job.jobId).promise;
  const first=await bridge.call('get_media_analysis',{jobId:job.jobId,limit:5});assert.equal(first.text,'trans');assert.equal(first.hasMore,true);
  const next=await bridge.call('get_media_analysis',{jobId:job.jobId,offset:first.nextOffset});assert.equal(next.text,'cript sample');
  config.allowed=new Set([other]);await assert.rejects(bridge.call('get_media_analysis',{jobId:job.jobId}),/ALLOWED_CHATS/);
  config.allowed=new Set();bridge.analysis.jobs.clear();assert.equal((await bridge.call('get_media_analysis',{jobId:job.jobId})).text,'transcript sample');
});
test('cancelled queued jobs do not run and image/video result blocks remain native',async t=>{
  const {bridge}=fixture(t);let release;bridge.analysis.queue=new Promise(r=>release=r);
  let ran=false;bridge.analysis.run=async()=>{ran=true;return {};};
  const job=await bridge.call('analyze_media',{chat,id:'doc'});await bridge.call('cancel_media_analysis',{jobId:job.jobId});release();await bridge.analysis.get(job.jobId).promise;
  assert.equal(ran,false);assert.equal((await bridge.call('get_media_analysis',{jobId:job.jobId})).status,'cancelled');
  const content=mediaToolResult('get_media_analysis',{text:'Description',frames:[{seconds:2,base64:'dGVzdA=='}]}).content;
  assert.equal(content[2].type,'image');assert.ok(!content[0].text.includes('dGVzdA=='));
});
test('plain document extraction uses the installed local worker and paginates Unicode without lost bytes',async t=>{
  const {bridge}=fixture(t),expected='hello café 世界';
  if(!existsSync(bridge.analysis.python)){t.skip('Optional project-local media engine is not installed');return;}
  bridge.wa.downloadToFile=async(c,id,path)=>{writeFileSync(path,expected);return {filename:'notes.txt',mimeType:'text/plain',sizeBytes:Buffer.byteLength(expected)};};
  const job=await bridge.call('analyze_media',{chat,id:'doc',mode:'extract'});await bridge.analysis.get(job.jobId).promise;
  let offset=0,text='';
  for(let n=0;n<30;n++){const page=await bridge.call('get_media_analysis',{jobId:job.jobId,offset,limit:1});assert.equal(page.status,'complete',page.error);text+=page.text;if(!page.hasMore)break;assert.ok(page.nextOffset>offset);offset=page.nextOffset;}
  assert.equal(text,expected);
});
test('background cache jobs return a full-file handle without running a transcription or vision engine',async t=>{
  const {bridge}=fixture(t);let ran=false;bridge.analysis.run=async()=>{ran=true;throw new Error('No processor should run');};
  const job=await bridge.call('analyze_media',{chat,id:'doc',mode:'cache'});await bridge.analysis.get(job.jobId).promise;
  const result=await bridge.call('get_media_analysis',{jobId:job.jobId});assert.equal(result.status,'complete');assert.equal(result.mode,'cache');assert.ok(result.fileId);assert.equal(ran,false);
  const bytes=await bridge.call('read_media_chunk',{fileId:result.fileId});assert.equal(Buffer.from(bytes.base64,'base64').toString(),'hello');
});
test('uploads under way keep their space: two big ones cannot both claim it, and an abandoned one lets go',async t=>{
  let free=1024*1024*1024;const {bridge}=fixture(t,{statfs:()=>({bavail:Math.floor(free/4096),bsize:4096})}),files=bridge.mediaFiles;
  const up=sizeBytes=>files.createUpload({chat:'c',sizeBytes,mimeType:'application/octet-stream',filename:'a.bin'});
  const first=up(500*1024*1024);
  assert.throws(()=>up(500*1024*1024),/Not enough free disk space/,'the first upload still needs that space');
  const old=new Date(Date.now()-2*3600000);utimesSync(files.path(first.fileId)+'.json',old,old);
  const second=up(500*1024*1024);
  free=DISK_RESERVE;await assert.rejects(files.append(second.fileId,0,Buffer.alloc(1024)),/Not enough free disk space/,'a chunk never eats into the reserve');
  assert.equal(statSync(files.path(second.fileId)).size,0);
});
