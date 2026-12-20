import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const render=app.slice(app.indexOf('async function refreshMessages('),app.indexOf('function clearReply('));
for(const [scenario,id,timestamp] of [
  ['newer only','new',110],['earlier','old',50],['none',null,null],
  ['known ID','anchor',45],['equal timestamp','tie',100],['switched chat','old',50],
]){
  test('history button: '+scenario,async t=>{
    const w=new JSDOM('<div id="messages"></div>',{runScripts:'outside-only'}).window;
    t.after(()=>w.close());
    const rows=[{id:'anchor',timestamp:100,text:'Anchor'}];
    let reads=0,posts=0;
    Object.assign(w,{$:s=>w.document.querySelector(s),selected:'room',pageSize:100,
      state:{},byId:new Map(),selecting:null,escape:String,time:String,name:String,guarded:f=>f,
      api:async(path,args)=>{
        assert.equal(path,'/api/history');assert.equal(args.chat,'room');posts++;
        if(id)rows.push({id,timestamp,text:'Fixture'});
        return {requested:true,before:100};
      },
      tool:async(name,args)=>{
        assert.equal(name,'get_messages');assert.equal(args.chat,'room');
        if(++reads===2 && scenario==='switched chat')w.selected='elsewhere';
        return rows.slice();
      },setTimeout:fn=>fn(),
    });
    w.eval(render);
    await w.refreshMessages();
    const button=w.$('#load-older');
    await button.onclick();
    assert.equal(posts,1);
    if(scenario==='earlier')assert.ok(w.document.querySelector('[data-message="old"]'));
    else {
      assert.equal(w.document.querySelectorAll('article').length,1);
      if(scenario==='switched chat')assert.equal(reads,2);
      else assert.match(button.textContent,/No earlier messages visible yet/);
    }
  });
}
