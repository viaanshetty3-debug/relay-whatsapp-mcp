import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { WhatsApp } from '../src/whatsapp.js';
import { Bridge,mcpServer } from '../src/tools.js';
import { ProfileRouter } from '../src/profiles.js';

test('decoded vote events → local, scoped MCP poll counts without a socket operation', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'relay-poll-')),chat='12345@g.us',key={remoteJid:chat,id:'poll'};
  const config={dir,allowed:new Set([chat]),readOnly:true},ev=new EventEmitter();
  const library={default:()=>({ev,end(){}}),useMultiFileAuthState:async()=>({state:{creds:{},keys:{}}}),
    makeCacheableSignalKeyStore:k=>k,Browsers:{ubuntu:()=>[]},normalizeMessageContent:m=>m,BufferJSON:{}};
  const store=new Store(':memory:'),other=new Store(':memory:'),wa=new WhatsApp(store,config,library);
  wa.webVersion=async()=>undefined;
  await wa.start();
  const main={bridge:new Bridge(store,wa,config)},alternate={bridge:new Bridge(other,null,config)};
  const router=new ProfileRouter({main,get:name=>name==='other'?alternate:main});
  const server=mcpServer(router),client=new Client({name:'poll-fixture',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);
  t.after(async()=>{await client.close();await wa.stop();store.close();other.close();rmSync(dir,{recursive:true,force:true});});
  const call=(args={})=>client.callTool({name:'get_poll_results',arguments:{chat,id:key.id,...args}});
  const read=async()=>JSON.parse((await call()).content[0].text);
  ev.emit('messages.upsert',{type:'append',messages:[{key,messageTimestamp:1,message:{
    pollCreationMessageV3:{name:'Sample',options:[{optionName:'A'},{optionName:'B'}]}}}]});
  await setImmediate();
  assert.deepEqual((await read()).options.map(o=>o.observedVotes),[null,null]);
  const update=async(voter,time,choices)=>{
    ev.emit('messages.update',[{key,update:{pollUpdates:[{pollUpdateMessageKey:{remoteJid:chat,id:'vote',participant:voter+'@s.whatsapp.net'},
      senderTimestampMs:time,vote:{selectedOptions:choices.map(v=>createHash('sha256').update(v).digest())}}]}}]);
    await setImmediate();
  };
  await update('123',10,['A','B']);await update('124',11,['B']);await update('123',10,['A','B']);
  assert.deepEqual(await read(),{coverage:'partial',options:[{name:'A',observedVotes:1},{name:'B',observedVotes:2}]});
  await update('123',12,[]);await update('123',10,['A']);
  assert.deepEqual((await read()).options.map(o=>o.observedVotes),[0,1]);
  await update('124',11,['A']); // conflicting equal timestamps: omit this voter
  assert.deepEqual((await read()).options.map(o=>o.observedVotes),[0,0]);
  assert.equal((await call({profile:'other'})).isError,true);
  assert.equal((await call({chat:'98765@g.us'})).isError,true);
  assert.equal((await main.bridge.call('get_messages',{chat}))[0].pollBallots,undefined);
  store.message({...store.getMessage(chat,key.id),deleted:true});
  assert.equal((await call()).isError,true);
  assert.equal(wa.error,null);
});
