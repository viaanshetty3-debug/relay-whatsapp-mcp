// The Send card for AI apps that draw MCP Apps panels in the chat (ChatGPT). Apps that show elicitation cards (Claude,
// protocol 2026-07-28) don't need it: see mrtrCards in send-approval.js.
//
// It is offered only while send approval is on. The card's Send button calls ANSWER_TOOL with a key made for that one
// approval. Relay puts the key only in the result's `_meta`, which ChatGPT documents as hidden from the model, and only
// for requests that ChatGPT marks as its own. A model that calls the tool itself has no key, so it is refused.
export const CARD_URI = 'ui://relay/send-card-2.html';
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
:root{--bg:var(--color-background-primary,#fff);--fg:var(--color-text-primary,#1a1a19);--soft:var(--color-text-secondary,#6b6a65);--line:var(--color-border-tertiary,#e3e2de);--bubble:var(--color-background-secondary,#f2f2f1);--go:var(--color-background-inverse,#1a1a19);--go-fg:var(--color-text-inverse,#fff);--face:#edc3d3;--face-fg:#6d2743;--wait:#2a5db0;--ok:#2f6f2b;--bad:#a13a1f;color-scheme:light}
:root[data-theme=dark]{--bg:var(--color-background-primary,#30302e);--fg:var(--color-text-primary,#faf9f5);--soft:var(--color-text-secondary,#b5b3aa);--line:var(--color-border-tertiary,#4a4945);--bubble:var(--color-background-secondary,#3d3d3a);--go:var(--color-background-inverse,#faf9f5);--go-fg:var(--color-text-inverse,#1a1a19);--face:#6d2743;--face-fg:#f6d9e4;--wait:#8ab4f8;--ok:#8fce8a;--bad:#f0a48f;color-scheme:dark}
*{box-sizing:border-box}html,body{margin:0;background:transparent}body{color:var(--fg);font:15px/1.5 var(--font-sans,"Anthropic Sans",system-ui,-apple-system,"Segoe UI",sans-serif);padding:2px}
#card{background:var(--bg);border:1px solid var(--line);border-radius:18px;padding:18px;display:grid;gap:14px;max-width:560px}[hidden]{display:none!important}
h1{font-size:15px;font-weight:600;margin:0}
#who{display:flex;gap:12px;align-items:center}#face{flex:none;width:40px;height:40px;border-radius:50%;background:var(--face);color:var(--face-fg);display:grid;place-items:center;font-weight:600;font-size:16px}
#name{font-weight:600;overflow-wrap:anywhere;line-height:1.3}#number{color:var(--soft);font-size:13.5px;overflow-wrap:anywhere}
#file{display:flex;gap:12px;align-items:center;border:1px solid var(--line);border-radius:12px;padding:11px 14px}#file svg{flex:none;color:var(--soft)}#fname{overflow-wrap:anywhere;line-height:1.35}#fmeta{color:var(--soft);font-size:13px}
#text{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bubble);border-radius:18px;padding:12px 16px;margin:0;font:inherit;max-height:300px;overflow:auto;justify-self:start;max-width:100%}
dl{display:grid;grid-template-columns:max-content 1fr;gap:3px 14px;margin:0;font-size:13.5px}dt{color:var(--soft)}dd{margin:0;overflow-wrap:anywhere}
#foot{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;justify-content:space-between}#status{margin:0;font-size:13.5px;color:var(--soft);flex:1 1 180px}#state{font-weight:500}.wait{color:var(--wait)}.ok{color:var(--ok)}.bad{color:var(--bad)}
#actions{display:flex;gap:8px;margin-left:auto}button{font:inherit;font-weight:500;min-height:44px;padding:0 20px;border-radius:12px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}button:hover:enabled{background:var(--bubble)}
#send{background:var(--go);border-color:var(--go);color:var(--go-fg)}#send:hover:enabled{opacity:.86}button:disabled{opacity:.45;cursor:default}button:focus-visible,#text:focus-visible{outline:2px solid var(--wait);outline-offset:2px}
</style></head>
<body><main id="card" hidden><h1 id="title"></h1>
<div id="who"><div id="face" aria-hidden="true"></div><div><div id="name"></div><div id="number"></div></div></div>
<div id="file" hidden><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h8l5 5v13H6zM14 3v5h5"/></svg><div><div id="fname"></div><div id="fmeta"></div></div></div>
<pre id="text" tabindex="0" aria-label="Exactly what will be sent"></pre><dl id="facts"></dl>
<div id="foot"><p id="status" role="status"><span id="state"></span><span id="more"></span></p><div id="actions"><button id="cancel" type="button">Cancel</button><button id="send" type="button">Send</button></div></div></main>
<script>
(function(){
  // Names and text come from WhatsApp or the AI and are untrusted: drawn with textContent only.
  var META=${JSON.stringify(CARD_META)},TOOL=${JSON.stringify(ANSWER_TOOL)},host=window.parent,next=1,waiting={},card=null,timer=0,settled=false;
  var $=function(id){return document.getElementById(id);};
  function post(m){m.jsonrpc='2.0';host.postMessage(m,'*');}
  function ask(method,params){return new Promise(function(ok,no){var id=next++;waiting[id]={ok:ok,no:no};post({id:id,method:method,params:params});});}
  // The height follows the content and the width of the chat. Nothing is reported before the result has arrived.
  function size(){if(!settled)return;post({method:'ui/notifications/size-changed',params:{width:document.documentElement.scrollWidth,height:$('card').hidden?0:Math.ceil($('card').getBoundingClientRect().height)+4}});}
  function find(value,depth){
    if(!value||typeof value!=='object'||depth>5)return null;
    if(value[META]&&value[META].id)return value[META];
    for(var k in value){var hit=find(value[k],depth+1);if(hit)return hit;}
    return null;
  }
  function say(kind,state,more){$('state').className=kind;$('state').textContent=state;$('more').textContent=more?' · '+more:'';}
  function done(kind,state,more){clearInterval(timer);$('actions').hidden=true;say(kind,state,more);size();}
  function left(){var m=Math.ceil((card.expires-Date.now())/60000);return m>1?'Expires in '+m+' min':'Expires in under a minute';}
  function theme(c){
    if(!c)return;if(c.theme)document.documentElement.setAttribute('data-theme',c.theme==='dark'?'dark':'light');
    var v=c.styles&&c.styles.variables;for(var k in v||{})if(/^--[a-z0-9-]+$/i.test(k)&&typeof v[k]==='string')document.documentElement.style.setProperty(k,v[k]);
  }
  function show(o){
    if(o.status==='sent')return done('ok',card.tool==='schedule_message'?'Scheduled':'Sent','Your AI is being told');
    if(o.status==='sending')return done('wait','Sending','Relay is sending it now');
    if(o.status==='failed')return done('bad','Not sent',o.error||'Relay could not send it');
    if(o.status==='expired')return done('','Expired','Nothing was sent');
    if(o.status==='not_sent')return done('','Cancelled','Nothing was sent');
    if(o.status==='awaiting_approval'){$('send').disabled=$('cancel').disabled=false;return size();}
    done('','Finished','If it was never answered, nothing was sent');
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
    $('send').disabled=$('cancel').disabled=true;say('wait',action==='send'?'Sending…':'Cancelling…');
    // Never press Send again by itself: after a lost answer, only ask what happened.
    call(action).catch(function(){return call('status');}).then(function(o){
      if(o.status==='awaiting_approval')say('bad','Not sent','That did not reach Relay; you can press again');
      show(o);
      if(o.status==='awaiting_approval')return;
      var said=o.status==='sent'?'The owner pressed Send. Relay has already '+(card.tool==='schedule_message'?'scheduled':'sent')+' this to '+card.to.name+'. Do not send it again.':'This was not sent to '+card.to.name+' ('+(o.error||o.reason||o.status)+').';
      ask('ui/update-model-context',{content:[{type:'text',text:said}]}).catch(function(){});
    }).catch(function(){done('bad','No answer from Relay','Check the chat in WhatsApp before you try again');});
  }
  function bytes(n){return n<1000?n+' bytes':n<1e6?Math.round(n/1000)+' KB':(n/1e6).toFixed(1)+' MB';}
  function draw(c){
    if(!c||card)return;card=c;settled=true;
    $('title').textContent=c.title;
    var fact=function(k,v){if(v===undefined||v===null||v==='')return;var a=document.createElement('dt'),b=document.createElement('dd');a.textContent=k;b.textContent=v;$('facts').append(a,b);};
    $('name').textContent=c.to.name;$('number').textContent=c.to.number;
    $('face').textContent=c.to.group?'#':(/^\\p{L}/u.test(c.to.name)&&c.to.name!=='No saved name'?Array.from(c.to.name)[0].toUpperCase():'?');
    if(c.show.file){$('fname').textContent=c.show.file.name;$('fmeta').textContent=c.show.file.type+(c.show.file.bytes!==undefined?' · '+bytes(c.show.file.bytes):'');$('file').hidden=false;}
    fact('Profile',c.profile);
    if(c.show.from)fact('Forwarded from',c.show.from.name+' ('+c.show.from.number+')');
    fact('When',c.show.when);fact('Message being changed',c.show.message);fact('Note',c.show.note);
    $('facts').hidden=!$('facts').children.length;
    if(c.show.text===undefined)$('text').hidden=true;else $('text').textContent=c.show.text;
    say('wait','Waiting for you',left());
    $('card').hidden=false;$('send').disabled=$('cancel').disabled=true;
    timer=setInterval(function(){
      if($('state').textContent!=='Waiting for you')return;
      if(card.expires>Date.now())return say('wait','Waiting for you',left());
      clearInterval(timer);call('status').then(show,function(){done('','Expired','Nothing was sent');});
    },5000);
    size();
    // A chat that is opened again draws the card again: ask Relay where it stands before offering Send.
    call('status').then(show,function(){$('send').disabled=$('cancel').disabled=false;});
  }
  $('send').addEventListener('click',function(){answer('send');});$('cancel').addEventListener('click',function(){answer('cancel');});
  function legacy(){try{draw(find(window.openai&&window.openai.toolResponseMetadata,0));}catch(e){}}
  window.addEventListener('message',function(e){
    var m=e.data;if(e.source!==host||!m||m.jsonrpc!=='2.0')return;
    if(m.id!==undefined&&!m.method){var w=waiting[m.id];delete waiting[m.id];if(w)m.error?w.no(new Error(m.error.message)):w.ok(m.result);return;}
    if(m.method==='ui/notifications/tool-result'){settled=true;draw(find(m.params,0));legacy();size();}
    else if(m.method==='ui/notifications/host-context-changed'){theme(m.params);size();}
    else if(m.id!==undefined)post({id:m.id,result:{}});
  });
  if(window.ResizeObserver)new ResizeObserver(size).observe($('card'));
  if(window.matchMedia&&matchMedia('(prefers-color-scheme:dark)').matches)theme({theme:'dark'});
  if(window.openai&&window.openai.theme)theme({theme:window.openai.theme});
  window.addEventListener('openai:set_globals',legacy);
  ask('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'relay-send-card',version:'1.0.0'},appCapabilities:{}}).then(function(r){theme(r&&r.hostContext);post({method:'ui/notifications/initialized',params:{}});legacy();size();},legacy);
})();
</script></body></html>`;
