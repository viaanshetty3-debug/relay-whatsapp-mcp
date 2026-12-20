import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Bridge, mcpServer } from '../src/tools.js';
import { Store } from '../src/store.js';

const group='120363000000000001@g.us', other='120363000000000002@g.us';
const own='15550100011@s.whatsapp.net', lid='700000011@lid';
const member='15550100012@s.whatsapp.net';
async function fixture(t,{admin=true,cross=false}={}){
  const store=new Store(':memory:');
  const accesses=[];
  const config={allowed:new Set([group]),readOnly:true};
  const metadata={id:cross?other:group,subject:'Synthetic group',participants:[{id:lid,phoneNumber:own,admin:admin?'admin':null}]};
  const sock={
    user:{id:'15550100011:2@s.whatsapp.net'},
    groupMetadata:async id=>{accesses.push(['metadata',id]);return metadata;},
    groupRequestParticipantsList:async id=>{accesses.push(['requests',id]);return [{jid:member,serverNote:'private-marker'},{jid:member}, {jid:group}];},
    groupRequestParticipantsUpdate:async()=>assert.fail('read must never change membership'),
  };
  const bridge=new Bridge(store,{connected:()=>sock},config);
  const server=mcpServer(bridge),client=new Client({name:'group-review-test',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  t.after(async()=>{await client.close();await server.close();store.close();});
  const call=(args)=>client.callTool({name:'get_group',arguments:{chat:group,...args}});
  return {call,accesses,config,sock};
}
test('admin review is opt-in, read-only, deduplicated and sanitized',async t=>{
  const {call,accesses}=await fixture(t);
  const normal=JSON.parse((await call()).content[0].text);
  assert.equal(normal.joinRequests,undefined);
  assert.deepEqual(accesses,[['metadata',group]]);
  const expanded=await call({includeJoinRequests:true});
  assert.equal(expanded.isError,undefined);
  assert.deepEqual(JSON.parse(expanded.content[0].text).joinRequests,{requests:[{id:member}],partial:true});
  assert.doesNotMatch(expanded.content[0].text,/private-marker/);
  assert.deepEqual(accesses,[['metadata',group],['metadata',group],['requests',group]]);
});
test('non-admin, foreign chat and mismatched metadata are stopped before the request query',async t=>{
  const a=await fixture(t,{admin:false}),b=await fixture(t,{cross:true});
  const c=await fixture(t);
  for(const f of [a,b]) {
    const r=await f.call({includeJoinRequests:true});
    assert.equal(r.isError,true);
    assert.match(r.content[0].text,/verified group admin/);
    assert.deepEqual(f.accesses,[['metadata',group]]);
  }
  assert.equal((await c.call({chat:other,includeJoinRequests:true})).isError,true);
  assert.deepEqual(c.accesses,[]);
});
test('unsupported connections fail without caching or claiming pending results',async t=>{
  const {sock,call}=await fixture(t);
  delete sock.groupRequestParticipantsList;
  const r=await call({includeJoinRequests:true});
  assert.equal(r.isError,true);
  assert.match(r.content[0].text,/unavailable/);
});
test('request list is bounded and rechecks group access after asynchronous lookup',async t=>{
  const {sock,call,config}=await fixture(t);
  sock.groupRequestParticipantsList=async()=>Array.from({length:101},(_,n)=>({jid:(15550100100+n)+'@s.whatsapp.net'}));
  const {joinRequests}=JSON.parse((await call({includeJoinRequests:true})).content[0].text);
  assert.equal(joinRequests.requests.length,100);
  assert.equal(joinRequests.partial,true);
  sock.groupRequestParticipantsList=async()=>{config.allowed=new Set([other]);return [{jid:member}];};
  const refused=await call({includeJoinRequests:true});
  assert.equal(refused.isError,true);
  assert.match(refused.content[0].text,/ALLOWED_CHATS/);
});
