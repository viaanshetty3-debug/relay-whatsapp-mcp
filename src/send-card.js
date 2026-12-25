// The Send card for AI apps that draw MCP Apps panels in the chat (ChatGPT). Apps that show elicitation cards (Claude,
// protocol 2026-07-28) don't need it: see mrtrCards in send-approval.js.
//
// It is offered only while send approval is on. The card's Send button calls ANSWER_TOOL with a key made for that one
// approval. Relay puts the key only in the result's `_meta`, which ChatGPT documents as hidden from the model, and only
// for requests that ChatGPT marks as its own. A model that calls the tool itself has no key, so it is refused.
export const CARD_URI = 'ui://relay/send-card.html';
export const CARD_MIME = 'text/html;profile=mcp-app';
export const CARD_META = 'relay/sendCard';
export const ANSWER_TOOL = 'answer_send_card';
export const ANSWER_DESCRIPTION = 'Used only by the buttons on the Send card, with a key that only the card has. An assistant cannot use it: the owner decides.';
export const cardToolMeta = () => ({ ui: { resourceUri: CARD_URI }, 'ui/resourceUri': CARD_URI });
export const hidesMetaFromModel = meta => !!meta && typeof meta === 'object' && Object.keys(meta).some(k => k.startsWith('openai/'));

export const CARD_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>Send card</title>
<style>
:root{--bg:#fff;--fg:#14231f;--soft:#526b61;--line:#d5e0db;--box:#f4f8f6;--go:#0f6b4f;--go-fg:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#17201d;--fg:#eef5f2;--soft:#a9beb5;--line:#33443d;--box:#202c28;--go:#5fd3a8;--go-fg:#0b1f18}}
*{box-sizing:border-box}body{margin:0;background:transparent;color:var(--fg);font:15px/1.45 system-ui,sans-serif}
#card{background:var(--bg);border:1px solid var(--line);border-radius:14px;padding:16px;display:grid;gap:10px}#card[hidden]{display:none}
h1{font-size:1.05rem;margin:0}dl{display:grid;grid-template-columns:max-content 1fr;gap:3px 12px;margin:0}dt{color:var(--soft)}dd{margin:0;overflow-wrap:anywhere}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--box);border-radius:8px;padding:10px 12px;margin:0;font:inherit;max-height:320px;overflow:auto}
#actions{display:flex;gap:10px}#actions[hidden]{display:none}button{font:inherit;font-weight:650;min-height:44px;padding:0 20px;border-radius:10px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
#send{background:var(--go);border-color:var(--go);color:var(--go-fg)}button:disabled{opacity:.55;cursor:default}button:focus-visible{outline:3px solid var(--go);outline-offset:2px}
#status{margin:0;color:var(--soft)}
</style></head>
<body><main id="card" hidden><h1 id="title"></h1><dl id="facts"></dl><pre id="text"></pre><div id="actions"><button id="send" type="button">Send</button><button id="cancel" type="button">Cancel</button></div><p id="status" role="status"></p></main>
<script>
(function(){
  // Names and text come from WhatsApp or the AI and are untrusted: drawn with textContent only.
  var META=${JSON.stringify(CARD_META)},TOOL=${JSON.stringify(ANSWER_TOOL)},host=window.parent,next=1,waiting={},card=null,timer=0;
  var $=function(id){return document.getElementById(id);};
  function post(m){m.jsonrpc='2.0';host.postMessage(m,'*');}
  function ask(method,params){return new Promise(function(ok,no){var id=next++;waiting[id]={ok:ok,no:no};post({id:id,method:method,params:params});});}
  function size(){post({method:'ui/notifications/size-changed',params:{width:document.documentElement.scrollWidth,height:$('card').hidden?0:Math.ceil($('card').getBoundingClientRect().height)}});}
  function find(value,depth){
    if(!value||typeof value!=='object'||depth>5)return null;
    if(value[META]&&value[META].id)return value[META];
    for(var k in value){var hit=find(value[k],depth+1);if(hit)return hit;}
    return null;
  }
  function done(text){clearTimeout(timer);$('actions').hidden=true;$('status').textContent=text;size();}
  function show(o){
    if(o.status==='sent')return done('Sent.');
    if(o.status==='sending')return done('Relay is sending it now.');
    if(o.status==='failed')return done('Not sent: '+(o.error||'Relay could not send it.'));
    if(o.status==='expired')return done('This card expired. Nothing was sent.');
    if(o.status==='not_sent')return done('Cancelled. Nothing was sent.');
    if(o.status==='awaiting_approval'){$('send').disabled=$('cancel').disabled=false;return size();}
    done('This card is finished. If it was never answered, nothing was sent.');
  }
  function call(action){
    return ask('tools/call',{name:TOOL,arguments:{id:card.id,key:card.key,action:action}}).then(function(r){
      var o;try{o=JSON.parse(r.content[0].text);}catch(e){}
      if(!o||!o.status)throw new Error('no answer');
      return o;
    });
  }
  function answer(action){
    if($('send').disabled)return;
    $('send').disabled=$('cancel').disabled=true;$('status').textContent=action==='send'?'Sending…':'Cancelling…';
    // Never press Send again by itself: after a lost answer, only ask what happened.
    call(action).catch(function(){return call('status');}).then(function(o){
      if(o.status==='awaiting_approval')$('status').textContent='That did not reach Relay. Nothing was sent; you can press again.';
      show(o);
      if(o.status==='awaiting_approval')return;
      var said=o.status==='sent'?'The owner pressed Send. Relay has already sent this to '+card.to.name+'. Do not send it again.':'This was not sent to '+card.to.name+' ('+(o.error||o.reason||o.status)+').';
      ask('ui/update-model-context',{content:[{type:'text',text:said}]}).catch(function(){});
    }).catch(function(){done('Relay did not answer. Check the chat in WhatsApp before you try again.');});
  }
  function draw(c){
    if(!c||card)return;card=c;
    $('title').textContent=c.title;
    var fact=function(k,v){if(v===undefined||v===null||v==='')return;var a=document.createElement('dt'),b=document.createElement('dd');a.textContent=k;b.textContent=v;$('facts').append(a,b);};
    fact('To',c.to.name);fact('Number',c.to.number);fact('Profile',c.profile);
    if(c.show.from)fact('Forwarded from',c.show.from.name+' ('+c.show.from.number+')');
    fact('When',c.show.when);fact('Message being changed',c.show.message);
    if(c.show.file)fact('File',c.show.file.name+' ('+c.show.file.type+(c.show.file.bytes!==undefined?', '+c.show.file.bytes.toLocaleString()+' bytes':'')+')');
    fact('Note',c.show.note);
    if(c.show.text===undefined)$('text').hidden=true;else $('text').textContent=c.show.text;
    $('card').hidden=false;$('send').disabled=$('cancel').disabled=true;
    var left=c.expires-Date.now();
    if(left>0)timer=setTimeout(function(){call('status').then(show,function(){done('This card expired.');});},Math.min(left+500,360000));
    size();
    // A chat that is opened again draws the card again: ask Relay where it stands before offering Send.
    call('status').then(show,function(){$('send').disabled=$('cancel').disabled=false;});
  }
  $('send').addEventListener('click',function(){answer('send');});$('cancel').addEventListener('click',function(){answer('cancel');});
  function legacy(){try{draw(find(window.openai&&window.openai.toolResponseMetadata,0));}catch(e){}}
  window.addEventListener('message',function(e){
    var m=e.data;if(e.source!==host||!m||m.jsonrpc!=='2.0')return;
    if(m.id!==undefined&&!m.method){var w=waiting[m.id];delete waiting[m.id];if(w)m.error?w.no(new Error(m.error.message)):w.ok(m.result);return;}
    if(m.method==='ui/notifications/tool-result'){draw(find(m.params,0));legacy();}
    else if(m.id!==undefined)post({id:m.id,result:{}});
  });
  window.addEventListener('openai:set_globals',legacy);
  ask('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'relay-send-card',version:'1.0.0'},appCapabilities:{}}).then(function(){post({method:'ui/notifications/initialized',params:{}});legacy();size();},legacy);
})();
</script></body></html>`;
