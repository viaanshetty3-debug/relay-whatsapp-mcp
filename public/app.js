const $=s=>document.querySelector(s);
const $$=s=>[...document.querySelectorAll(s)];
// Code boxes keep only digits, so pasting '048 213' or '048-213' works.
for(const id of ['#verify-code','#reset-code','#sync-code'])$(id).addEventListener('input',e=>{e.target.value=e.target.value.replace(/\D/g,'');});
let profile=(()=>{try{return localStorage.getItem('relay-profile')||'main';}catch{return 'main';}})();
let chatgptState=null,chatgptSeen=new Set(); // Connect ChatGPT (declared early: lock() clears it)
const byId=new Map();let selecting=null;let token=sessionStorage.getItem('relay-token') || '',state={},chats=[],selected=null,replyTo=null,editing=null,unread=false,view='inbox',events=[],streamAbort,refreshTimer,pageSize=100;
let mediaUrl,mediaRequest=0,mediaAnalysisTimer,mediaJob;
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time=t=>t?new Date(Number(t)*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'';
// People not in your contacts show as +number, like WhatsApp does.
const label=id=>{const [user,domain]=String(id||'').split('@');return domain==='s.whatsapp.net'&&/^\d+$/.test(user)?'+'+user:user||'Conversation';};
const name=c=>chats.find(x=>x.id===c)?.name || label(c);
function toast(message){$('#toast').textContent=message;$('#toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').hidden=true,5000);}
async function api(path,body){
  const response=await fetch(withProfile(path),{method:body===undefined?'GET':'POST',headers:{...authHeaders(),...(body!==undefined?{'Content-Type':'application/json'}:{})},body:body!==undefined?JSON.stringify(body):undefined});
  const result=await response.json();if(!response.ok){if(response.status===401)lock(false);throw new Error(result.error || 'Request failed');}return result;
}
// X-Relay-Client marks the owner's own dashboard: its sends need no approval (src/send-approval.js).
const authHeaders=()=>({'X-Relay-Client':'dashboard',...(token?{Authorization:'Bearer '+token}:{})});
const withProfile=path=>path+(path.includes('?')?'&':'?')+'profile='+encodeURIComponent(profile);
async function tool(name,args={}){return (await api('/api/tools/'+name,args)).result;}
function guarded(fn){return (...args)=>{if(args[0]?.type==='submit')args[0].preventDefault();return Promise.resolve().then(()=>fn(...args)).catch(e=>toast(e.message));};}
// signOut false: the server already refused this session (signed out elsewhere, or locked after idling), so only show the right page.
function lock(signOut=true){signOut=signOut!==false;streamAbort?.abort();clearTimeout(refreshTimer);$('#media-dialog').close();clearMedia();const hadToken=Boolean(token);token='';sessionStorage.removeItem('relay-token');$('#workspace').hidden=true;$('#login').hidden=false;$('#token').value='';chatgptState=null;resetWorkspace();
  // Signing out leaves this browser's other accounts signed in; the next one comes to the front.
  (hadToken||!signOut?Promise.resolve():fetch('/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{})).then(()=>showAuth()).catch(()=>{});}
// Clears everything on screen that belongs to one account or WhatsApp profile.
function resetWorkspace(){
  clearQuickReplies();
  profile='main';try{localStorage.setItem('relay-profile',profile);}catch{}
  streamAbort?.abort();clearTimeout(refreshTimer);selected=null;replyTo=null;editing=null;events=[];chats=[];paintTheme();$('#theme-dialog').close();$('#message-input').value='';$('#reply-bar').hidden=true;
  $('#view-inbox').classList.remove('chat-open');$('#search-results').hidden=true;$('#messages').hidden=false;$('#chat-list').innerHTML='';
  $('#chat-header').innerHTML='<div><span class="eyebrow">YOUR INBOX, IN SYNC</span><h2>Select a conversation</h2></div>';
  $('#messages').innerHTML='<div class="empty"><div class="empty-symbol">↗</div><h2>Choose a conversation.</h2><p>Showing chats for this account.</p></div>';
}
function paintStatus(){
  const badge=$('#connection-state');badge.textContent=state.state==='connected'?'Connected':state.state==='pairing'?'Ready to pair':state.state==='connecting'?'Connecting…':'Disconnected';badge.classList.toggle('connected',state.state==='connected');
  $('#connect').textContent=state.state==='connected'?'Manage connection ↗':'Connect WhatsApp ↗';$('#demo-badge').hidden=!state.demo;$('#read-only').textContent=state.readOnly?'· Read-only mode':'';
  $('#quick-replies').disabled=!selected || state.readOnly;const disabled=!selected || state.readOnly || state.state!=='connected';$('#message-input').disabled=!selected || state.readOnly;$('#send').disabled=disabled;
  for(const id of ['attach','schedule'])$('#'+id).disabled=disabled;
  $('#save-draft').disabled=!selected||state.readOnly;
  $('#retry-pair').hidden=!['logged_out','disconnected'].includes(state.state);
  $('#phone-form button').disabled=state.state!=='pairing';
  if(['logged_out','disconnected'].includes(state.state))$('#pair-code').textContent='';
  if($('#pair-dialog').open){
    if(state.state==='connected'){$('#qr-area').innerHTML='<p>Your WhatsApp account is connected.</p>';}
    else if(state.qr)$('#qr-area').innerHTML=`<img src="${escape(state.qr)}" alt="WhatsApp pairing QR code">${state.demo?'<p class="muted"><strong>Practice mode:</strong> there is nothing to scan. Relay links the sample WhatsApp by itself in a few seconds.</p>':''}`;
    else $('#qr-area').innerHTML=`<p>${escape(state.error || (state.state==='connecting'?'Connecting to WhatsApp…':'Waiting for a pairing QR…'))}</p>`;
  }
}
async function loadState(){
  // A remembered profile that was removed (here, in another tab, or before a restart): fall back to Main.
  const toMain=async()=>{profile='main';try{localStorage.setItem('relay-profile',profile);}catch{}return api('/api/state');};
  try{state=await api('/api/state');}catch(e){if(profile==='main'||!/No WhatsApp profile/.test(e.message))throw e;state=await toMain();}
  if(state.profiles&&!state.profiles.some(p=>p.id===profile))state=await toMain();
  paintStatus();paintProfiles();paintSetup();
}
// ----- WhatsApp profiles -----
const STATE_DOT={connected:'●',connecting:'◌',pairing:'◌'};
function paintProfiles(){
  const list=state.profiles||[{id:'main',name:'Main',state:state.state}];const select=$('#profile-select');
  select.innerHTML=list.map(p=>`<option value="${escape(p.id)}">${escape((STATE_DOT[p.state]||'○')+' '+p.name+(p.phone?' · '+p.phone:''))}</option>`).join('')+'<option value="__add">＋ Add another WhatsApp…</option>';
  select.value=profile;$('#profile-select').title=list.length>1?'Switch WhatsApp profile':'Add another WhatsApp';
}
async function switchProfile(id){
  if(id===profile)return;
  if($('#message-input').value.trim()&&!confirm('Switch WhatsApp profile and discard the text in the composer?')){paintProfiles();return;}
  clearQuickReplies();
  profile=id;try{localStorage.setItem('relay-profile',id);}catch{}
  streamAbort?.abort();clearTimeout(refreshTimer);selected=null;replyTo=null;editing=null;events=[];$('#message-input').value='';clearReply();clearMedia();
  $('#view-inbox').classList.remove('chat-open');$('#search-results').hidden=true;$('#messages').hidden=false;
  $('#chat-header').innerHTML='<div><span class="eyebrow">YOUR INBOX, IN SYNC</span><h2>Select a conversation</h2></div>';
  $('#messages').innerHTML='<div class="empty"><div class="empty-symbol">↗</div><h2>Choose a conversation.</h2><p>Showing chats for this WhatsApp.</p></div>';
  await loadState();await refreshChats();renderIntegrations();renderActivity();if(view==='scheduled')await renderScheduled();if(view==='drafts')await renderDrafts();startEvents();
  const p=state.profiles?.find(x=>x.id===profile);toast('Switched to '+(p?.name||'Main'));
  if(state.state==='disconnected'&&p&&!p.main)await connect();
}
// Other profiles' connection dots, every 15 s (only repaint when something changed, so an open menu isn't disturbed).
setInterval(()=>{if($('#workspace').hidden||document.hidden)return;api('/api/profiles').then(list=>{if(JSON.stringify(list)!==JSON.stringify(state.profiles)){state.profiles=list;paintProfiles();}}).catch(()=>{});},15000);
let profileEditing=null;
function openProfileDialog(editing){
  profileEditing=editing;const p=editing&&state.profiles?.find(x=>x.id===editing);
  $('#profile-dialog-title').textContent=p?'Rename or remove “'+p.name+'”.':'Add another WhatsApp.';
  $('#profile-dialog-note').hidden=Boolean(p);$('#profile-save').textContent=p?'Save name':'Add WhatsApp ↗';
  $('#profile-name').value=p?p.name:'';$('#profile-error').textContent='';
  $('#profile-remove-area').hidden=!p||p.main;$('#profile-remove').textContent='Remove this WhatsApp';$('#profile-remove').dataset.armed='';
  $('#profile-dialog').showModal();$('#profile-name').focus();
}
$('#profile-select').addEventListener('change',guarded(async()=>{const id=$('#profile-select').value;if(id==='__add'){paintProfiles();openProfileDialog(null);return;}await switchProfile(id);}));
$('#profile-manage').onclick=()=>openProfileDialog(profile);
$('#profile-form').addEventListener('submit',async e=>{
  e.preventDefault();$('#profile-error').textContent='';const name=$('#profile-name').value.trim();
  try{
    if(profileEditing){await api('/api/profiles/'+encodeURIComponent(profileEditing)+'/rename',{name});$('#profile-dialog').close();await loadState();toast('Renamed to '+name);}
    else{const created=await api('/api/profiles',{name});$('#profile-dialog').close();await loadState();await switchProfile(created.id);}
  }catch(err){$('#profile-error').textContent=err.message;}
});
$('#profile-remove').addEventListener('click',async()=>{
  const button=$('#profile-remove');
  if(!button.dataset.armed){button.dataset.armed='1';button.textContent='Click again to remove it for good';return;}
  try{const id=profileEditing;await api('/api/profiles/'+encodeURIComponent(id)+'/remove',{});$('#profile-dialog').close();if(profile===id)await switchProfile('main');else await loadState();toast('WhatsApp profile removed');}
  catch(err){$('#profile-error').textContent=err.message;}
});
async function openWorkspace(){
  if(addingAccount){addingAccount=false;resetWorkspace();}$('#auth-back').hidden=true;
  await loadState();if(token)sessionStorage.setItem('relay-token',token);if(afterLogin())return;$('#login').hidden=true;$('#workspace').hidden=false;
  await refreshChats();renderIntegrations();renderToolCatalog();startEvents();renderChatGPT().catch(()=>{});
  paintAccounts().catch(()=>{});renderSync().catch(()=>{});
}
// ----- several accounts on this computer -----
let addingAccount=false;
async function paintAccounts(){
  const select=$('#account-select');if(token){select.hidden=true;return;}
  auth=await (await fetch('/auth/status')).json();const list=auth.accounts||[];
  select.innerHTML=list.map(a=>`<option value="${escape(a.id)}">${escape(a.email)}</option>`).join('')+(auth.canAdd?'<option value="__add">＋ Use another account…</option>':'');
  select.value=auth.account||'';select.hidden=!list.length;
}
$('#account-select').addEventListener('change',guarded(async e=>{
  const id=e.target.value;
  if(id==='__add'){ // sign in to (or create) another account without signing out of this one
    e.target.value=auth.account||'';addingAccount=true;streamAbort?.abort();clearTimeout(refreshTimer);
    $('#workspace').hidden=true;$('#login').hidden=false;authTab('signin');$('#auth-back').hidden=false;$('#signin-email').value='';return;
  }
  await authPost('switch',{account:id});resetWorkspace();showView('inbox');await openWorkspace();toast('Switched to '+(auth.accounts?.find(a=>a.id===id)?.email||'the other account'));
}));
$('#auth-back').addEventListener('click',guarded(async()=>{addingAccount=false;await openWorkspace();}));
const clearSignup=()=>{$('#signup-form').reset();$('#verify-code').value='';const guess=(navigator.language||'').split('-')[1];if(guess&&[...$('#signup-country').options].some(o=>o.value===guess))$('#signup-country').value=guess;paintRules();};
// The two tabs on the sign-in page. Both offer the provider buttons; a provider sign-in needs nothing else.
function authTab(name){
  const canCreate=auth.canAdd!==false||!auth.hasAccount;if(name==='signup'&&!canCreate)name='signin';
  panel(name);$('#auth-tabs').hidden=false;for(const b of $$('#auth-tabs [data-tab]')){const on=b.dataset.tab===name;b.classList.toggle('active',on);b.setAttribute('aria-selected',on);b.hidden=b.dataset.tab==='signup'&&!canCreate;}
  paintSocial(name==='signup'?'Sign up':'Continue');$('#signin-note').hidden=!auth.cloud;
  if(name==='signup'){
    $('#setup-token-label').hidden=!auth.hostedSetup;
    // No way to email a code right now: offer the sign-in buttons instead of a form that can't finish.
    const social=(auth.providers||[]).length,noEmail=!auth.emailReady&&social>0;
    $('#signup-form').hidden=noEmail;if(noEmail)$$('#auth-signup [data-social-or]').forEach(e=>e.hidden=true);
    $('#signup-note').textContent=!auth.emailReady?(social?'Sign up with one of these accounts. Email sign-up is unavailable right now.':'Relay can\'t send email codes here: set SMTP_URL in .env (see README) so Relay can send your code.'):auth.hasAccount?'This adds a separate account to this computer, with its own WhatsApp and AI connections. Use a different email from your other account.':'Your account keeps your WhatsApp and AI connections together. You\'ll use it to sign in from now on.';
  }
}
$('#auth-tabs').addEventListener('click',e=>{const b=e.target.closest('[data-tab]');if(!b)return;if(b.dataset.tab==='signup')clearSignup();authTab(b.dataset.tab);});
// ----- an account that follows you to other computers -----
async function renderSync(){
  const card=$('#sync-card');let s;try{s=await api('/api/sync');}catch{card.hidden=true;return;}
  card.hidden=!s.available;if(!s.available)return;
  const noPw=state.account&&state.account.hasPassword===false;$('#sync-password-label').textContent=noPw?'Choose a password for this account (10+ characters)':'Your Relay password';$('#sync-password').autocomplete=noPw?'new-password':'current-password';
  $('#sync-start-form').hidden=s.on||s.waitingForCode;$('#sync-code-form').hidden=!s.waitingForCode;$('#sync-actions').hidden=!s.on;
  $('#sync-text').textContent=s.on?`On for ${s.email}. On another computer, sign in to Relay the same way (your sign-in button and passcode, or your email and password), and this account’s profiles and settings appear there.`:s.waitingForCode?'We emailed you a 6-digit code. Enter it to finish.':(noPw?'Off. You signed in without a password. Choose one here to use this account on another computer; it also locks the synced copy.':'Off. Turn it on to sign in to this account from another computer.');
  $('#sync-note').textContent=s.problem||(s.on?'Each computer links WhatsApp once with its own QR code. Your messages stay on your computers. The synced copy is locked with your password, so the Relay Accounts service can’t read it.':'What travels: your name, country and phone, your WhatsApp profile names, and which AI apps you set up, locked with your password. Your messages and the WhatsApp link itself stay on this computer.');
}
$('#sync-start-form').addEventListener('submit',guarded(async()=>{const s=await api('/api/sync/start',{password:$('#sync-password').value});$('#sync-password').value='';await renderSync();toast(s.on?'This account now follows you to other computers.':'We emailed you a code.');}));
$('#sync-code-form').addEventListener('submit',guarded(async()=>{
  const code=$('#sync-code').value.trim();
  try{await api('/api/sync/confirm',{code});}
  catch(e){if(!/replace the synced copy/.test(e.message)||!confirm(e.message+'\n\nReplace the synced copy with this computer’s account?'))throw e;await api('/api/sync/confirm',{code,replace:true});}
  $('#sync-code').value='';await renderSync();toast('This account now follows you to other computers.');
}));
$('#sync-now').addEventListener('click',guarded(async()=>{await api('/api/sync/now',{});await loadState();await renderSync();toast('Synced');}));
$('#sync-off').addEventListener('click',guarded(async()=>{if(!confirm('Turn this off and delete the synced copy? Your account stays on this computer. Other computers keep their own copy.'))return;await api('/api/sync/off',{});await renderSync();toast('Turned off. The synced copy was deleted.');}));
// The checklist shown after an account arrives on a new computer.
function paintSetup(){
  const el=$('#setup-banner'),s=state.setup;el.hidden=!s;if(!s)return;
  const todo=(state.profiles||[]).filter(p=>p.state!=='connected');
  const apps=[['claudeDesktop','claude-desktop','Claude Desktop'],['claudeCode','claude-code','Claude Code'],['cursor','cursor','Cursor']].filter(([key])=>s.aiApps[key]&&!s.here[key]);
  el.innerHTML='<strong>Welcome back.</strong> This account came from your other computer. To finish on this one: '
    +(todo.length?'link WhatsApp for '+todo.map(p=>`<button class="quiet" data-link="${escape(p.id)}">${escape(p.name)} ↗</button>`).join(' '):'WhatsApp is linked.')
    +apps.map(([,app,label])=>` <button class="quiet" data-app="${app}">Add Relay to ${label} ↗</button>`).join('')
    +' <button class="quiet" data-done>Hide this</button><br><span class="muted">Each computer links WhatsApp with its own QR code. Your messages were not copied here.</span>';
}
$('#setup-banner').addEventListener('click',guarded(async e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.link){if(b.dataset.link!==profile)await switchProfile(b.dataset.link);if(state.state!=='connected'&&state.state!=='pairing')await connect();}
  else if(b.dataset.app){await addLocalApp(b.dataset.app);await loadState();}
  else if('done' in b.dataset){await api('/api/setup/done',{});await loadState();}
}));
$('#remove-account-form').addEventListener('submit',guarded(async()=>{
  if(!confirm('Remove this account from this computer? Its WhatsApp will be unlinked and its messages here deleted. This can’t be undone.'))return;
  const typed=$('#remove-account-password').value;await authPost('remove-account',state.account?.hasPassword===false?{email:typed}:{password:typed});$('#remove-account-password').value='';
  streamAbort?.abort();$('#workspace').hidden=true;$('#login').hidden=false;resetWorkspace();await showAuth();
}));
$('#login-form').addEventListener('submit',async e=>{e.preventDefault();token=$('#token').value.trim();try{await openWorkspace();}catch(err){$('#login-error').textContent=err.message;}});
$('#logout').addEventListener('click',lock);
// ----- account sign-in, sign-up, email code and password reset -----
const COUNTRIES='AF93 AL355 DZ213 AD376 AO244 AG1 AR54 AM374 AU61 AT43 AZ994 BS1 BH973 BD880 BB1 BY375 BE32 BZ501 BJ229 BT975 BO591 BA387 BW267 BR55 BN673 BG359 BF226 BI257 KH855 CM237 CA1 CV238 CF236 TD235 CL56 CN86 CO57 KM269 CG242 CD243 CR506 CI225 HR385 CU53 CY357 CZ420 DK45 DJ253 DM1 DO1 EC593 EG20 SV503 GQ240 ER291 EE372 SZ268 ET251 FJ679 FI358 FR33 GA241 GM220 GE995 DE49 GH233 GR30 GD1 GT502 GN224 GW245 GY592 HT509 HN504 HK852 HU36 IS354 IN91 ID62 IR98 IQ964 IE353 IL972 IT39 JM1 JP81 JO962 KZ7 KE254 KI686 KW965 KG996 LA856 LV371 LB961 LS266 LR231 LY218 LI423 LT370 LU352 MO853 MG261 MW265 MY60 MV960 ML223 MT356 MH692 MR222 MU230 MX52 FM691 MD373 MC377 MN976 ME382 MA212 MZ258 MM95 NA264 NR674 NP977 NL31 NZ64 NI505 NE227 NG234 KP850 MK389 NO47 OM968 PK92 PW680 PS970 PA507 PG675 PY595 PE51 PH63 PL48 PT351 PR1 QA974 RO40 RU7 RW250 KN1 LC1 VC1 WS685 SM378 ST239 SA966 SN221 RS381 SC248 SL232 SG65 SK421 SI386 SB677 SO252 ZA27 KR82 SS211 ES34 LK94 SD249 SR597 SE46 CH41 SY963 TW886 TJ992 TZ255 TH66 TL670 TG228 TO676 TT1 TN216 TR90 TM993 TV688 UG256 UA380 AE971 GB44 US1 UY598 UZ998 VU678 VA39 VE58 VN84 YE967 ZM260 ZW263'.split(' ').map(x=>({code:x.slice(0,2),dial:x.slice(2)}));
const PASSWORD_RULES=[['10+ characters',p=>p.length>=10],['a lowercase letter',p=>/[a-z]/.test(p)],['an uppercase letter',p=>/[A-Z]/.test(p)],['a number',p=>/\d/.test(p)],['a symbol',p=>/[^A-Za-z0-9]/.test(p)]];
let auth={},pendingEmail='';
const params=new URLSearchParams(location.search);
function safeNext(){const n=params.get('next')||'';return n.startsWith('/oauth/authorize?')?n:'';}
function afterLogin(){const n=safeNext();if(n){location.href=n;return true;}return false;}
async function authPost(path,body){const r=await fetch('/auth/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Something went wrong.');return j;}
function panel(name){for(const id of ['signin','signup','verify','reset','unlock'])$('#auth-'+id).hidden=id!==name;$('#auth-tabs').hidden=!['signin','signup'].includes(name);$('#auth-loading').hidden=true;$('#login-error').textContent='';}
function paintRules(){const p=$('#signup-password').value;$('#password-rules').innerHTML=PASSWORD_RULES.map(([label,ok])=>`<li class="${ok(p)?'ok':''}">${label}</li>`).join('');}
function fillCountries(){
  let names;try{names=new Intl.DisplayNames([navigator.language||'en'],{type:'region'});}catch{names={of:c=>c};}
  const list=COUNTRIES.map(c=>({...c,name:names.of(c.code)||c.code})).sort((a,b)=>a.name.localeCompare(b.name));
  $('#signup-country').innerHTML='<option value="">Choose your country</option>'+list.map(c=>`<option value="${c.code}" data-dial="${c.dial}">${escape(c.name)} (+${c.dial})</option>`).join('');
  const guess=(navigator.language||'').split('-')[1];if(guess&&list.some(c=>c.code===guess))$('#signup-country').value=guess;
}
function paintSocial(verb){
  const html=(auth.providers||[]).map(p=>`<a href="/auth/oauth/${encodeURIComponent(p.id)}"><b>${{google:'G',microsoft:'⊞',github:'⌥',facebook:'f'}[p.id]||'↗'}</b> ${verb} with ${escape(p.name)}</a>`).join('');
  for(const el of $$('[data-social]')){el.innerHTML=html;el.hidden=!html;}for(const el of $$('[data-social-or],[data-social-note]'))el.hidden=!html;
}
async function showAuth(){
  auth=await (await fetch('/auth/status')).json();
  if(auth.signedIn&&!addingAccount)return openWorkspace();
  if(auth.locked&&!addingAccount)return paintUnlock();
  authTab(auth.hasAccount?'signin':'signup');
  if(params.get('auth_error'))$('#login-error').textContent=params.get('auth_error');
}
// A provider sign-in proved who this is; the passcode opens the chats (and is chosen on the first sign-in).
function paintUnlock(){
  panel('unlock');const fresh=auth.needsPasscode;$('#unlock-form').reset();
  $('#unlock-title').textContent=fresh?'Create a passcode':'Enter your passcode';
  $('#unlock-existing-label').hidden=!(fresh&&auth.cloud);$('#unlock-forgot').hidden=fresh;paintUnlockMode();
}
function paintUnlockMode(){
  const fresh=auth.needsPasscode,existing=fresh&&$('#unlock-existing').checked;
  $('#unlock-note').textContent=!fresh?`Signed in as ${auth.lockedEmail}. Your passcode keeps your chats private on this computer.`:existing?`Signed in as ${auth.lockedEmail}. Enter the passcode you chose on your other computer to bring your settings here.`:`Signed in as ${auth.lockedEmail}. Choose a passcode of at least 8 characters. Relay asks for it when you sign in and after 15 minutes away, so your chats stay private.`;
  $('#unlock-label').textContent=fresh&&!existing?'New passcode':'Passcode';$('#unlock-passcode').autocomplete=fresh&&!existing?'new-password':'current-password';
  $('#unlock-confirm-label').hidden=!fresh||existing;$('#unlock-confirm').required=fresh&&!existing;
}
$('#unlock-existing').addEventListener('change',paintUnlockMode);
$('#unlock-forgot').addEventListener('click',()=>{panel('reset');$('#reset-email').value=auth.lockedEmail||'';});
$('#unlock-signout').addEventListener('click',async()=>{await fetch('/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{});await showAuth();});
// 15 minutes without touching the page locks it again.
let idleTimer;const IDLE_MS=15*60000;
function idleLock(){
  if(token||$('#workspace').hidden)return;
  fetch('/auth/lock',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{}).then(()=>{streamAbort?.abort();clearTimeout(refreshTimer);$('#media-dialog').close();$('#workspace').hidden=true;$('#login').hidden=false;resetWorkspace();return showAuth();}).catch(()=>{});
}
function touch(){clearTimeout(idleTimer);idleTimer=setTimeout(idleLock,window.RELAY_IDLE_MS||IDLE_MS);}
for(const type of ['pointerdown','keydown','wheel','touchstart'])document.addEventListener(type,touch,{passive:true});touch();
const run=fn=>async e=>{e.preventDefault();$('#login-error').textContent='';const btn=e.target.querySelector('button:not([type="button"])');if(btn)btn.disabled=true;try{await fn(e);}catch(err){$('#login-error').textContent=err.message;}finally{if(btn)btn.disabled=false;}};
$('#signin-form').addEventListener('submit',run(async()=>{await authPost('login',{email:$('#signin-email').value,password:$('#signin-password').value});$('#signin-password').value='';await openWorkspace();}));
$('#unlock-form').addEventListener('submit',run(async()=>{
  const passcode=$('#unlock-passcode').value;
  if(auth.needsPasscode){
    const existing=$('#unlock-existing').checked;
    if(!existing&&passcode!==$('#unlock-confirm').value)throw new Error('The passcodes don\'t match.');
    await authPost('passcode',{passcode,existing});
  }else await authPost('unlock',{passcode});
  $('#unlock-form').reset();await openWorkspace();
}));
$('#signup-password').addEventListener('input',paintRules);
$('#signup-country').addEventListener('change',()=>{const dial=$('#signup-country').selectedOptions[0]?.dataset.dial;const ph=$('#signup-phone');if(dial&&(!ph.value||/^\+\d{0,4}\s?$/.test(ph.value)))ph.value='+'+dial+' ';});
$('#signup-form').addEventListener('submit',run(async()=>{
  if($('#signup-password').value!==$('#signup-confirm').value)throw new Error('The passwords don\'t match.');
  const body={fullName:$('#signup-name').value,country:$('#signup-country').value,phone:$('#signup-phone').value,email:$('#signup-email').value,password:$('#signup-password').value,setupToken:$('#signup-setup-token').value||undefined};
  const r=await authPost('signup',body);
  if(r.signedIn){history.replaceState(null,'',location.pathname+(safeNext()?'?next='+encodeURIComponent(safeNext()):''));clearSignup();return openWorkspace();}
  pendingEmail=r.email;$('#verify-code').value='';$('#verify-email').textContent=r.email;$('#demo-code').hidden=!r.demoCode;$('#demo-code').textContent=r.demoCode?`Demo mode: your code is ${r.demoCode}`:'';panel('verify');$('#verify-code').focus();
}));
$('#verify-form').addEventListener('submit',run(async()=>{await authPost('verify',{email:pendingEmail,code:$('#verify-code').value.trim(),setupToken:$('#signup-setup-token').value||undefined});clearSignup();await openWorkspace();}));
$('#resend-code').addEventListener('click',()=>authPost('resend',{email:pendingEmail}).then(r=>{if(r.demoCode){$('#demo-code').hidden=false;$('#demo-code').textContent=`Demo mode: your code is ${r.demoCode}`;}toast('A new code is on its way.');}).catch(e=>$('#login-error').textContent=e.message));
$('#reset-request-form').addEventListener('submit',run(async()=>{const r=await authPost('reset/request',{email:$('#reset-email').value});$('#reset-request-form').hidden=true;$('#reset-confirm-form').hidden=false;$('#reset-demo-code').hidden=!r.demoCode;$('#reset-demo-code').textContent=r.demoCode?`Demo mode: your code is ${r.demoCode}`:'';}));
$('#reset-confirm-form').addEventListener('submit',run(async()=>{await authPost('reset/confirm',{email:$('#reset-email').value,code:$('#reset-code').value.trim(),password:$('#reset-password').value});$('#reset-password').value='';await openWorkspace();}));
for(const b of $$('[data-go]'))b.addEventListener('click',()=>{panel(b.dataset.go);if(b.dataset.go==='reset'){$('#reset-request-form').hidden=false;$('#reset-confirm-form').hidden=true;$('#reset-email').value=$('#signin-email').value;}});
// Adds a Show/Hide toggle next to each user password box (leaving owner tokens hidden).
function addPasswordToggle(input){
  if(!input)return;
  const wrap=document.createElement('span');wrap.className='password-field';
  input.parentNode.insertBefore(wrap,input);wrap.append(input);
  const button=document.createElement('button');button.type='button';button.className='quiet password-toggle';
  const setShown=shown=>{input.type=shown?'text':'password';button.textContent=shown?'Hide':'Show';button.setAttribute('aria-pressed',String(shown));};
  const hide=()=>{if(!button.hidden)setShown(false);};
  setShown(false);wrap.append(button);
  button.addEventListener('click',()=>setShown(input.type==='password'));
  if(input.form){input.form.addEventListener('submit',hide);input.form.addEventListener('reset',hide);}
}
for(const id of ['#signin-password','#signup-password','#signup-confirm','#reset-password','#sync-password','#remove-account-password','#unlock-passcode','#unlock-confirm'])addPasswordToggle($(id));
fillCountries();paintRules();
if(token)openWorkspace().catch(e=>{$('#login-error').textContent=e.message;lock();});
else showAuth().catch(e=>{$('#auth-loading').hidden=true;$('#login-error').textContent='Could not reach your bridge: '+e.message;});
async function refreshChats(){const asked=profile,list=await tool('list_chats',{limit:500});if(asked!==profile)return; // answer for a profile we've left
  chats=list;$('#chat-count').textContent=chats.length;renderChats();paintTheme();}
function renderChats(){
  const query=$('#chat-search').value.toLowerCase();const filtered=chats.filter(c=>(!unread||Number(c.unreadCount)>0)&&[c.name,c.id].join(' ').toLowerCase().includes(query));
  $('#chat-list').innerHTML=filtered.length?filtered.map(c=>`<button class="chat-item ${c.id===selected?'active':''}" data-chat="${escape(c.id)}"><span class="avatar ${c.id.endsWith('@g.us')?'group':''}">${escape((c.name || c.id).split(' ').slice(0,2).map(s=>s[0]).join('').toUpperCase())}</span><span class="chat-copy"><span class="chat-name-row"><span class="chat-name">${escape(c.name || label(c.id))}</span><span class="chat-time">${time(c.conversationTimestamp)}</span></span><span class="chat-preview">${escape(c.preview || (c.id.endsWith('@g.us')?'Group conversation':'Start a conversation'))}</span></span>${c.unreadCount>0?`<span class="unread-badge">${escape(c.unreadCount)}</span>`:''}</button>`).join(''):'<div class="blank-state">No conversations here yet.<br>Pair WhatsApp to sync your chats.</div>';
}
$('#chat-list').addEventListener('click',guarded(async e=>{const b=e.target.closest('[data-chat]');if(b)await selectChat(b.dataset.chat);}));
$('#chat-search').addEventListener('input',renderChats);
$('#all-filter').onclick=()=>{unread=false;$('#all-filter').classList.add('selected');$('#unread-filter').classList.remove('selected');renderChats();};
$('#unread-filter').onclick=()=>{unread=true;$('#unread-filter').classList.add('selected');$('#all-filter').classList.remove('selected');renderChats();};
$('#new-chat').onclick=guarded(async()=>{
  const value=prompt('Phone number including country code, or exact WhatsApp chat JID:');if(!value)return;
  let chat=value.trim();if(/^\+?\d{7,15}$/.test(chat))chat=chat.replace('+','')+'@s.whatsapp.net';
  await tool('get_messages',{chat,limit:1});
  if(!chats.some(c=>c.id===chat))chats.unshift({id:chat,name:chat.split('@')[0]});await selectChat(chat);
});
async function selectChat(chat){
  if(selecting){selecting=null;paintSelectBar();}closeMenu();
  if(selected && selected!==chat && $('#message-input').value.trim() && !confirm('Switch conversations and discard the text in the composer? Save a draft first if you want to keep it.'))return;
  selected=chat;pageSize=100;replyTo=null;editing=null;$('#message-input').value='';clearReply();showView('inbox');$('#view-inbox').classList.add('chat-open');$('#messages').hidden=false;$('#search-results').hidden=true;
  $('#chat-header').innerHTML=`<div><span class="eyebrow">${chat.endsWith('@g.us')?'GROUP CONVERSATION':'DIRECT CONVERSATION'}</span><h2 title="Back to chats on mobile">${escape(name(chat))}</h2></div><div class="header-actions"><button id="chat-theme" class="quiet" ${state.readOnly?'hidden':''}>Theme</button><button id="export" class="quiet">Export ↓</button></div>`;
  $('#chat-header h2').onclick=()=>$('#view-inbox').classList.remove('chat-open');$('#export').onclick=guarded(exportChat);$('#chat-theme').onclick=guarded(openTheme);paintTheme();renderChats();paintStatus();await refreshMessages(true);
}
async function refreshMessages(scroll=false){
  if(!selected)return;const chat=selected;const messages=await tool('get_messages',{chat,limit:pageSize});if(selected!==chat)return;
  const container=$('#messages'),nearBottom=container.scrollHeight-container.scrollTop-container.clientHeight<100;
  // Top button: more of what's already synced, or (once that's all shown) ask the phone for older history.
  const more=messages.length===pageSize&&pageSize<500,fromPhone=messages.length&&!more&&!state.demo;
  byId.clear();let date='';container.innerHTML=(more?'<button id="load-more" class="load-more">Load earlier messages ↑</button>':fromPhone?'<button id="load-older" class="load-more">Load older messages from your phone ↑</button>':'')+messages.reverse().map(m=>{
    const d=new Date(m.timestamp*1000).toLocaleDateString([],{month:'long',day:'numeric',year:'numeric'});let divider='';if(d!==date){date=d;divider=`<div class="date-divider">${escape(d)}</div>`;}
    byId.set(m.id,m);
    const ringing=m.kind==='call'&&m.call?.outcome==='ringing'&&Date.now()/1000-m.timestamp<120,canTranscribe=m.media?.voiceNote&&!m.fromMe&&!m.transcript&&!m.deleted;
    const actions=m.kind==='call'?(ringing?'<button data-action="decline">Decline</button>':''):`${canTranscribe?'<button data-action="transcribe">Transcribe</button>':''}${m.hasMedia&&!m.deleted?'<button data-action="view-media">View media</button><button data-action="download">Download</button>':''}<button data-action="menu" aria-label="Message options" aria-haspopup="menu">⋯</button>`;
    const flags=`${m.starred?' · ★ starred':''}${m.pinned&&(!m.pinnedUntil||m.pinnedUntil*1000>Date.now())?' · 📌 pinned':''}`;
    const attachment=m.media&&!m.deleted?`<div class="attachment-label">${escape([m.media.voiceNote?'Voice note':m.media.kind,m.media.filename,m.media.durationSeconds!=null?m.media.durationSeconds+' sec':''].filter(Boolean).join(' · '))}</div>`:'';
    const transcript=m.transcript?.text&&!m.deleted?`<div class="transcript">“${escape(m.transcript.text)}”</div>`:'';
    return divider+`<article class="message ${m.fromMe?'mine':''} ${m.deleted?'deleted':''} ${m.kind==='call'?'call-entry':''} ${selecting?.has(m.id)?'selected':''}" data-message="${escape(m.id)}">${selecting?`<input type="checkbox" class="pick" aria-label="Select message" ${selecting.has(m.id)?'checked':''}>`:''}<div class="message-author">${m.fromMe?'You':escape(m.pushName || name(chat))}</div><div class="bubble">${escape(m.deleted?'This message was deleted':m.text || (m.media?'Attachment':'['+m.kind+']'))}${attachment}${transcript}</div><div class="message-meta"><span>${time(m.timestamp)}${m.edited?' · edited':''}${flags}</span><div class="message-actions">${actions}</div></div></article>`;
  }).join('');
  if(!messages.length)container.innerHTML='<div class="empty"><h2>Start the conversation.</h2><p>Only messages synced by WhatsApp appear here.</p></div>';
  if($('#load-more'))$('#load-more').onclick=guarded(async()=>{const old=container.scrollHeight;pageSize=Math.min(500,pageSize+100);await refreshMessages();container.scrollTop=container.scrollHeight-old;});
  if($('#load-older'))$('#load-older').onclick=guarded(async()=>{
    const button=$('#load-older');button.disabled=true;button.textContent='Asking your phone for older messages…';
    const seen=new Set(messages.map(m=>m.id));
    const {before}=await api('/api/history',{chat});
    for(const wait of [2000,4000,8000]){
      await new Promise(r=>setTimeout(r,wait));
      if(selected!==chat || !button.isConnected)return;
      const rows=await tool('get_messages',{chat,limit:500});
      if(selected!==chat || !button.isConnected)return;
      if(rows.some(m=>m.id && !seen.has(m.id) && Number.isFinite(m.timestamp) && Number.isFinite(before) && m.timestamp<before)){
        pageSize=Math.min(500,Math.max(pageSize,rows.length));
        const old=container.scrollHeight;
        await refreshMessages();
        if(selected===chat)container.scrollTop=container.scrollHeight-old;
        return;
      }
    }
    button.disabled=false;
    button.textContent='No earlier messages visible yet. Try again ↑';
  });
  if(scroll||nearBottom)container.scrollTop=container.scrollHeight;
}
function clearReply(){replyTo=null;editing=null;$('#reply-bar').hidden=true;$('#send').textContent='Send message ↗';}
$('#clear-reply').onclick=clearReply;
const textKinds=['conversation','extendedTextMessage'];
const msgText=m=>m?.text||'';
const personOf=m=>m?.pushName||label(m?.sender);
function closeMenu(){const menu=$('#msg-menu');menu.hidden=true;menu.innerHTML='';}
function openMenu(button,id){
  const m=byId.get(id);if(!m)return;const menu=$('#msg-menu');
  const group=selected?.endsWith('@g.us'),other=group&&!m.fromMe&&m.sender&&!String(m.sender).endsWith('@g.us');
  const items=[];
  if(!m.deleted){
    items.push(['reply','Reply']);
    if(other)items.push(['reply-privately','Reply privately']);
    items.push(['react','React'],[m.starred?'unstar':'star',m.starred?'Unstar':'Star'],[m.pinned&&(!m.pinnedUntil||m.pinnedUntil*1000>Date.now())?'unpin':'pin',m.pinned&&(!m.pinnedUntil||m.pinnedUntil*1000>Date.now())?'Unpin':'Pin'],['forward','Forward']);
    if(msgText(m))items.push(['copy','Copy']);
    items.push(['info','Info']);
    if(m.fromMe&&textKinds.includes(m.kind))items.push(['edit','Edit']);
  }
  if(other)items.push(['message-person','Message '+personOf(m)]);
  items.push('-');
  if(!m.deleted&&m.fromMe)items.push(['delete','Delete for everyone']);
  items.push(['delete-for-me','Delete for me'],'-',['select','Select messages']);
  menu.innerHTML=items.map(i=>i==='-'?'<hr>':`<button role="menuitem" data-menu="${i[0]}" data-id="${escape(id)}">${escape(i[1])}</button>`).join('');
  menu.hidden=false;const r=button.getBoundingClientRect(),h=menu.offsetHeight,w=menu.offsetWidth;
  menu.style.left=Math.max(8,Math.min(innerWidth-w-8,r.right-w))+'px';menu.style.top=Math.max(8,Math.min(innerHeight-h-8,r.bottom+4))+'px';menu.querySelector('button')?.focus();
}
function setSelecting(on){selecting=on?new Set():null;paintSelectBar();refreshMessages();}
function paintSelectBar(){
  const bar=$('#select-bar');bar.hidden=!selecting;if(!selecting)return;
  const n=selecting.size;bar.querySelector('span').textContent=n?`${n} selected`:'Tap messages to select them';
  for(const b of bar.querySelectorAll('[data-bulk]'))b.disabled=!n;
}
async function copyText(text){try{await navigator.clipboard.writeText(text);}catch{const t=document.createElement('textarea');t.value=text;document.body.append(t);t.select();document.execCommand('copy');t.remove();}}
function snippet(m){return (msgText(m)||'a message').replace(/\s+/g,' ').slice(0,80);}
async function openPerson(jid,prefill=''){
  if(!chats.some(c=>c.id===jid))chats.unshift({id:jid,name:label(jid)});
  await selectChat(jid);if(prefill){$('#message-input').value=prefill;$('#message-input').focus();}
}
async function runMenu(action,id){
  const m=byId.get(id),chat=selected;if(!m||!chat)return;
  switch(action){
    case 'reply':clearReply();replyTo=id;$('#reply-bar span').textContent='Replying to: '+snippet(m);$('#reply-bar').hidden=false;$('#message-input').focus();break;
    case 'reply-privately':await openPerson(m.sender,`Re: “${snippet(m)}” — `);break;
    case 'message-person':await openPerson(m.sender);break;
    case 'react':{const emoji=prompt('Emoji reaction (leave empty to remove):','👍');if(emoji!==null){await tool('react_message',{chat,id,emoji});toast('Reaction submitted');}break;}
    case 'star':case 'unstar':await tool('star_message',{chat,id,starred:action==='star'});await refreshMessages();toast(action==='star'?'Starred':'Unstarred');break;
    case 'pin':{const d=prompt('Pin for how many days? 1, 7 or 30','7');if(d===null)break;const days=Number(d);if(![1,7,30].includes(days))throw new Error('Choose 1, 7 or 30 days.');await tool('pin_message',{chat,id,pinned:true,days});await refreshMessages();toast('Pinned for '+days+(days===1?' day':' days'));break;}
    case 'unpin':await tool('pin_message',{chat,id,pinned:false});await refreshMessages();toast('Unpinned');break;
    case 'forward':openForward([id]);break;
    case 'info':{const i=await tool('message_info',{chat,id});const when=t=>t?new Date(t*1000).toLocaleString():'';
      const rows=[['Sent',when(i.sent)],...(i.fromMe?[['Status',i.status||'unknown']]:[]),...(i.edited?[['Edited','yes']]:[]),...(i.starred?[['Starred','yes']]:[]),...(i.pinned?[['Pinned','yes']]:[])];
      const people=(i.receipts||[]).map(r=>`<li><strong>${escape(r.name&&r.name!==r.who?r.name:label(r.who))}</strong><small>${r.read?'Read '+escape(when(r.read)):r.delivered?'Delivered '+escape(when(r.delivered)):''}${r.played?' · Played '+escape(when(r.played)):''}</small></li>`).join('');
      $('#info-body').innerHTML=`<dl>${rows.filter(r=>r[1]).map(r=>`<dt>${escape(r[0])}</dt><dd>${escape(r[1])}</dd>`).join('')}</dl>${i.fromMe?`<h3>Delivered and read by</h3>${people?`<ul class="receipts">${people}</ul>`:'<p class="muted">No delivery details yet. WhatsApp only reports them while Relay is running.</p>'}`:''}`;
      $('#info-dialog').showModal();break;}
    case 'copy':await copyText(msgText(m));toast('Copied');break;
    case 'edit':clearReply();editing=id;$('#message-input').value=msgText(m);$('#reply-bar span').textContent='Editing your message';$('#reply-bar').hidden=false;$('#send').textContent='Save edit ↗';$('#message-input').focus();break;
    case 'delete':if(confirm('Delete this message for everyone?')){await tool('delete_message',{chat,id});await refreshMessages();toast('Deletion submitted');}break;
    case 'delete-for-me':if(confirm('Delete this message for you? Other people in the chat will still see it.')){await tool('delete_message_for_me',{chat,id});await refreshMessages();toast('Deleted for you');}break;
    case 'select':selecting=new Set([id]);paintSelectBar();await refreshMessages();break;
  }
}
let forwardIds=[];
function openForward(ids){
  forwardIds=ids;const sel=$('#forward-to');
  sel.innerHTML=chats.filter(c=>c.id!==selected).map(c=>`<option value="${escape(c.id)}">${escape(name(c.id))}</option>`).join('');
  if(!sel.options.length)throw new Error('There is no other chat to forward to.');
  $('#forward-count').textContent=ids.length===1?'1 message':ids.length+' messages';$('#forward-dialog').showModal();
}
$('#forward-form').addEventListener('submit',guarded(async e=>{
  e.preventDefault();const to=$('#forward-to').value,from=selected,ids=[...forwardIds];$('#forward-dialog').close();
  for(const id of ids)await tool('forward_message',{chat:from,id,to});
  if(selecting)setSelecting(false);toast(ids.length===1?'Forwarded':'Forwarded '+ids.length+' messages');
}));
$('#select-bar').addEventListener('click',guarded(async e=>{
  const b=e.target.closest('[data-bulk]');if(!b)return;const ids=[...selecting||[]];const chat=selected;
  const ordered=[...byId.keys()].filter(id=>ids.includes(id));
  switch(b.dataset.bulk){
    case 'cancel':setSelecting(false);break;
    case 'copy':await copyText(ordered.map(id=>{const m=byId.get(id);return `[${new Date(m.timestamp*1000).toLocaleString()}] ${m.fromMe?'You':personOf(m)}: ${msgText(m)||'['+m.kind+']'}`;}).join('\n'));toast('Copied '+ordered.length);break;
    case 'forward':openForward(ordered);break;
    case 'star':for(const id of ordered)await tool('star_message',{chat,id,starred:true});setSelecting(false);toast('Starred');break;
    case 'delete':if(confirm(`Delete ${ordered.length} message${ordered.length===1?'':'s'} for you? Other people will still see them.`)){for(const id of ordered)await tool('delete_message_for_me',{chat,id});setSelecting(false);toast('Deleted for you');}break;
  }
}));
document.addEventListener('click',e=>{if(!e.target.closest('#msg-menu')&&!e.target.closest('[data-action="menu"]'))closeMenu();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeMenu();if(selecting)setSelecting(false);}});
$('#msg-menu').addEventListener('click',guarded(async e=>{const b=e.target.closest('[data-menu]');if(!b)return;closeMenu();await runMenu(b.dataset.menu,b.dataset.id);}));
$('#messages').addEventListener('click',guarded(async e=>{
  const article=e.target.closest('[data-message]');if(!article)return;const id=article.dataset.message;
  if(selecting){if(e.target.closest('[data-action]'))return;selecting.has(id)?selecting.delete(id):selecting.add(id);paintSelectBar();article.classList.toggle('selected',selecting.has(id));const box=article.querySelector('.pick');if(box)box.checked=selecting.has(id);return;}
  const button=e.target.closest('[data-action]');if(!button)return;
  switch(button.dataset.action){
    case 'menu':e.stopPropagation();$('#msg-menu').hidden?openMenu(button,id):closeMenu();break;
    case 'download':{toast('Downloading attachment…');const media=await tool('download_media',{chat:selected,id});download(await mediaBlob(media),media.filename);break;}
    case 'view-media':await showMedia(selected,id);break;
    case 'decline':await tool('decline_call',{chat:selected,callId:id});await refreshMessages(true);toast('Call declined');break;
    case 'transcribe':{
      const chat=selected;button.disabled=true;button.textContent='Transcribing…';
      try{const r=await tool('transcribe_voice_note',{chat,id,waitSeconds:20});await refreshMessages();
        if(r.status==='failed')throw new Error(r.error||'Transcription failed');
        if(r.status!=='complete'){toast('Still transcribing; the text will appear under the voice note');for(let i=0;i<12&&selected===chat;i++){await new Promise(x=>setTimeout(x,5000));await refreshMessages();if(byId.get(id)?.transcript)break;}}}
      catch(e){await refreshMessages();throw e;}
      break;}
  }
}));
$('#composer').addEventListener('submit',guarded(async e=>{
  e.preventDefault();const text=$('#message-input').value.trim(),chat=selected;if(!chat||!text)return;
  $('#send').disabled=true;
  try{await tool(editing?'edit_message':'send_message',editing?{chat,id:editing,text}:{chat,text,...(replyTo?{replyTo}:{}),requestId:crypto.randomUUID()});$('#message-input').value='';clearReply();await refreshMessages(true);await refreshChats();toast(state.demo?'Saved in demo chat':'Message submitted');}finally{paintStatus();}
}));
$('#message-input').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!$('#send').disabled)$('#composer').requestSubmit();}});
// ----- Chat theme: bubble color and wallpaper, for everyone in the chat -----
// Close matches of WhatsApp's bubble colors: [bubble, chat background]. WhatsApp's own pictures show only in WhatsApp.
const THEME_COLORS={'Default':['#dfebd0','#f8faf8'],'WhatsApp-Green':['#1fa855','#e9f6ec'],'Pearl-Indigo':['#5b55d6','#ecebfa'],'Tyrian-Purple':['#8a3f94','#f5eaf6'],'Sunset-Orange':['#d9694a','#fbeee9'],'Merino-Teal':['#2f8078','#e8f4f2'],'Royal-Blue':['#3563dc','#e9effc'],'Dark-Cerulean':['#1c5a80','#e7f0f5'],
  'Charcoal-Green':['#3d4f49','#ebefed'],'Persian-Plum':['#6d2432','#f6e9eb'],'Dune-Mono':['#3a3632','#f0ece7'],'Default-Blue':['#1f74d1','#e8f1fb'],'Default-Mono':['#2b2f31','#eeefef'],'Sky-Blue':['#2f8fc9','#e7f4fb'],'Brown':['#7a5240','#f4ece8'],'Cream':['#efe3c4','#fbf8f0'],'Emerald':['#14805a','#e6f5ee'],
  'Lemon':['#f3e27a','#fdfaea'],'Lime':['#c3e36a','#f6fbe8'],'Pink':['#d8508c','#fcebf2'],'Red':['#c93a3a','#fbeaea'],'Sunrise-Orange':['#e88a2e','#fdf1e5'],'Warm-Yellow':['#f1c84c','#fdf7e5']};
const themeInk=hex=>{const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));return r*.299+g*.587+b*.114>150?'#192c29':'#fff';};
const themeKey=text=>String(text||'').toLowerCase().replace(/@.*$/,'').replace(/[^a-z0-9]+/g,' ').trim(),themeColor=text=>Object.keys(THEME_COLORS).find(k=>themeKey(k)===themeKey(text));
function themeOn(element,theme){
  const id=themeColor(theme?.color),known=id&&id!=='Default'?THEME_COLORS[id]:null,back=/^#[0-9a-f]{6}$/i.test(theme?.background?.light||'')?theme.background.light:null,paper=back||known?.[1];
  for(const [key,value] of [['--bubble',known?.[0]],['--bubble-ink',known&&themeInk(known[0])],['--chat-paper',paper]])value?element.style.setProperty(key,value):element.style.removeProperty(key);
  element.classList.toggle('themed',Boolean(paper));element.classList.toggle('dark-paper',Boolean(back)&&themeInk(back)==='#fff');
}
function paintTheme(){const c=chats.find(c=>c.id===selected);themeOn($('#messages'),c?.myTheme||c?.theme);}
let themeSession=0;
// Drawn again as a JPEG: smaller, and without the place, camera and time that a photo file can carry. Everyone in the chat gets it.
async function wallpaperPhoto(file){
  const url=URL.createObjectURL(file),image=new Image();
  try{
    await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('This browser can’t open that photo. Try a JPEG or PNG.'));image.src=url;});
    const scale=Math.min(1,2560/Math.max(image.naturalWidth,image.naturalHeight)),canvas=document.createElement('canvas'),c=canvas.getContext('2d');
    canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    c.fillStyle='#fff';c.fillRect(0,0,canvas.width,canvas.height);c.drawImage(image,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.88));if(!blob)throw new Error('That photo could not be prepared.');
    const small=document.createElement('canvas');small.width=480;small.height=Math.max(1,Math.round(480*canvas.height/canvas.width));small.getContext('2d').drawImage(canvas,0,0,small.width,small.height);
    return {file:new File([blob],'wallpaper.jpg',{type:'image/jpeg'}),url:small.toDataURL('image/jpeg',.8)};
  }finally{URL.revokeObjectURL(url);}
}
async function openTheme(){
  if(!selected)return;
  const session=++themeSession,chat=selected,owner=profile,here=()=>session===themeSession&&selected===chat&&profile===owner;
  const choices=await tool('set_chat_theme',{chat});if(!here())return;
  const touched=new Set();let whole=null,photo=null; // what the owner changed here, the saved theme they started from, and their own photo
  const box=$('#theme-photo');box.value='';
  const wallpaper=$('#theme-wallpaper'),custom=$('#theme-custom'),pattern=$('#theme-pattern'),group=(title,options)=>{const g=document.createElement('optgroup');g.label=title;g.append(...options);return g;};
  const mine=()=>$('#theme-form input[name=theme-who]:checked').value==='me',base=()=>mine()&&choices.mine||choices.current;
  $('#theme-error').textContent='';$('#theme-name').value='';
  $('#theme-colors').replaceChildren(...choices.colors.map(text=>{
    const wrap=document.createElement('label'),input=document.createElement('input'),dot=document.createElement('span');
    input.type='radio';input.name='theme-color';input.value=text;input.setAttribute('aria-label',text);
    wrap.title=text;dot.style.background=THEME_COLORS[themeColor(text)]?.[0]||'#ccc';wrap.append(input,dot);return wrap;
  }));
  wallpaper.replaceChildren(new Option('Plain','plain'),new Option('My own color…','custom'),new Option('My own photo…','photo'),group('Colors',Object.keys(choices.backgrounds).map(n=>new Option(n,'color:'+n))),group('WhatsApp pictures',choices.pictures.map(n=>new Option(n,'picture:'+n))));
  const forAll=[wallpaper.querySelector('option[value=photo]'),wallpaper.querySelector('optgroup:last-of-type')]; // WhatsApp shows these, Relay can't
  // What the controls say now, as tool arguments.
  const chosen=()=>{
    const [kind,value]=wallpaper.value.split(/:(.*)/s),args={color:$('#theme-colors input:checked')?.value||'Default'};
    if(kind==='keep'||kind==='photo')return args;if(kind==='picture')args.picture=value;else{args.background=kind==='color'?value:kind==='custom'?custom.value:'plain';args.pattern=pattern.checked;}
    return args;
  };
  // Only what changed is sent, so the rest of the theme stays exactly as it is.
  const changes=()=>{
    const a=chosen(),out=whole?{theme:whole}:{};
    if(touched.has('color'))out.color=a.color;
    if(touched.has('wallpaper')){if(a.picture)out.picture=a.picture;else if(a.background)out.background=a.background;else if(wallpaper.value==='photo'&&!photo)throw new Error('Choose a photo first.');}
    if(!mine()&&a.pattern!==undefined&&(touched.has('pattern')||out.background))out.pattern=a.pattern;
    if(!Object.keys(out).length&&!(photo&&wallpaper.value==='photo'))throw new Error('Choose a color, a wallpaper or a saved theme first.');
    return out;
  };
  const preview=()=>{
    const a=chosen(),light=a.background?.startsWith('#')?a.background:choices.backgrounds[a.background];
    custom.hidden=wallpaper.value!=='custom';box.hidden=wallpaper.value!=='photo';
    const own=photo&&!box.hidden;$('#theme-preview').classList.toggle('photo',Boolean(own));$('#theme-preview').style.backgroundImage=own?`url(${photo.url})`:'';$('#theme-pattern-row').hidden=!a.background||mine();$('#theme-picture-note').hidden=!a.picture;
    themeOn($('#theme-preview'),{color:a.color,...(light?{background:{light}}:{})});
  };
  const show=theme=>{
    if(mine()&&theme)theme=theme.reset?null:{color:theme.color,background:theme.background,pattern:true};
    const known=theme&&!theme.reset?theme:{},color=[...$('#theme-colors').querySelectorAll('input')].find(i=>themeKey(i.value)===themeKey(known.color||'Default'));
    for(const i of $('#theme-colors').querySelectorAll('input'))i.checked=i===color&&(known.color||!theme);
    wallpaper.querySelector('option[value=keep]')?.remove();const keep=theme&&!theme.reset&&!known.picture&&!known.background&&known.pattern===undefined;if(keep)wallpaper.prepend(new Option(known.photo?'The photo in this chat':'As it is now','keep'));
    const picture=known.picture&&choices.pictures.find(n=>themeKey(n)===themeKey(known.picture)),back=known.background,named=back&&Object.keys(choices.backgrounds).find(n=>choices.backgrounds[n]===back.light&&back.dark!==back.light);
    if(back&&!named)custom.value=back.light.toLowerCase();
    wallpaper.value=keep?'keep':picture?'picture:'+picture:named?'color:'+named:back?'custom':'plain';pattern.checked=known.pattern??true;preview();
  };
  // A saved theme starts from the chat's look (or the saved theme picked here), so nothing that isn't shown gets lost.
  const toSave=()=>{if(wallpaper.value==='photo'||wallpaper.value==='keep')throw new Error('A photo can’t be saved in a theme. Choose a color or a picture as the wallpaper.');if(mine())return chosen();return {chat,...(touched.size||whole?changes():choices.current&&!choices.current.reset?{}:chosen())};};
  let saved=choices.saved;
  const listSaved=()=>{$('#theme-saved').replaceChildren(new Option(saved.length?'Choose a saved theme…':'None saved yet',''),...saved.map(t=>new Option(t.name,t.name)));$('#theme-saved').disabled=!saved.length;$('#theme-delete').hidden=true;};
  const buttons=[...$('#theme-form').querySelectorAll('button:not(.dialog-close),input,select')],enable=on=>{buttons.forEach(b=>{b.disabled=!on;});if(on)$('#theme-saved').disabled=!saved.length;};
  // An answer that arrives after the owner moved on must not touch the dialog of another chat.
  const run=async work=>{enable(false);$('#theme-error').textContent='';try{await work();}catch(error){if(here())$('#theme-error').textContent=error.message;else toast(error.message);}finally{if(here())enable(true);}};
  const refreshSaved=async(pick='')=>{if(!here())return;const next=(await tool('set_chat_theme',{chat})).saved;if(!here())return;saved=next;listSaved();$('#theme-saved').value=pick;pickSaved();};
  const pickSaved=()=>{const t=saved.find(x=>x.name===$('#theme-saved').value);$('#theme-delete').hidden=!t;if(t)show(t.theme);else show(base());touched.clear();whole=t?.name||null;};
  $('#theme-saved').onchange=pickSaved;
  $('#theme-save').onclick=()=>run(async()=>{const r=await tool('saved_themes',{action:'save',name:$('#theme-name').value,...toSave()});$('#theme-name').value='';await refreshSaved(r.name);toast(r.replaced?'Saved theme replaced':'Theme saved');});
  $('#theme-delete').onclick=()=>run(async()=>{const n=$('#theme-saved').value;if(!n||!confirm('Delete your saved theme “'+n+'”?'))return;await tool('saved_themes',{action:'delete',name:n});await refreshSaved();toast('Saved theme deleted');});
  const send=pick=>run(async()=>{const args=pick();if(!args.reset&&photo&&wallpaper.value==='photo'){args.photo=(await uploadFile(chat,photo.file)).fileId;if(!here())throw new Error('Stopped: the theme was not changed.');}const own=mine();await tool('set_chat_theme',{chat,who:own?'me':'everyone',...args});if(here())$('#theme-dialog').close();toast(own?(args.reset?'Your own theme is removed':'Theme changed, just for you'):args.reset?'Theme reset for everyone':'Theme changed for everyone');await refreshChats();});
  const edit=part=>()=>{touched.add(part);preview();};
  $('#theme-colors').onchange=edit('color');wallpaper.onchange=custom.oninput=edit('wallpaper');pattern.onchange=edit('pattern');
  box.onchange=()=>run(async()=>{const file=box.files[0];photo=null;preview();if(!file)return;const made=await wallpaperPhoto(file);if(!here())return;photo=made;touched.add('wallpaper');preview();});
  // Everyone sees the change, so only the button sends: Enter in a field must not. In the name field it saves.
  $('#theme-form').onkeydown=event=>{if(event.key!=='Enter'||event.isComposing||event.target.tagName==='BUTTON'||event.target.type==='file')return;event.preventDefault();if(event.target.id==='theme-name')$('#theme-save').click();};
  $('#theme-form').onsubmit=event=>{event.preventDefault();return send(changes);};
  $('#theme-reset').onclick=()=>send(()=>({reset:true}));
  $('#theme-dialog').onclose=()=>{if(here())++themeSession;}; // closing while a photo is still uploading stops the change
  $('#theme-form .dialog-close').onclick=()=>$('#theme-dialog').close();
  const audience=()=>{
    const own=mine();for(const o of forAll)o.hidden=o.disabled=own;
    $('#theme-note').textContent=own?'Only you see this, here in Relay. Nothing is sent, and WhatsApp on your phone looks the same.':'Everyone in “'+name(chat)+'” sees the new theme, and WhatsApp tells them it changed. It shows on phones; WhatsApp on a computer or tablet may not show it.';
    $('#theme-send').textContent=own?'Change just for me':'Change for everyone';$('#theme-reset').textContent=own?'Remove my theme':'Back to default';
    $('#theme-saved').value='';photo=null;box.value='';pickSaved();
  };
  for(const i of $('#theme-form').querySelectorAll('input[name=theme-who]')){i.checked=(i.value==='me')===Boolean(choices.mine);i.onchange=audience;}
  enable(true);listSaved();audience();$('#theme-dialog').showModal();
}
const quickDialog = $('#quick-dialog');
let quickSession = 0;
function clearQuickReplies() {
  ++quickSession;
  if (quickDialog.open) quickDialog.close();
  $('#quick-list').replaceChildren();
  $('#quick-create').reset();
  $('#quick-status').textContent = '';
}
$('#quick-replies').onclick = guarded(async () => {
  if (!selected || state.readOnly) return;
  clearQuickReplies();
  const session = quickSession, input = $('#message-input'), list = $('#quick-list');
  const current = () => session === quickSession && quickDialog.open;
  let refreshIndex = 0;
  const refresh = async () => {
    const index = ++refreshIndex;
    const replies = await api('/api/quick-replies');
    if (!current() || index !== refreshIndex) return;
    list.replaceChildren(...replies.map(reply => {
      const option = new Option(reply.title, reply.id);
      option.dataset.text = reply.text;
      return option;
    }));
    $('#quick-insert').disabled = $('#quick-delete').disabled = !replies.length;
  };
  $('#quick-create').onsubmit = async event => {
    event.preventDefault();
    const button = $('#quick-create button');
    button.disabled = true;
    try {
      await api('/api/quick-replies', {title:$('#quick-title').value, text:$('#quick-text').value});
      if (!current()) return;
      $('#quick-create').reset();
      await refresh();
      if (current()) $('#quick-status').textContent = 'Quick reply saved.';
    } catch (error) { if (current()) $('#quick-status').textContent = error.message; }
    finally { if (current()) button.disabled = false; }
  };
  $('#quick-delete').onclick = guarded(async () => {
    if (!list.value) return;
    await api('/api/quick-replies/' + encodeURIComponent(list.value) + '/delete', {});
    if (current()) await refresh();
  });
  $('#quick-insert').onclick = () => {
    const option = list.selectedOptions[0];
    if (!option || input.disabled) return;
    input.setRangeText(option.dataset.text, input.selectionStart, input.selectionEnd, 'end');
    clearQuickReplies();
    input.focus();
  };
  $('#quick-create button').disabled = false;
  $('#quick-insert').disabled = $('#quick-delete').disabled = true;
  quickDialog.showModal();
  await refresh();
});
$('#save-draft').onclick=guarded(async()=>{const text=$('#message-input').value.trim();if(!selected||!text)return toast('Write a message first');await tool('save_draft',{chat:selected,text});toast('Draft saved');});
$('#schedule').onclick=()=>{if(!selected||!$('#message-input').value.trim())return toast('Write a message first');$('#schedule-preview').textContent=$('#message-input').value;const d=new Date(Date.now()+3600000);d.setMinutes(d.getMinutes()-d.getTimezoneOffset());$('#send-at').value=d.toISOString().slice(0,16);$('#schedule-dialog').showModal();};
$('#schedule-form').addEventListener('submit',guarded(async e=>{e.preventDefault();await tool('schedule_message',{chat:selected,text:$('#message-input').value.trim(),sendAt:new Date($('#send-at').value).toISOString()});$('#schedule-dialog').close();$('#message-input').value='';toast('Message scheduled');}));
$('#attach').onclick=e=>{e.stopPropagation();const m=$('#attach-menu');if(!m.hidden){m.hidden=true;return;}m.hidden=false;const r=$('#attach').getBoundingClientRect();m.style.left=Math.max(8,r.left)+'px';m.style.top=Math.max(8,r.top-m.offsetHeight-8)+'px';};
document.addEventListener('click',e=>{if(!e.target.closest('#attach-menu')&&e.target.id!=='attach')$('#attach-menu').hidden=true;});
$('#attach-menu').addEventListener('click',guarded(async e=>{
  const b=e.target.closest('[data-attach]');if(!b)return;$('#attach-menu').hidden=true;if(!selected)return;
  const input=$('#file-input');
  switch(b.dataset.attach){
    case 'file':input.accept='';input.click();break;
    case 'media':input.accept='image/*,video/*';input.click();break;
    case 'poll':$('#poll-form').reset();$('#poll-error').textContent='';$('#poll-dialog').showModal();break;
    case 'event':$('#event-form').reset();$('#event-error').textContent='';$('#event-dialog').showModal();break;
    case 'contact':$('#contact-form').reset();$('#contact-error').textContent='';$('#contact-dialog').showModal();break;
    case 'voice':$('#voice-form').reset();$('#voice-error').textContent='';$('#voice-dialog').showModal();loadVoiceInfo();break;
  }
}));
async function sendFrom(dialogId,errorId,run){
  const chat=selected;if(!chat)return;
  try{await run(chat);$(dialogId).close();await refreshMessages(true);await refreshChats();toast(state.demo?'Saved in demo chat':'Message submitted');}
  catch(e){$(errorId).textContent=e.message;}
}
$('#poll-form').addEventListener('submit',e=>{e.preventDefault();sendFrom('#poll-dialog','#poll-error',async chat=>{
  const options=$('#poll-options').value.split('\n').map(x=>x.trim()).filter(Boolean);
  if(options.length<2)throw new Error('Add at least two options, one per line.');
  await tool('create_poll',{chat,name:$('#poll-question').value.trim(),options,selectableCount:$('#poll-multi').checked?options.length:1});});});
$('#event-form').addEventListener('submit',e=>{e.preventDefault();sendFrom('#event-dialog','#event-error',async chat=>{
  const iso=v=>v?new Date(v).toISOString():undefined;
  await tool('send_event',{chat,name:$('#event-name').value.trim(),description:$('#event-description').value.trim()||undefined,startTime:iso($('#event-start').value),endTime:iso($('#event-end').value)});});});
$('#contact-form').addEventListener('submit',e=>{e.preventDefault();sendFrom('#contact-dialog','#contact-error',async chat=>{
  await tool('send_contact',{chat,name:$('#contact-name').value.trim(),phone:$('#contact-phone').value.trim()});});});
async function loadVoiceInfo(){
  try{
    const caps=(await tool('media_capabilities')).speech||{},settings=await tool('voice_settings');
    $('#voice-engine').textContent=caps.ready?'Voice: '+caps.voice+(caps.natural?'':' (basic). '+(caps.setup||'')):(caps.setup||'No voice is available on this computer.');
    $('#voice-current').textContent=settings.voice?'Speaking voice: '+settings.voice+'.':'';$('#vs-transcribe').checked=!!settings.autoTranscribe;$('#vs-decline').checked=!!settings.autoDecline;$('#vs-message').value=settings.autoDeclineMessage||'';$('#vs-limit').value=settings.maxVoiceNotesPerHour||10;$('#vs-names').value=Object.entries(settings.pronunciations||{}).map(([k,v])=>k+' = '+v).join('\n');
  }catch(e){$('#voice-engine').textContent='Could not check the voice: '+e.message;}
}
$('#voice-form').addEventListener('submit',e=>{e.preventDefault();const button=$('#voice-send');button.disabled=true;button.textContent='Making the voice note…';
  sendFrom('#voice-dialog','#voice-error',async chat=>{
    await tool('send_voice_note',{chat,text:$('#voice-text').value.trim(),speed:$('#voice-speed').value,disclose:$('#voice-disclose').checked,requestId:crypto.randomUUID()});
  }).finally(()=>{button.disabled=false;button.textContent='Send voice note ↗';});});
$('#voice-save').onclick=guarded(async()=>{await tool('voice_settings',{autoTranscribe:$('#vs-transcribe').checked,autoDecline:$('#vs-decline').checked,autoDeclineMessage:$('#vs-message').value.trim()||undefined,maxVoiceNotesPerHour:Number($('#vs-limit').value)||undefined,pronunciations:Object.fromEntries($('#vs-names').value.split('\n').map(l=>l.split('=').map(x=>x.trim())).filter(p=>p.length===2&&p[0]&&p[1]))});toast('Voice settings saved');});
// Voice library: download, test and choose a voice in any language from here, no terminal needed.
const vl={data:null,current:'',timer:null,key:'',open:new Set(),audio:null,last:''};
const vlMB=n=>n>=1000?(n/1000).toFixed(1)+' GB':n+' MB';
async function vlLoad(){
  try{
    const [data,settings]=await Promise.all([api('/api/voices'),tool('voice_settings')]);
    vl.data=data;vl.current=settings.voice||'';vlRender();
    const state=data.job?.state||'';
    if(state==='running'&&!vl.timer)vl.timer=setInterval(vlLoad,1000);
    if(state!=='running'&&vl.timer){clearInterval(vl.timer);vl.timer=null;}
    if(vl.last==='running'&&state==='done')toast(data.job.kind==='engine'?'Voice engine installed':'Download finished');
    if(vl.last==='running'&&state==='error')$('#vl-error').textContent=data.job.error||'The download failed';
    vl.last=state;if(state==='running')$('#vl-error').textContent='';
  }catch(e){$('#vl-error').textContent=e.message;}
}
function vlRender(){
  const d=vl.data;if(!d)return;
  const job=d.job,running=job?.state==='running';
  $('#vl-summary').textContent=`${d.voices.length} voices in ${d.languageCount} languages · ${d.installedCount} downloaded`;
  $('#vl-engine').hidden=d.engineReady;$('#vl-install').disabled=running;
  $('#vl-progress').hidden=!running;
  if(running){const pct=job.total?Math.min(100,Math.round(100*job.done/job.total)):0;if(job.kind==='engine')$('#vl-bar').removeAttribute('value');else $('#vl-bar').value=pct;$('#vl-progress-text').textContent=job.kind==='engine'?(job.message||'Installing…'):`${pct}% · ${job.finished} of ${job.voices} voices · ${job.current}`;}
  const all=$('#vl-all');all.hidden=!d.engineReady||!d.missingMB;all.disabled=running;all.textContent=`Download all languages (${vlMB(d.missingMB)})`;
  const q=$('#vl-search').value.trim().toLowerCase(),f=$('#vl-filter').value,key=[d.installedCount,q,f,vl.current,d.engineReady,running].join('|');
  if(key===vl.key)return;vl.key=key;
  const inUse=vl.current.split('@')[0],groups=new Map();
  for(const v of d.voices){
    if(f==='installed'&&!v.installed||f==='available'&&v.installed)continue;
    if(q&&![v.languageName,v.country,v.language,v.id].some(x=>x.toLowerCase().includes(q)))continue;
    const g=groups.get(v.languageName)||[];g.push(v);groups.set(v.languageName,g);
  }
  const off=!d.engineReady||running?' disabled':'';
  $('#vl-list').innerHTML=[...groups].sort((x,y)=>x[0].localeCompare(y[0])).map(([lang,list])=>{
    const have=list.filter(v=>v.installed).length,missing=list.filter(v=>!v.installed).reduce((n,v)=>n+v.mb,0);
    return `<details data-lang="${escape(lang)}"${vl.open.has(lang)||q?' open':''}><summary>${escape(lang)} <small>· ${list.length} voice${list.length===1?'':'s'}${have?` · ${have} downloaded`:''}</small></summary>${missing?`<p><button type="button" class="quiet" data-vl="lang" data-lang="${escape(lang)}"${off}>Download all ${escape(lang)} voices (${vlMB(missing)})</button></p>`:''}${list.map(v=>`<div class="vl-row" data-id="${escape(v.id)}"><span class="vl-name"><strong>${escape(v.name)}</strong> <small>${escape(v.country)} · ${escape(v.quality)}${v.speakers>1?' · '+v.speakers+' speakers':''}</small></span><span class="vl-actions">${v.installed?`${v.speakers>1?`<input class="vl-speaker" type="number" min="0" max="${v.speakers-1}" value="0" title="Speaker number" aria-label="Speaker number">`:''}<button type="button" data-vl="test">▶ Test</button><button type="button" data-vl="use">${inUse===v.id?'✓ In use':'Use'}</button><button type="button" class="quiet" data-vl="remove">Remove</button>`:`<button type="button" data-vl="get"${off}>Download (${vlMB(v.mb)})</button>`}</span></div>`).join('')}</details>`;
  }).join('')||'<p class="blank-state">No voices match.</p>';
}
async function vlTest(row){
  const speaker=row.querySelector('.vl-speaker')?.value,button=row.querySelector('[data-vl="test"]');button.disabled=true;
  try{
    const res=await fetch(withProfile('/api/voices/test'),{method:'POST',headers:{...authHeaders(),'Content-Type':'application/json'},body:JSON.stringify({voice:row.dataset.id,speaker:speaker===undefined?undefined:Number(speaker),text:$('#vl-text').value.trim()||undefined})});
    if(!res.ok)throw new Error((await res.json()).error||'The test failed');
    const url=URL.createObjectURL(await res.blob());vl.audio?.pause();vl.audio=new Audio(url);vl.audio.onended=()=>URL.revokeObjectURL(url);await vl.audio.play();
  }finally{button.disabled=false;}
}
async function vlStart(body,question){
  if(question&&!confirm(question))return;
  $('#vl-error').textContent='';vl.last='running';await api('/api/voices/download',body);await vlLoad();
}
$('#vl-open').onclick=guarded(async()=>{vl.key='';$('#voices-dialog').showModal();await vlLoad();});
$('#voices-dialog').addEventListener('close',()=>{vl.audio?.pause();clearInterval(vl.timer);vl.timer=null;});
$('#vl-search').addEventListener('input',()=>vlRender());$('#vl-filter').addEventListener('change',()=>vlRender());
$('#vl-install').onclick=guarded(async()=>{$('#vl-error').textContent='';vl.last='running';await api('/api/voices/install-engine',{});await vlLoad();});
$('#vl-cancel').onclick=guarded(async()=>{await api('/api/voices/cancel',{});await vlLoad();});
$('#vl-all').onclick=guarded(()=>vlStart({all:true},`Download every voice (${vlMB(vl.data.missingMB)})? This can take a long time and uses that much disk space. You can cancel at any time.`));
$('#vl-list').addEventListener('toggle',e=>{const g=e.target.dataset?.lang;if(g){e.target.open?vl.open.add(g):vl.open.delete(g);}},true);
$('#vl-list').addEventListener('click',guarded(async e=>{
  const b=e.target.closest('button[data-vl]');if(!b)return;
  const row=b.closest('.vl-row'),action=b.dataset.vl;
  if(action==='get')await vlStart({ids:[row.dataset.id]});
  else if(action==='lang'){const g=vl.data.voices.filter(v=>v.languageName===b.dataset.lang&&!v.installed);await vlStart({ids:g.map(v=>v.id)},`Download ${g.length} ${b.dataset.lang} voice${g.length===1?'':'s'} (${vlMB(g.reduce((n,v)=>n+v.mb,0))})?`);}
  else if(action==='test')await vlTest(row);
  else if(action==='use'){const n=row.querySelector('.vl-speaker')?.value,v=vl.data.voices.find(x=>x.id===row.dataset.id);await tool('voice_settings',{voice:row.dataset.id+(v.speakers>1?'@'+(Number(n)||0):'')});toast('This voice will be used for voice notes');vl.key='';await vlLoad();loadVoiceInfo();}
  else if(action==='remove'){if(!confirm('Remove this voice from this computer? You can download it again later.'))return;await api('/api/voices/remove',{id:row.dataset.id});vl.key='';await vlLoad();}
}));
async function uploadFile(chat,file,mime=file.type){
  const upload=await tool('create_media_upload',{chat,sizeBytes:file.size,mimeType:mime,filename:file.name});
  for(let offset=0;offset<file.size;offset+=1024*1024){
    const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file.slice(offset,offset+1024*1024));});
    await tool('upload_media_chunk',{fileId:upload.fileId,offset,base64:data});toast('Uploading: '+Math.min(100,Math.round((offset+1024*1024)/file.size*100))+'%');
  }
  return upload;
}
$('#file-input').addEventListener('change',guarded(async()=>{
  const file=$('#file-input').files[0];$('#file-input').value='';if(!file||!selected)return;
  const chat=selected,caption=$('#message-input').value;if(!confirm(`Send ${file.name} to ${name(chat)}?`))return;
  const mime=file.type||'application/octet-stream',category=mime.split('/')[0],kind=['image','video','audio'].includes(category)?category:'document';
  const upload=await uploadFile(chat,file,mime);
  await tool('send_media',{chat,fileId:upload.fileId,mimeType:mime,filename:file.name,kind,caption});if(selected===chat)$('#message-input').value='';toast('Attachment submitted');await refreshMessages(true);
}));
function download(blob,filename){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename.replace(/[\x00-\x1f/\\]/g,'_');a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function mediaBlob(file){
  if(file.base64)return new Blob([Uint8Array.from(atob(file.base64),c=>c.charCodeAt(0))],{type:file.mimeType});
  const response=await fetch(withProfile('/api/media/'+encodeURIComponent(file.fileId)),{headers:authHeaders()});
  if(!response.ok)throw new Error((await response.json()).error||'Attachment download failed');return response.blob();
}
function clearMedia(){
  mediaRequest++;clearTimeout(mediaAnalysisTimer);mediaJob=null;$('#media-analyze').disabled=false;$('#media-analysis').hidden=true;$('#media-analysis-output').replaceChildren();$('#media-cancel').hidden=true;for(const player of $('#media-preview').querySelectorAll('audio,video'))player.pause();
  $('#media-preview').replaceChildren();if(mediaUrl)URL.revokeObjectURL(mediaUrl);mediaUrl=null;$('#media-save').onclick=null;$('#media-save').hidden=true;
}
$('#media-dialog').addEventListener('close',()=>{if(!$('#media-dialog').open)clearMedia();});
async function showMedia(chat,id){
  clearMedia();const request=mediaRequest,dialog=$('#media-dialog');$('#media-title').textContent='Attachment';$('#media-details').textContent='Loading attachment…';if(!dialog.open)dialog.showModal();
  let file;
  try{file=await tool('read_media',{chat,id});}catch(e){if(request===mediaRequest)$('#media-details').textContent=e.message;return;}
  if(request!==mediaRequest||!dialog.open)return;
  const mime=file.mimeType.split(';')[0].toLowerCase();let blob;
  try{blob=await mediaBlob(file);}catch(e){if(request===mediaRequest)$('#media-details').textContent=e.message;return;}
  if(request!==mediaRequest||!dialog.open)return;
  mediaUrl=URL.createObjectURL(blob);$('#media-title').textContent=file.filename;
  $('#media-details').textContent=[file.media?.voiceNote?'Voice note':file.media?.kind,file.mimeType,(blob.size/1024/1024).toFixed(2)+' MB',file.caption].filter(Boolean).join(' · ');
  let element;
  if(['image/jpeg','image/png','image/webp','image/gif'].includes(mime)){element=document.createElement('img');element.alt=file.caption||file.filename;element.src=mediaUrl;}
  else if(mime.startsWith('audio/')||mime.startsWith('video/')){element=document.createElement(mime.startsWith('audio/')?'audio':'video');element.controls=true;element.preload='metadata';element.src=mediaUrl;}
  else if(mime.startsWith('text/')||['application/json','application/xml','application/csv'].includes(mime)){element=document.createElement('pre');const text=await blob.slice(0,256000).text();element.textContent=text.slice(0,64000)+(blob.size>256000||text.length>64000?'\n[Preview truncated; download the original for the complete file.]':'');}
  else{element=document.createElement('p');element.textContent='Download this document to open it in a compatible app.';}
  if(request!==mediaRequest||!dialog.open)return;
  $('#media-preview').append(element);$('#media-save').hidden=false;$('#media-save').onclick=()=>download(blob,file.filename);
  $('#media-analysis').hidden=false;$('#media-analyze').onclick=guarded(async()=>{
    const job=await tool('analyze_media',{chat,id,mode:$('#media-analysis-mode').value});if(request!==mediaRequest)return;
    mediaJob=job.jobId;$('#media-analyze').disabled=true;$('#media-cancel').hidden=false;$('#media-analysis-output').textContent='Queued for local processing…';await pollAnalysis(job.jobId,request);
  });
}
$('#media-cancel').onclick=guarded(async()=>{if(mediaJob)await tool('cancel_media_analysis',{jobId:mediaJob});});
async function pollAnalysis(jobId,request,offset=0){
  if(request!==mediaRequest)return;
  const result=await tool('get_media_analysis',{jobId,offset,waitSeconds:2});if(request!==mediaRequest)return;
  const output=$('#media-analysis-output');
  if(result.status==='failed'||result.status==='cancelled'){output.textContent=result.error||'Analysis cancelled';$('#media-analyze').disabled=false;$('#media-cancel').hidden=true;return;}
  if(result.status!=='complete'){output.textContent=result.stage||result.status;mediaAnalysisTimer=setTimeout(()=>pollAnalysis(jobId,request).catch(e=>{output.textContent=e.message;}),1500);return;}
  $('#media-analyze').disabled=false;$('#media-cancel').hidden=true;output.replaceChildren();const text=document.createElement('pre');text.textContent=result.text||'Processing complete.';output.append(text);
  for(const frame of result.frames||[]){const label=document.createElement('p');label.textContent='Frame at '+frame.seconds+' sec';const image=document.createElement('img');image.src='data:image/jpeg;base64,'+frame.base64;image.alt=label.textContent;output.append(label,image);}
  if(result.warnings?.length){const note=document.createElement('p');note.textContent=result.warnings.join(' ');output.append(note);}
  if(result.hasMore){const next=document.createElement('button');next.className='quiet';next.textContent='Next page of text →';next.onclick=guarded(()=>pollAnalysis(jobId,request,result.nextOffset));output.append(next);}
}
async function exportChat(){
  const data=[];let offset=0;toast('Exporting synced messages…');
  while(true){const page=await tool('export_chat',{chat:selected,format:'json',limit:500,offset});data.unshift(...page.data);if(page.count<500)break;offset=page.nextOffset;}
  download(new Blob([JSON.stringify({chat:selected,exportedAt:new Date().toISOString(),messages:data},null,2)],{type:'application/json'}),'whatsapp-'+name(selected)+'.json');toast('Chat exported');
}
$('#global-search').onclick=guarded(async()=>{
  const query=prompt('Search message text across your synced chats:');if(!query)return;const results=await tool('search_messages',{query,limit:100});
  $('#view-inbox').classList.add('chat-open');$('#messages').hidden=true;$('#search-results').hidden=false;$('#search-results').innerHTML=`<h3>Results for “${escape(query)}”</h3><button id="close-search" class="quiet">← Back to conversation</button>`+(results.length?results.map(m=>`<button class="search-hit" data-chat="${escape(m.chat)}"><small>${escape(name(m.chat))} · ${new Date(m.timestamp*1000).toLocaleString()}</small>${escape(m.deleted?'[deleted]':m.text)}</button>`).join(''):'<p class="muted">No matching messages in synced history.</p>');
  $('#close-search').onclick=()=>{$('#search-results').hidden=true;$('#messages').hidden=false;if(!selected)$('#view-inbox').classList.remove('chat-open');};
});
$('#search-results').addEventListener('click',guarded(async e=>{const hit=e.target.closest('[data-chat]');if(hit)await selectChat(hit.dataset.chat);}));
function showView(next){view=next;$$('.view').forEach(v=>v.hidden=v.id!=='view-'+next);$$('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view===next));$('#view-title').innerHTML=({inbox:'Your conversations',scheduled:'A little ahead',drafts:'Room for a thought',connections:'Better, connected',tools:'The possibilities'}[next] || 'Workspace')+'<span class="mint">.</span>';if(next==='scheduled')renderScheduled().catch(e=>toast(e.message));if(next==='drafts')renderDrafts().catch(e=>toast(e.message));if(next==='connections'){renderClients().catch(e=>toast(e.message));renderChatGPT().catch(e=>toast(e.message));}}
$$('[data-view]').forEach(b=>b.onclick=()=>showView(b.dataset.view));
async function renderScheduled(){
  const jobs=await tool('list_scheduled');$('#scheduled-list').innerHTML=jobs.length?jobs.map(j=>`<article class="list-card"><div><h3>${escape(name(j.chat))}</h3><p>${escape(j.text)}</p><small>${new Date(j.due).toLocaleString()} · ${escape(j.status)}${j.error?' · '+escape(j.error):''}</small></div>${j.status==='pending'?`<button class="quiet danger" data-cancel="${escape(j.id)}">Cancel</button>`:''}</article>`).join(''):'<div class="blank-state">No scheduled messages. Write one in a conversation and select Schedule.</div>';
}
$('#scheduled-list').addEventListener('click',guarded(async e=>{const b=e.target.closest('[data-cancel]');if(b){await tool('cancel_scheduled',{id:b.dataset.cancel});await renderScheduled();toast('Schedule cancelled');}}));
async function renderDrafts(){
  const drafts=await tool('list_drafts');$('#draft-list').innerHTML=drafts.length?drafts.map(d=>`<article class="list-card"><div><h3>${escape(name(d.chat))}</h3><p>${escape(d.text)}</p><small>Saved ${new Date(d.updated).toLocaleString()}</small></div><div><button class="quiet" data-open-draft="${escape(d.id)}">Continue ↗</button><br><button class="quiet danger" data-delete-draft="${escape(d.id)}">Delete</button></div></article>`).join(''):'<div class="blank-state">A place for messages you’re still thinking about. Save a draft from any conversation.</div>';
}
$('#draft-list').addEventListener('click',guarded(async e=>{
  const open=e.target.closest('[data-open-draft]'),del=e.target.closest('[data-delete-draft]');
  if(open){const d=(await tool('list_drafts')).find(d=>d.id===open.dataset.openDraft);if(!d)return;await selectChat(d.chat);$('#message-input').value=d.text;}
  if(del){await tool('delete_draft',{id:del.dataset.deleteDraft});await renderDrafts();}
}));
async function renderClients(){
  const clients=await api('/api/clients');
  $('#client-list').innerHTML=clients.length?clients.map(c=>`<div class="list-card"><strong>${escape(c.name)}</strong><button class="quiet danger" data-revoke="${escape(c.id)}">Revoke access</button></div>`).join(''):'<p class="muted">No remote clients registered yet. Local adapters use your owner token.</p>';
}
$('#client-list').addEventListener('click',guarded(async e=>{const button=e.target.closest('[data-revoke]');if(!button || !confirm('Revoke this AI client’s access? It will need to register and sign in again.'))return;await api('/api/clients/'+encodeURIComponent(button.dataset.revoke)+'/revoke',{});await renderClients();toast('AI client access revoked');}));
function renderIntegrations(){
  $('#mcp-url').textContent=state.remote?.published?state.remote.claudeMcpUrl:state.base+'/mcp';
  $('#remote-setup-link').hidden=!state.remote?.published;
  if(state.remote?.published){$('#remote-instructions').textContent='Your private HTTPS relay is live. Open account setup to use the installed ChatGPT plugin and add Claude’s custom web connector.';$('#remote-note').textContent='This is Claude’s MCP address. ChatGPT uses the private Relay plugin. Keep the Mac awake and online.';}
  $('#claude-config').textContent=JSON.stringify(state.localConfig,null,2);
  $('#local-apps').hidden=!state.localApps;
  $('#account-box').hidden=!state.account?.email;$('#account-line').textContent=state.account?.email?`Signed in as ${state.account.email}.`+(state.account.first?'':' Claude sees this account’s WhatsApp as “'+Object.keys(state.localConfig?.mcpServers||{})[0]+'”.'):'';
  $('#remove-account-form').hidden=!state.account||state.account.first||Boolean(token);{const noPw=state.account?.hasPassword===false,box=$('#remove-account-password'),toggle=box.parentElement?.querySelector('.password-toggle');$('#remove-account-label').textContent=noPw?'Type this account’s email to confirm':'Password';box.type=noPw?'email':'password';box.autocomplete=noPw?'off':'current-password';if(toggle){toggle.hidden=noPw;toggle.textContent='Show';toggle.setAttribute('aria-pressed','false');}}
}
async function addLocalApp(app){
  const r=await api('/api/local-apps/'+app,{}),out=$('#local-apps-result');out.hidden=false;
  if(app==='claude-desktop')out.textContent=r.changed?`Added. Quit and reopen Claude Desktop, then ask it about your WhatsApp.${r.backup?' Your previous Claude settings were saved next to the file.':''}`:'Claude Desktop is already set up.';
  else if(app==='cursor')out.textContent=r.changed?`Added. Cursor picks it up within a few seconds (or reopen it), then ask the agent about your WhatsApp.${r.backup?' Your previous Cursor MCP settings were saved next to the file.':''}`:'Cursor is already set up.';
  else out.textContent=!r.installed?'Claude Code isn’t installed on this computer.':r.added?'Added to Claude Code. Start claude and ask about your WhatsApp.':'Claude Code reported a problem: '+(r.error||'unknown');
}
// ----- Connect ChatGPT (chatgpt.js on the server) -----
async function renderChatGPT(){
  const s=chatgptState=await api('/api/chatgpt');$('#chatgpt-card').hidden=!s.available;if(!s.available)return;
  const t=s.tunnel,busy=s.enabled&&!s.url&&!s.error;
  $('#chatgpt-off').hidden=s.enabled&&!s.error;$('#chatgpt-busy').hidden=!busy;$('#chatgpt-live').hidden=!s.url;
  $('#chatgpt-busy-text').textContent=t?.state==='installing'?'Downloading Cloudflare’s tunnel program…':'Getting your public address…';
  $('#chatgpt-door-target').textContent=s.doorTarget;
  if(s.url){$('#chatgpt-url').textContent=s.mcpUrl;$('#chatgpt-note').textContent=s.mode==='tunnel'?'This free address changes when Relay or your computer restarts. If ChatGPT stops reaching WhatsApp, come back here and update the connector with the new address.':'Using your own address. Make sure it forwards to '+$('#chatgpt-door-target').textContent+'.';}
  $('#chatgpt-error-box').hidden=!(s.enabled&&s.error);$('#chatgpt-error').textContent=s.error?'ChatGPT access couldn’t start: '+s.error:'';
  $('#chatgpt-pending').innerHTML=s.pending.map(p=>`<div class="list-card"><div><strong>${escape(p.client)} wants to connect</strong><p>Code <strong class="code-match">${escape(p.code)}</strong>. Approve only if ChatGPT shows the same code.</p></div><div class="local-apps"><button data-chatgpt-approve="${escape(p.id)}">Approve</button><button class="quiet danger" data-chatgpt-deny="${escape(p.id)}">Deny</button></div></div>`).join('');
  const fresh=s.pending.filter(p=>!chatgptSeen.has(p.id));fresh.forEach(p=>chatgptSeen.add(p.id));
  if(fresh.length&&view!=='connections')toast('ChatGPT is asking to connect. Open Connections to approve it.');
}
$('#chatgpt-on').onclick=guarded(async()=>{$('#chatgpt-off').hidden=true;$('#chatgpt-busy').hidden=false;$('#chatgpt-busy-text').textContent='Getting your public address… (up to a minute the first time)';await api('/api/chatgpt/on',{mode:'tunnel'});await renderChatGPT();});
$('#chatgpt-custom-form').onsubmit=guarded(async()=>{await api('/api/chatgpt/on',{mode:'custom',customUrl:$('#chatgpt-custom-url').value});await renderChatGPT();});
$('#chatgpt-off-button').onclick=guarded(async()=>{if(!confirm('Turn off ChatGPT access? ChatGPT will stop reaching your WhatsApp until you turn it on again.'))return;await api('/api/chatgpt/off',{});await renderChatGPT();toast('ChatGPT access is off');});
const chatgptStop=guarded(async()=>{await api('/api/chatgpt/off',{});await renderChatGPT();toast('ChatGPT access is off');});
$('#chatgpt-cancel').onclick=chatgptStop;$('#chatgpt-stop').onclick=chatgptStop;
$('#chatgpt-copy').onclick=guarded(async()=>{await navigator.clipboard.writeText($('#chatgpt-url').textContent);toast('Address copied. Paste it into ChatGPT.');});
$('#chatgpt-pending').addEventListener('click',guarded(async e=>{
  const yes=e.target.closest('[data-chatgpt-approve]'),no=e.target.closest('[data-chatgpt-deny]');
  if(yes){await api('/api/chatgpt/approve/'+encodeURIComponent(yes.dataset.chatgptApprove),{});toast('Approved. ChatGPT can now use your WhatsApp.');await renderClients().catch(()=>{});}
  if(no){await api('/api/chatgpt/deny/'+encodeURIComponent(no.dataset.chatgptDeny),{});toast('Denied');}
  await renderChatGPT();
}));
setInterval(()=>{if(!$('#workspace').hidden&&!document.hidden&&(chatgptState?.enabled||view==='connections'))renderChatGPT().catch(()=>{});},4000);
$('#add-claude-desktop').onclick=guarded(()=>addLocalApp('claude-desktop'));
$('#add-claude-code').onclick=guarded(()=>addLocalApp('claude-code'));
$('#add-cursor').onclick=guarded(()=>addLocalApp('cursor'));
$('.copy-config').onclick=guarded(async()=>{await navigator.clipboard.writeText($('#claude-config').textContent);toast('Local MCP configuration copied.');});
$('#copy-url').onclick=guarded(async()=>{await navigator.clipboard.writeText($('#mcp-url').textContent);toast('MCP URL copied');});
const samples={get_messages:()=>({chat:selected||chats[0]?.id||'15551234567@s.whatsapp.net'}),send_message:()=>({chat:selected||chats[0]?.id||'15551234567@s.whatsapp.net',text:'Hello!'}),search_messages:()=>({query:'meeting'}),wait_updates:()=>({after:state.cursor||0,timeoutSeconds:5}),list_chats:()=>({}),status:()=>({})};
function renderToolCatalog(){
  $('#tool-select').innerHTML=state.tools.map(t=>`<option value="${t.name}">${t.name}${t.write?' · write':' · read'}</option>`).join('');
  $('#tool-catalog').innerHTML=state.tools.map(t=>`<button class="tool-card" data-tool="${t.name}"><small>${t.write?'TAKES ACTION':'READS DATA'}</small><h3>${escape(t.name)}</h3><p>${escape(t.description)}</p></button>`).join('');chooseTool();
}
function chooseTool(){const t=state.tools.find(t=>t.name===$('#tool-select').value);$('#tool-description').textContent=t?.description;$('#tool-args').value=JSON.stringify(samples[t?.name]?.()||{},null,2);}
$('#tool-select').onchange=chooseTool;
$('#tool-catalog').onclick=e=>{const b=e.target.closest('[data-tool]');if(b){$('#tool-select').value=b.dataset.tool;chooseTool();$('#tool-select').scrollIntoView({behavior:'smooth',block:'start'});}};
$('#run-tool').onclick=guarded(async()=>{const t=state.tools.find(t=>t.name===$('#tool-select').value);if(t.write&&!confirm(`Run ${t.name}? This can change WhatsApp data or local drafts/schedules.`))return;$('#tool-result').textContent='Running…';try{$('#tool-result').textContent=JSON.stringify(await tool(t.name,JSON.parse($('#tool-args').value)),null,2);}catch(e){$('#tool-result').textContent=e.message;}});
async function connect(){
  if(state.state==='connected'){$('#pair-dialog').showModal();$('#qr-area').innerHTML='<p>Your WhatsApp account is connected.</p>';return;}
  $('#pair-dialog').showModal();$('#pair-code').textContent='';$('#qr-area').innerHTML='<p>Connecting to WhatsApp…</p>';
  await api('/api/connect',{});await loadState();
}
$('#retry-pair').onclick=guarded(connect);$('#connect').onclick=guarded(connect);$('#empty-connect').onclick=guarded(connect);
$('#phone-form').addEventListener('submit',guarded(async e=>{e.preventDefault();const response=await api('/api/pair',{phone:$('#phone').value});$('#pair-code').textContent=response.code;}));
$('#disconnect').onclick=guarded(async()=>{await api('/api/disconnect',{});await loadState();$('#pair-dialog').close();toast('Bridge disconnected');});
function renderActivity(){
  $('#activity-list').innerHTML=events.length?events.slice(-6).reverse().map(e=>`<div class="activity-item"><strong>${escape(e.type==='message'?(e.data.fromMe?'Message sent':'New message'):e.type.replaceAll('.',' '))}</strong><p>${escape(e.data.text || name(e.chat) || 'Bridge updated')}</p><small>${new Date(e.time).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</small></div>`).join(''):'<div class="activity-item"><strong>All set to connect</strong><p>Updates will appear here.</p><small>Listening for activity</small></div>';
}
async function pollEvents(controller,cursor){
  while(!controller.signal.aborted){
    try{
      const response=await fetch(withProfile('/api/tools/wait_updates'),{method:'POST',headers:{...authHeaders(),'Content-Type':'application/json'},body:JSON.stringify({after:cursor,timeoutSeconds:2,limit:100}),signal:controller.signal});
      if(!response.ok)throw new Error('Live updates unavailable');
      const {result}=await response.json();cursor=result.cursor;
      if(result.events.length){events.push(...result.events);events=events.slice(-40);renderActivity();await refreshChats();if(selected)await refreshMessages();if(view==='scheduled')await renderScheduled();}
      await loadState();
    }catch(e){if(controller.signal.aborted)return;await new Promise(r=>setTimeout(r,2000));}
  }
}
async function startEvents(){
  streamAbort?.abort();const controller=new AbortController();streamAbort=controller;let cursor=state.cursor||0;renderActivity();
  if(!['localhost','127.0.0.1','[::1]'].includes(location.hostname))return pollEvents(controller,cursor);
  while(!controller.signal.aborted){
    try{
      const response=await fetch(withProfile('/api/events?after='+cursor),{headers:authHeaders(),signal:controller.signal});if(!response.ok)throw new Error('Live stream unavailable');
      const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
      while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let end;
        while((end=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);const data=frame.split('\n').filter(s=>s.startsWith('data: ')).map(s=>s.slice(6)).join('\n');if(!data)continue;
          const item=JSON.parse(data);if(frame.startsWith('event: status')){state={...state,...item};await loadState();continue;}
          cursor=item.seq;events.push(item);events=events.slice(-40);renderActivity();clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>Promise.all([refreshChats(),selected?refreshMessages():Promise.resolve(),view==='scheduled'?renderScheduled():Promise.resolve()]).catch(e=>toast(e.message)),200);
        }
      }
    }catch(e){if(controller.signal.aborted)return;$('#connection-state').textContent='Live feed reconnecting…';}
    if(!controller.signal.aborted)await new Promise(r=>{const timer=setTimeout(r,2000);controller.signal.addEventListener('abort',()=>{clearTimeout(timer);r();},{once:true});});
  }
}
// The page's security policy blocks inline onclick, so every dialog's × is handled here.
document.addEventListener('click',e=>{const b=e.target.closest?.('.dialog-close');if(b)b.closest('dialog')?.close();});

// Sends from the AI waiting for the owner's approval: a count on the Send approvals link.
setInterval(()=>{if($('#workspace').hidden||document.hidden)return;api('/api/send-approval').then(s=>{const n=s.pending.length,badge=$('#approval-count');badge.textContent=String(n);badge.hidden=n===0;}).catch(()=>{});},5000);
