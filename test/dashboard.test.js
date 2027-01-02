import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { Store } from '../src/store.js';
import { DemoWhatsApp } from '../src/demo.js';
import { Bridge } from '../src/tools.js';
import { createApp } from '../src/server.js';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,message){for(let i=0;i<100;i++){if(fn())return;await sleep(20);}throw new Error(message);}
test('dashboard logs in, renders chats, sends and edits, saves drafts, schedules, searches, and locks',async t=>{
  const store=new Store(':memory:'),server=createServer();
  server.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const port=server.address().port,base='http://127.0.0.1:'+port;
  const config={port,base,token:'test'.repeat(16),allowed:new Set(),demo:true,readOnly:false};
  const wa=new DemoWhatsApp(store,config),bridge=new Bridge(store,wa,config);server.on('request',createApp(bridge,config));
  const errors=[],vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));
  const dom=new JSDOM(readFileSync(new URL('../public/index.html',import.meta.url),'utf8'),{url:base,runScripts:'outside-only',virtualConsole:vc});
  const w=dom.window,d=w.document;
  w.fetch=(url,opts)=>fetch(base+url,opts);w.TextDecoder=TextDecoder;w.AbortController=AbortController;w.confirm=()=>true;w.prompt=()=>null;
  w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  Object.defineProperty(w.crypto,'randomUUID',{value:randomUUID});
  t.after(async()=>{d.querySelector('#logout').click();await sleep(20);w.close();server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
  w.eval(readFileSync(new URL('../public/app.js',import.meta.url),'utf8'));
  const $=s=>d.querySelector(s),click=s=>$(s).click();
  for(const id of ['#verify-code','#reset-code','#sync-code'])for(const pasted of ['048 213','048-213',' 048213 ','code 048213']){$(id).value=pasted;$(id).dispatchEvent(new w.Event('input',{bubbles:true}));assert.equal($(id).value,'048213',id+' should keep only digits from '+JSON.stringify(pasted));}
  $('#token').value=config.token;$('#login-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await until(()=>!$('#workspace').hidden && d.querySelectorAll('.chat-item').length===3,'Login failed');
  click('.chat-item');await until(()=>d.querySelectorAll('.message').length===3,'Chat failed to render');
  click('#chat-theme');await until(()=>$('#theme-dialog').open,'Theme picker did not open');
  assert.equal(d.querySelectorAll('#theme-colors input').length,23);assert.equal($('#theme-colors input:checked').value,'Default');assert.match($('#theme-note').textContent,/Everyone in/);
  assert.ok([...d.querySelectorAll('#theme-colors span')].every(x=>x.style.background!=='rgb(204, 204, 204)'),'every WhatsApp color has a swatch');
  const change=(s,value)=>{const x=$(s);if(value===undefined)x.click();else{x.value=value;x.dispatchEvent(new w.Event('change',{bubbles:true}));}},sendTheme=()=>$('#theme-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true})),closed=()=>!$('#theme-dialog').open;
  change('#theme-colors input[value="Royal blue"]');change('#theme-wallpaper','color:Charcoal');assert.equal($('#theme-preview').style.getPropertyValue('--chat-paper'),'#243640');
  $('#theme-name').value='<i>Night</i>';click('#theme-save');await until(()=>$('#theme-saved').value==='<i>Night</i>'&&!$('#theme-save').disabled,'Theme was not saved');assert.equal($('#theme-saved i'),null);
  sendTheme();await until(()=>$('#messages').classList.contains('dark-paper')&&closed(),'Theme was not applied');assert.equal($('#messages').style.getPropertyValue('--bubble'),'#3563dc');
  click('#chat-theme');await until(()=>$('#theme-dialog').open,'Theme picker did not open again');assert.equal($('#theme-wallpaper').value,'color:Charcoal');assert.equal($('#theme-colors input:checked').value,'Royal blue');
  change('#theme-wallpaper','picture:Joshua tree moon');assert.equal($('#theme-pattern-row').hidden,true);assert.equal($('#theme-picture-note').hidden,false);sendTheme();await until(closed,'Picture was not sent');
  assert.equal(store.list('chats').find(c=>c.theme).theme.picture,'joshua_tree_moon');
  click('#chat-theme');await until(()=>$('#theme-dialog').open);assert.equal($('#theme-wallpaper').value,'picture:Joshua tree moon');
  change('#theme-wallpaper','custom');$('#theme-custom').value='#ff8800';sendTheme();await until(closed,'Own color was not sent');assert.equal(store.list('chats').find(c=>c.theme).theme.background.light,'#FF8800');
  click('#chat-theme');await until(()=>$('#theme-dialog').open);assert.equal($('#theme-wallpaper').value,'custom');assert.equal($('#theme-custom').value,'#ff8800');
  change('#theme-saved','<i>Night</i>');assert.equal($('#theme-wallpaper').value,'color:Charcoal');click('#theme-delete');await until(()=>$('#theme-saved').options.length===1,'Saved theme was not deleted');
  await until(()=>!$('#theme-reset').disabled);$('#theme-dialog').close();
  const themed=store.list('chats').find(c=>c.theme),put=theme=>store.put('chats',{id:themed.id,theme:{at:1,by:'contact',...theme}}),reopen=async()=>{click('#chat-theme');await until(()=>$('#theme-dialog').open,'Picker did not open');};
  // Parts that weren't touched stay exactly as they were.
  put({color:'Red',background:{light:'#112233',dark:'#445566'},pattern:true});await reopen();change('#theme-colors input[value="Lime"]');sendTheme();await until(closed);
  assert.deepEqual((({color,background,pattern})=>({color,background,pattern}))(store.getChat(themed.id).theme),{color:'Lime',background:{light:'#112233',dark:'#445566'},pattern:true});
  // Someone's own photo is not replaced unless the owner picks a wallpaper.
  put({color:'Red',photo:true});await reopen();assert.equal($('#theme-wallpaper').value,'keep');sendTheme();await until(()=>/Choose a color/.test($('#theme-error').textContent),'Nothing chosen was sent');
  await until(()=>!$('#theme-send').disabled);change('#theme-colors input[value="Lime"]');sendTheme();await until(closed);assert.equal(store.getChat(themed.id).theme.color,'Lime');assert.equal(store.getChat(themed.id).theme.photo,true,'The photo was dropped');
  // A saved theme keeps its own dark-mode color when another part is changed, and a deleted one is no longer picked.
  store.kv('chat-themes',[{name:'Two',theme:{color:'Pink',background:{light:'#112233',dark:'#445566'},pattern:true}}]);await reopen();change('#theme-saved','Two');change('#theme-colors input[value="Lemon"]');sendTheme();await until(closed);
  assert.deepEqual(store.getChat(themed.id).theme.background,{light:'#112233',dark:'#445566'});assert.equal(store.getChat(themed.id).theme.color,'Lemon');
  await reopen();$('#theme-name').value='Copy';click('#theme-save');await until(()=>$('#theme-saved').value==='Copy'&&!$('#theme-send').disabled,'Not saved');assert.equal(store.kv('chat-themes')[1].theme.background.dark,'#445566');
  click('#theme-delete');await until(()=>store.kv('chat-themes').length===1&&!$('#theme-send').disabled,'Not deleted');sendTheme();await until(()=>/Choose a color/.test($('#theme-error').textContent),'A deleted theme was sent');
  {const e=new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,isComposing:true});$('#theme-name').value='half';$('#theme-name').dispatchEvent(e);assert.equal(e.defaultPrevented,false);}
  change('#theme-wallpaper','photo');assert.equal($('#theme-photo').hidden,false);await until(()=>!$('#theme-send').disabled);sendTheme();await until(()=>/Choose a photo/.test($('#theme-error').textContent),'No photo was asked for');
  // Enter on a color doesn't send.
  {const e=new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});$('#theme-colors input').dispatchEvent(e);assert.equal(e.defaultPrevented,true);}
  {const before=JSON.stringify(store.getChat(themed.id).theme),who=v=>change(`#theme-form input[value=${v}]`);
  await until(()=>!$('#theme-send').disabled);who('me');assert.match($('#theme-note').textContent,/Only you see this/);assert.equal($('#theme-send').textContent,'Change just for me');assert.equal($('#theme-wallpaper option[value=photo]').disabled,true);assert.equal($('#theme-pattern-row').hidden,true);
  change('#theme-colors input[value="Emerald"]');change('#theme-wallpaper','color:Charcoal');sendTheme();await until(closed,'My theme was not set');
  assert.equal(store.getChat(themed.id).myTheme.color,'Emerald');assert.equal(JSON.stringify(store.getChat(themed.id).theme),before);await until(()=>$('#messages').style.getPropertyValue('--chat-paper')==='#243640','My theme is not shown');
  await reopen();assert.equal($('#theme-form input[name=theme-who]:checked').value,'me');assert.equal($('#theme-colors input:checked').value,'Emerald');assert.equal($('#theme-reset').textContent,'Remove my theme');
  click('#theme-reset');await until(closed,'My theme was not removed');assert.equal(store.getChat(themed.id).myTheme,null);assert.equal(JSON.stringify(store.getChat(themed.id).theme),before);
  await reopen();assert.equal($('#theme-form input[name=theme-who]:checked').value,'everyone');assert.equal($('#theme-send').textContent,'Change for everyone');}
  await until(()=>!$('#theme-reset').disabled);click('#theme-reset');await until(()=>!$('#messages').classList.contains('themed')&&closed(),'Theme was not reset');
  click('#quick-replies');
  await until(()=>$('#quick-dialog').open,'Quick replies did not open');
  $('#quick-title').value='<b>Greeting</b>';
  $('#quick-text').value='Hello <sample>';
  $('#quick-create').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await until(()=>$('#quick-list option'),'Quick reply was not saved');
  assert.equal($('#quick-list option').textContent,'<b>Greeting</b>');
  assert.equal($('#quick-list b'),null);
  const input=$('#message-input');
  input.value='A B';input.setSelectionRange(2,2);
  click('#quick-insert');
  assert.equal(input.value,'A Hello <sample>B');
  assert.equal(d.activeElement,input);
  assert.equal(d.querySelectorAll('.message').length,3);
  click('#quick-replies');
  await until(()=>$('#quick-list option'),'Quick reply was not retained after insertion');
  click('#quick-delete');await until(()=>!$('#quick-list option'),'Quick reply was not deleted');
  $('#quick-dialog').close();
  $('#message-input').value='Sent from the dashboard';
  const submit=new w.Event('submit',{bubbles:true,cancelable:true});$('#composer').dispatchEvent(submit);assert.equal(submit.defaultPrevented,true);
  await until(()=>$('#messages').textContent.includes('Sent from the dashboard'),'Send failed');
  const message=[...d.querySelectorAll('.message')].find(m=>m.textContent.includes('Sent from the dashboard'));
  message.querySelector('[data-action="menu"]').click();await until(()=>!$('#msg-menu').hidden,'Menu did not open');
  const menuItems=[...$('#msg-menu').querySelectorAll('[data-menu]')].map(b=>b.dataset.menu);
  for(const a of ['reply','react','star','pin','forward','copy','info','edit','delete','delete-for-me','select'])assert.ok(menuItems.includes(a),'menu is missing '+a);
  $('#msg-menu [data-menu="edit"]').click();await until(()=>$('#send').textContent.includes('Save edit'),'Edit selection failed');
  $('#message-input').value='Edited from the dashboard';$('#composer').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await until(()=>$('#messages').textContent.includes('Edited from the dashboard'),'Edit failed');
  {const edited=[...d.querySelectorAll('.message')].find(m=>m.textContent.includes('Edited from the dashboard'));
  edited.querySelector('[data-action="menu"]').click();await until(()=>!$('#msg-menu').hidden);$('#msg-menu [data-menu="star"]').click();
  await until(()=>$('#messages').textContent.includes('★ starred'),'Star failed');
  [...d.querySelectorAll('.message')].find(m=>m.textContent.includes('Edited from the dashboard')).querySelector('[data-action="menu"]').click();await until(()=>!$('#msg-menu').hidden);$('#msg-menu [data-menu="select"]').click();
  await until(()=>!$('#select-bar').hidden&&$('#select-bar').textContent.includes('1 selected'),'Select mode failed');
  $('#select-bar [data-bulk="cancel"]').click();await until(()=>$('#select-bar').hidden,'Cancel select failed');}
  $('#message-input').value='My draft';click('#save-draft');await until(()=>store.drafts().length===1,'Draft save failed');
  click('[data-view="drafts"]');await until(()=>$('#draft-list').textContent.includes('My draft'),'Draft page failed');
  click('[data-open-draft]');await until(()=>$('#message-input').value==='My draft'&&!$('#view-inbox').hidden,'Draft continuation failed');
  click('#schedule');assert.equal($('#schedule-dialog').open,true);$('#schedule-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await until(()=>store.jobs().length===1,'Scheduling failed');click('[data-view="scheduled"]');await until(()=>$('#scheduled-list').textContent.includes('My draft'),'Schedule list failed');
  click('[data-cancel]');await until(()=>store.jobs()[0].status==='cancelled','Cancel failed');
  click('[data-view="inbox"]');w.prompt=()=>'Edited from the dashboard';click('#global-search');await until(()=>!$('#search-results').hidden&&$('#search-results').textContent.includes('Edited from the dashboard'),'Search failed');
  click('[data-view="connections"]');assert.match($('#claude-config').textContent,/[\\/]+bin[\\/]+relay-whatsapp-mcp\.mjs/);assert.ok($('#mcp-url').textContent.endsWith('/mcp'));
  click('[data-view="tools"]');assert.equal(d.querySelectorAll('.tool-card').length,71);click('#run-tool');await until(()=>$('#tool-result').textContent.includes('connected'),'Tool runner failed');
  assert.deepEqual(errors,[]);
  click('#logout');assert.equal($('#workspace').hidden,true);assert.equal(w.sessionStorage.getItem('relay-token'),null);
});

test('feedback toast announces status and lets pointer clicks reach the composer', t => {
  const readAsset = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
  const dom = new JSDOM(readAsset('index.html'));
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const style = document.createElement('style');
  style.textContent = readAsset('style.css');
  document.head.append(style);

  const toast = document.getElementById('toast');
  toast.hidden = false;
  assert.equal(toast.getAttribute('role'), 'status');
  assert.equal(dom.window.getComputedStyle(toast).pointerEvents, 'none');
});

test('password boxes toggle between hidden and visible and hide again on submit or reset', async t => {
  const readAsset = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
  const dom = new JSDOM(readAsset('index.html'), { url: 'http://127.0.0.1/', runScripts: 'outside-only' });
  const w = dom.window, d = w.document;
  t.after(() => w.close());
  w.fetch = async () => ({ ok: true, json: async () => ({ signedIn: false, hasAccount: false, providers: [] }) });
  w.eval(readAsset('app.js'));

  const passwordIds = [
    '#signin-password',
    '#signup-password',
    '#signup-confirm',
    '#reset-password',
    '#sync-password',
    '#remove-account-password',
    '#unlock-passcode',
    '#unlock-confirm',
  ];
  for (const id of passwordIds) {
    const input = d.querySelector(id);
    const toggle = input.parentElement.querySelector('button.password-toggle');
    assert.ok(toggle, id + ' should have a Show/Hide toggle button');
    assert.equal(input.type, 'password');
    assert.equal(toggle.type, 'button');
    assert.equal(toggle.textContent, 'Show');
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  }

  for (const hiddenTokenId of ['#token', '#signup-setup-token']) {
    const input = d.querySelector(hiddenTokenId);
    assert.equal(input.type, 'password');
    assert.equal(input.parentElement.querySelector('button.password-toggle'), null);
  }

  // The "Type it again" passcode toggle lives inside its label so it hides with the box.
  const unlockConfirm = d.querySelector('#unlock-confirm');
  const unlockConfirmToggle = unlockConfirm.parentElement.querySelector('button.password-toggle');
  assert.ok(d.querySelector('#unlock-confirm-label').contains(unlockConfirmToggle));

  const signupPassword = d.querySelector('#signup-password');
  const signupToggle = signupPassword.parentElement.querySelector('button.password-toggle');
  let submitted = 0;
  d.querySelector('#signup-form').addEventListener('submit', () => { submitted += 1; });

  signupToggle.click();
  assert.equal(signupPassword.type, 'text');
  assert.equal(signupToggle.textContent, 'Hide');
  assert.equal(signupToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(submitted, 0);

  signupToggle.click();
  assert.equal(signupPassword.type, 'password');
  assert.equal(signupToggle.textContent, 'Show');
  assert.equal(signupToggle.getAttribute('aria-pressed'), 'false');

  // Resetting a form hides any revealed password box again.
  signupToggle.click();
  assert.equal(signupPassword.type, 'text');
  d.querySelector('#signup-form').reset();
  assert.equal(signupPassword.type, 'password');
  assert.equal(signupToggle.textContent, 'Show');
  assert.equal(signupToggle.getAttribute('aria-pressed'), 'false');

  // Submitting a form hides any revealed password box again.
  const signinPassword = d.querySelector('#signin-password');
  const signinToggle = signinPassword.parentElement.querySelector('button.password-toggle');
  signinToggle.click();
  assert.equal(signinPassword.type, 'text');
  d.querySelector('#signin-email').value = 'owner@example.com';
  signinPassword.value = 'correct-horse-battery';
  d.querySelector('#signin-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await sleep(10);
  assert.equal(signinPassword.type, 'password');
  assert.equal(signinToggle.textContent, 'Show');
  assert.equal(signinToggle.getAttribute('aria-pressed'), 'false');
});
