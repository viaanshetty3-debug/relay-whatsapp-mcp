import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { Bridge, mcpServer } from '../src/tools.js';

const alice='15550100011@s.whatsapp.net', saved='15550100012@s.whatsapp.net',
  alias='15550100011@lid', hidden='15550100013@s.whatsapp.net',
  group='13370000000@g.us', broadcast='status@broadcast';

async function fixture(t,allowed=new Set()) {
  const store=new Store(':memory:');
  const bridge=new Bridge(store,{status:()=>({})},{readOnly:true,allowed});
  const server=mcpServer(bridge),client=new Client({name:'fixture',version:'1.0'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  t.after(async()=>{await client.close();await server.close();store.close();});
  await server.connect(a);await client.connect(b);
  const call=async(name,args={})=>{
    const result=await client.callTool({name,arguments:args});
    assert.notEqual(result.isError,true,result.content[0]?.text);
    return JSON.parse(result.content[0].text);
  };
  return {store,call,client};
}

test('contact lookup merges permitted contacts and direct chats without broadening exact phone or alias scope',async t=>{
  const {store,call}=await fixture(t,new Set([alice,saved,alias,group,broadcast]));
  store.put('chats',{id:alice,name:'Example Person',tcToken:'private-marker'});
  store.put('chats',{id:saved,name:'Different Chat Name'});
  store.put('contacts',{id:saved,name:'Saved Contact',notify:'Profile Name'});
  store.put('contacts',{id:alias,name:'Linked ID Only'});
  store.put('contacts',{id:hidden,name:'Example Person Hidden'});
  store.put('chats',{id:hidden,name:'Example Person Hidden'});
  store.put('chats',{id:group,name:'Example Group'});
  store.put('chats',{id:broadcast,name:'Example Status'});

  assert.deepEqual(await call('list_contacts',{query:'+1 (555) 010-0011'}),[{id:alice,name:'Example Person'}]);
  assert.deepEqual(await call('list_contacts',{query:'Example'}),[{id:alice,name:'Example Person'}]);
  assert.deepEqual(await call('list_contacts',{query:'different chat'}),[{id:saved,name:'Saved Contact',notify:'Profile Name'}]);
  assert.deepEqual(await call('list_contacts',{query:alias}),[{id:alias,name:'Linked ID Only'}]);
  assert.deepEqual(await call('list_contacts',{query:'+1 555 010 0013'}),[]);
  const all=await call('list_contacts');
  assert.deepEqual(new Set(all.map(c=>c.id)),new Set([alice,saved,alias]));
  assert.equal(all.length,3);
  assert.deepEqual(await call('list_contacts',{offset:1,limit:2}),all.slice(1,3));
  assert.doesNotMatch(JSON.stringify(all),/private-marker/);
});

test('message history is compact by default; raw opts into legacy public fields, never the stored payload',async t=>{
  const {store,call,client}=await fixture(t,new Set([alice]));
  const publicKey={remoteJid:alice,id:'fixture-message',fromMe:true};
  const receipt={ [saved]:{delivered:123} };
  store.message({id:publicKey.id,chat:alice,key:publicKey,receipts:receipt,text:'Sample photo',sender:alice,fromMe:true,kind:'imageMessage',timestamp:122,
    pinned:true,pinnedUntil:999,edited:true,starred:false,raw:JSON.stringify({message:{imageMessage:{mimetype:'image/png',mediaKey:'private-media-marker',url:'private-url-marker',jpegThumbnail:'private-thumbnail-marker'}}})});
  store.message({id:'earlier',chat:alice,key:{remoteJid:alice,id:'earlier'},timestamp:121,text:'Earlier',fromMe:false,kind:'conversation'});
  const [message]=await call('get_messages',{chat:alice,limit:1});
  assert.deepEqual(message,{id:publicKey.id,chat:alice,timestamp:122,fromMe:true,sender:alice,text:'Sample photo',kind:'imageMessage',
    media:{kind:'image',mimeType:'image/png'},pinnedUntil:999,hasMedia:true,edited:true,pinned:true});
  const full=await call('get_messages',{chat:alice,limit:1,raw:true});
  assert.deepEqual(full[0].key,publicKey);
  assert.deepEqual(full[0].receipts,receipt);
  assert.equal(full[0].starred,false);
  assert.doesNotMatch(JSON.stringify(full),/private-(media|url|thumbnail)-marker|"raw":/);
  const around=await call('get_messages',{chat:alice,around:publicKey.id,limit:4,raw:false});
  assert.deepEqual(around.map(m=>m.id),['earlier',publicKey.id]);
  assert(around.every(m=>!('key' in m)&&!('receipts' in m)));
  const fullAround=await call('get_messages',{chat:alice,around:publicKey.id,limit:4,raw:true});
  assert.deepEqual(fullAround[1].key,publicKey);
  const refused=await client.callTool({name:'get_messages',arguments:{chat:hidden,raw:true}});
  assert.equal(refused.isError,true);
});
