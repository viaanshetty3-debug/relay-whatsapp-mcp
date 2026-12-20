import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Bridge,mcpServer } from '../src/tools.js';
import { messageDeliveryStatus } from '../src/media.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const chat='15550100001@s.whatsapp.net';
test('delivery labels represent acknowledgments rather than guessing unsupported status codes',()=>{
  assert.deepEqual([0,1,2,3,4,5,undefined,6].map(messageDeliveryStatus),['error','sending','sent','delivered','read','played',null,null]);
});
test('MCP send reports submitted until a receipt is observed; message_info labels stored acknowledgments',async t=>{
  const store=new Store(':memory:');
  let attempts=0;
  const wa={send:async(recipient,{text})=>{
    attempts++;
    const key={id:'fixture-send',remoteJid:recipient,fromMe:true};
    store.message({id:key.id,chat:recipient,text,key,fromMe:true,kind:'conversation',timestamp:100});
    return {id:key.id,chat:recipient,key,status:'submitted'};
  }};
  const bridge=new Bridge(store,wa,{allowed:new Set([chat]),readOnly:false,demo:true});
  const server=mcpServer(bridge),client=new Client({name:'delivery-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  t.after(async()=>{await client.close();await server.close();store.close();});
  const call=async(name,args)=>{
    const r=await client.callTool({name,arguments:args});
    assert.ok(!r.isError,r.content?.[0]?.text);
    return JSON.parse(r.content[0].text);
  };
  const args={chat,text:'Synthetic message',requestId:'fixture-request'};
  const submitted=await call('send_message',args);
  assert.equal(submitted.status,'submitted');
  assert.equal(submitted.statusTool,'message_info');
  const info={chat,id:submitted.id};
  assert.equal((await call('message_info',info)).status,null);
  for(const [code,label] of [[2,'sent'],[3,'delivered'],[4,'read']]){
    store.message({...store.getMessage(chat,submitted.id),status:code});
    assert.equal((await call('message_info',info)).status,label);
    assert.equal(store.getMessage(chat,submitted.id).status,code);
    assert.equal((await call('get_messages',{chat}))[0].status,label);
    assert.equal((await call('get_messages',{chat,raw:true}))[0].status,code);
    assert.equal((await call('search_messages',{chat,query:'Synthetic'}))[0].status,label);
  }
  assert.deepEqual(await call('send_message',args),submitted);
  assert.equal(attempts,1);
});
