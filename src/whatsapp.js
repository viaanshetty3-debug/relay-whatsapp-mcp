import { pollMetadata, observePoll } from './poll-results.js';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { mkdirSync, existsSync, rmSync, writeFileSync, readFileSync, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import QRCode from 'qrcode';
import pino from 'pino';
// CDN answers that mean a stored media link no longer works. Baileys itself only refreshes on 404 and 410.
const MEDIA_REFRESH_STATUS=[403,404,410];
const mediaStatus=error=>error?.output?.statusCode??error?.status??error?.statusCode;
const expiredAfterRefresh=error=>error&&!MEDIA_REFRESH_STATUS.includes(mediaStatus(error))?error:new Error('This older file still could not be downloaded after WhatsApp sent a new link'+(mediaStatus(error)?' (the server answered '+mediaStatus(error)+')':'')+'. Your phone may no longer have it.');
import { hasLinkedCredentials } from './session-state.js';
import { useEncryptedAuthState, sealAuthFolder, readAuthFile } from './vault.js';
import { mediaInfo, MEDIA_KINDS, MEDIA_LIMIT, MEDIA_LIMIT_ERROR, INLINE_MEDIA_LIMIT } from './media.js';
import { voiceSettings } from './voice-settings.js';

// ----- call logs -----
// WhatsApp reports calls three ways: live call events on this linked device, "missed call" notices,
// and call-log entries inside chats. Relay keeps one entry per call in the chat, like WhatsApp does.
const MISSED_STUBS={40:{video:false},41:{video:true},45:{video:false,group:true},46:{video:true,group:true}};
const OUTCOMES=['answered','missed','failed','declined','answered on another device','ongoing','silenced (Do Not Disturb)','silenced (unknown caller)'];
// A profile-photo notice carries only {id, imgUrl}. For unsaved contacts WhatsApp sends a privacy hash instead of the contact,
// and Baileys then reports an ID that is not the contact (it can even be your own number). Don't create a contact row from it.
export function isPhotoNoticeForUnknown(raw,existing) {return !existing&&Object.keys(raw).every(k=>k==='id'||k==='imgUrl');}
export function callText({video,direction,outcome,durationSecs,group}) {
  const what=`${group?'group ':''}${video?'video':'voice'} call`;
  const length=durationSecs>0?(durationSecs>=60?`${Math.floor(durationSecs/60)} min ${durationSecs%60} s`:`${durationSecs} s`):'';
  if(outcome==='missed')return `${video?'📹':'📞'} Missed ${what}`;
  if(outcome==='ringing')return `${video?'📹':'📞'} Incoming ${what}…`;
  const head=`${video?'📹':'📞'} ${direction==='outgoing'?'Outgoing ':direction==='incoming'?'Incoming ':''}${what}`;
  return [head,outcome&&outcome!=='answered'&&outcome!=='ended'?outcome:'',length].filter(Boolean).join(' · ');
}
// Business messages with buttons, lists or templates keep their text in other fields; replies to them too.
export function interactiveText(c) {
  if (!c || typeof c !== 'object') return '';
  const t = c.hydratedTemplate || c.hydratedFourRowTemplate || c.fourRowTemplate;
  const parts = [c.contentText, c.description, c.title, t?.hydratedContentText, t?.hydratedTitleText, c.body?.text, c.header?.title,
    c.selectedDisplayText, c.footerText, c.footer?.text]
    .filter(v => typeof v === 'string' && v.trim());
  const options = [...(c.buttons || []).map(b => b.buttonText?.displayText), ...(c.sections || []).flatMap(x => (x.rows || []).map(r => r.title)),
    ...(t?.hydratedButtons || []).map(b => b.quickReplyButton?.displayText || b.urlButton?.displayText || b.callButton?.displayText),
    ...(c.nativeFlowMessage?.buttons || []).map(b => { try { return JSON.parse(b.buttonParamsJson || '{}').display_text; } catch { return ''; } })]
    .filter(v => typeof v === 'string' && v.trim());
  const text = [...new Set(parts)].join('\n');
  return options.length ? `${text}${text ? '\n' : ''}[Options: ${options.join(' | ')}]` : text;
}

// WhatsApp counts down to logging out a linked device that never shows itself as online, even while it is
// connected. Relay appears online for a few seconds once a day to prevent that (RELAY_PRESENCE_KEEPALIVE=false turns it off).
const KEEPALIVE_MS = 24 * 3600 * 1000, KEEPALIVE_FIRST_MS = 60 * 1000, KEEPALIVE_ONLINE_MS = 3000;

export class WhatsApp extends EventEmitter {
  constructor(store,config,library) {
    super(); this.store=store;this.config=config;this.state='disconnected';this.qr=null;this.stopped=true;this.attempt=0;this.lib=library;this.credentialWrites=Promise.resolve();
  }
  permitted(chat) { return !this.config.allowed.size || this.config.allowed.has(chat); }
  // ----- hidden IDs ("…@lid") → phone numbers -----
  // WhatsApp increasingly addresses people by a hidden ID instead of their number. Relay files every
  // one-to-one chat under the phone number, so a person has one chat, with their contact name.
  lidMap() { if(!this._lids)this._lids=new Map(Object.entries(this.store.kv('lid:map') || {}));return this._lids; }
  learnLid(lid,pn) {
    const bare=j=>String(j||'').replace(/:\d+@/,'@');lid=bare(lid);pn=bare(pn);
    if(!lid.endsWith('@lid') || !pn.endsWith('@s.whatsapp.net') || this.lidMap().get(lid)===pn)return false;
    this.lidMap().set(lid,pn);this.store.kv('lid:map',Object.fromEntries(this.lidMap()));
    if(this.store.getChat(lid) || this.store.messages({chat:lid,limit:1}).length)this.store.mergeChat(lid,pn);
    return true;
  }
  canonical(jid) { const bare=String(jid||'').replace(/:\d+@/,'@');return bare.endsWith('@lid')?(this.lidMap().get(bare) || jid):jid; }
  // Merge chats still filed under a hidden ID, asking WhatsApp's own ID map for the ones Relay hasn't seen yet.
  async resolveLids() {
    for(const c of this.store.list('contacts'))if(c.lid&&c.id?.endsWith('@s.whatsapp.net'))this.learnLid(c.lid,c.id);
    const repo=this.sock?.signalRepository?.lidMapping;
    for(const c of this.store.list('chats')){
      if(!c.id?.endsWith('@lid'))continue;
      const known=this.lidMap().get(c.id);
      if(known){this.store.mergeChat(c.id,known);continue;}
      try{const pn=await repo?.getPNForLID?.(c.id);if(pn)this.learnLid(c.id,pn);}catch{}
    }
  }
  // Older messages: asks the phone for up to 50 messages before the oldest one Relay has for this chat.
  // They arrive a few seconds later through the normal history sync.
  async loadOlder(chat) {
    const sock=this.connected();chat=this.canonical(chat);
    const m=this.store.oldestMessage(chat);
    if(!m)throw new Error('There are no messages in this chat yet to load older ones from.');
    if(typeof sock.fetchMessageHistory!=='function')throw new Error('This WhatsApp library version can\'t load older messages.');
    await sock.fetchMessageHistory(50,m.key,m.timestamp);
    return {requested:true,before:m.timestamp};
  }
  status() { return {state:this.state,account:this.sock?.user?.id || null,error:this.error || null,demo:this.config.demo}; }
  hasSavedSession() {
    if(existsSync(resolve(this.config.dir,'auth-invalid')))return false;
    try{return hasLinkedCredentials(JSON.parse(readAuthFile(resolve(this.config.dir,'auth'),'creds.json',this.store.vault)));}catch{return false;}
  }
  // The live WhatsApp Web revision, remembered for an hour once found; null means "use the library's default".
  async webVersion(){
    if(this.cachedWebVersion&&Date.now()-this.webVersionAt<3600000)return this.cachedWebVersion;
    try{
      const fetchVersion=this.lib.fetchLatestWaWebVersion;
      if(typeof fetchVersion!=='function')return null;
      const result=await fetchVersion({signal:AbortSignal.timeout(10000)});
      if(result?.isLatest&&Array.isArray(result.version)){this.cachedWebVersion=result.version;this.webVersionAt=Date.now();}
    }catch{}
    return this.cachedWebVersion||null;
  }

  keepAlive(sock) {
    clearTimeout(this.keepAliveTimer);
    if (process.env.RELAY_PRESENCE_KEEPALIVE === 'false') return;
    const beat = async () => {
      if (this.sock !== sock || this.stopped) return;
      try { await sock.sendPresenceUpdate('available'); await new Promise(r => setTimeout(r, KEEPALIVE_ONLINE_MS)); if (this.sock === sock) await sock.sendPresenceUpdate('unavailable'); } catch {}
      if (this.sock === sock && !this.stopped) { this.keepAliveTimer = setTimeout(beat, KEEPALIVE_MS); this.keepAliveTimer.unref?.(); }
    };
    this.keepAliveTimer = setTimeout(beat, KEEPALIVE_FIRST_MS); this.keepAliveTimer.unref?.();
  }
  async start() {
    if(!this.stopped && ['connecting','connected','pairing'].includes(this.state)) return this.status();
    const invalidSession=this.state==='logged_out' || existsSync(resolve(this.config.dir,'auth-invalid'));
    clearTimeout(this.retry);this.stopped=false;this.state='connecting';this.error=null;
    this.emit('status',this.status());
    try {
      if(invalidSession) {
        await this.credentialWrites;
        rmSync(resolve(this.config.dir,'auth'),{recursive:true,force:true});
        rmSync(resolve(this.config.dir,'auth-invalid'),{force:true});
        this.attempt=0;
      }
      this.lib ||= await import('@whiskeysockets/baileys');
      const {default:makeWASocket,useMultiFileAuthState,makeCacheableSignalKeyStore,Browsers,DisconnectReason,BufferJSON}=this.lib;
      this.BufferJSON=BufferJSON;
      const authDir=resolve(this.config.dir,'auth');mkdirSync(authDir,{recursive:true,mode:0o700});
      sealAuthFolder(authDir,this.store.vault);
      const {state,saveCreds}=this.store.vault?await useEncryptedAuthState(authDir,this.store.vault,this.lib):await useMultiFileAuthState(authDir);
      const logger=pino({level:'silent'});
      // WhatsApp rejects outdated WhatsApp Web versions with 405 (it did on 2026-11-30), so connect with
      // the live revision when web.whatsapp.com answers, and fall back to the library's built-in one.
      const version=await this.webVersion();
      const sock=makeWASocket({auth:{creds:state.creds,keys:makeCacheableSignalKeyStore(state.keys,logger)},logger,browser:Browsers.ubuntu('Chrome'),markOnlineOnConnect:false,syncFullHistory:true,...(version?{version}:{}),
        getMessage:async key=>this.raw(this.canonical(key.remoteJid),key.id)?.message});
      this.sock=sock;
      const on=(name,fn)=>sock.ev.on(name,(...args)=>{if(this.sock!==sock || this.stopped)return;Promise.resolve().then(()=>{if(this.sock!==sock || this.stopped)return;return fn(...args);}).catch(e=>{this.error=e.message;this.emit('status',this.status());});});
      on('creds.update',()=>{this.credentialWrites=this.credentialWrites.then(saveCreds);return this.credentialWrites;});
      on('connection.update',async ({connection,qr,lastDisconnect})=>{
        if(qr) { const image=await QRCode.toDataURL(qr);if(this.sock!==sock || this.stopped)return;this.state='pairing';this.qr=image;this.error=null;this.emit('status',this.status()); }
        if(connection==='open') {this.keepAlive(sock);this.state='connected';this.qr=null;this.error=null;this.attempt=0;this.emit('status',this.status());try{this.repairStored();}catch{}this.resolveLids().catch(()=>{}).then(()=>{try{this.repairMentions();}catch{}});}
        if(connection==='close') {
          await this.credentialWrites;
          if(this.sock!==sock || this.stopped)return;
          this.qr=null;this.sock=null;
          const code=lastDisconnect?.error?.output?.statusCode;
          this.state=code===DisconnectReason.loggedOut?'logged_out':'disconnected';
          if(code===DisconnectReason.loggedOut) {
            writeFileSync(resolve(this.config.dir,'auth-invalid'),'logged_out\n',{mode:0o600});
            this.stopped=true;
          }
          this.error=code===DisconnectReason.loggedOut?'WhatsApp rejected this session. Select Retry pairing to create a fresh QR or phone pairing code.':`Connection closed${code?' ('+code+')':''}`;
          this.emit('status',this.status());
          if(!this.stopped && code!==DisconnectReason.loggedOut) this.retry=setTimeout(()=>this.start().catch(()=>{}),Math.min(30000,1000*2**this.attempt++));
        }
      });
      on('messaging-history.set',({chats=[],contacts=[],messages=[]})=>{
        for(const c of contacts)this.noteContact(c);
        for(const m of messages)this.noteKey(m?.key);
        this.store.transaction(()=>{
          for(const c of chats){const id=this.canonical(c?.id);if(id && this.permitted(id))this.store.put('chats',{...c,id});}
          for(const c of contacts)if(c?.id && this.permitted(c.id))this.store.put('contacts',c);
          for(const m of messages)this.ingest(m,false);
        });
        this.store.event('history',null,{messages:messages.length});
      });
      on('call',calls=>{for(const c of calls || [])this.onCall(c);});
      on('lid-mapping.update',value=>{for(const v of Array.isArray(value)?value:[value])this.learnLid(v?.lid,v?.pn);});
      on('messages.upsert',({messages,type})=>{for(const m of messages)this.ingest(m,type==='notify');});
      for(const type of ['chats.upsert','chats.update','contacts.upsert','contacts.update'])on(type,items=>{
        for(const raw of items){
          if(!raw?.id)continue;
          if(type.startsWith('contacts')){
            // A profile-photo notice can arrive with an ID that is not a contact (a privacy hash, or your own number). Don't invent a contact from it.
            if(isPhotoNoticeForUnknown(raw,this.store.getRow('contacts',raw.id)))continue;
            this.noteContact(raw);if(this.permitted(raw.id))this.store.put('contacts',raw);continue;}
          const item={...raw,id:this.canonical(raw.id)};if(this.permitted(item.id))this.store.put('chats',item);
        }
        this.store.event(type,null,{count:items.length});
      });
      on('messages.update',updates=>{for(const entry of updates){
        if(!entry?.key?.id || !entry.key.remoteJid)continue;
        const {key:k,update}=entry;
        const key={...k,remoteJid:this.canonical(k.remoteJid)};
        if(!this.permitted(key.remoteJid))continue;
        const old=this.store.getMessage(key.remoteJid,key.id);
        if(old) {
          if(update.message) {
            this.ingest({...this.raw(key.remoteJid,key.id),...update,key,messageTimestamp:old.timestamp},false);
            if(update.message.editedMessage)this.store.message({...this.store.getMessage(key.remoteJid,key.id),edited:true});
          }
          const current=this.store.getMessage(key.remoteJid,key.id);
          const ballots = observePoll(current, update.pollUpdates, jid => this.canonical(String(jid || '').replace(/:\d+@/, '@')));
          if (ballots) current.pollBallots = ballots;
          this.store.message({...current,status:update.status??current.status,deleted:update.messageStubType===1 || current.deleted});
        }
        this.store.event('message.update',key.remoteJid,{id:key.id,status:update.status,deleted:update.messageStubType===1});
      }});
      on('messages.delete',value=>{
        for(const k of value.keys || []){
          if(!k?.id || !k.remoteJid)continue;
          const chat=this.canonical(k.remoteJid),old=this.store.getMessage(chat,k.id);
          if(old)this.store.message({...old,deleted:true});
          if(this.permitted(chat))this.store.event('message.delete',chat,{id:k.id});
        }
      });
      // WhatsApp Business labels: names and colors, and which chats and messages carry them.
      on('labels.edit',label=>this.noteLabel(label));
      on('labels.association',({type,association})=>this.noteLabelAssociation(type,association));
      for(const type of ['messages.reaction','message-receipt.update','presence.update','groups.update','group-participants.update'])on(type,value=>{
        const items=Array.isArray(value)?value:[value];
        for(const item of items){const chat=this.canonical(item.key?.remoteJid || item.id);if(chat && this.permitted(chat)){this.store.event(type,chat,item);if(type==='message-receipt.update')this.noteReceipt(chat,item);}}
      });
      on('chats.delete',ids=>{for(const id of ids)if(id&&this.permitted(id)){this.store.deleteChat(id);this.store.event('chat.delete',id,{id});}});
      return this.status();
    } catch(e) {this.state='disconnected';this.stopped=true;this.error=e.message;throw e;}
  }
  raw(chat,id) { const m=this.store.getMessage(chat,id);return m?.raw?JSON.parse(m.raw,this.BufferJSON?.reviver):undefined; }
  // Contacts and message keys often carry both IDs for a person: remember the pair.
  // @mentions arrive as "@<number>" in the text, with the person's ID (often a hidden "@lid" ID) alongside.
  // Show the name instead: your saved contact name, their WhatsApp profile name, or at least +phone.
  names() { if(!this._names)this._names=new Map(Object.entries(this.store.kv('names') || {}));return this._names; }
  notePushName(jid,name) {
    const id=this.canonical(jid);if(!id || !name || this.names().get(id)===name)return;
    this.names().set(id,name);this.store.kv('names',Object.fromEntries(this.names()));
  }
  nameFor(jid) {
    const bare=String(jid||'').replace(/:\d+@/,'@'),id=this.canonical(bare);
    for(const key of new Set([id,bare])){const c=this.store.getRow?.('contacts',key);const n=c?.name || c?.notify || c?.verifiedName;if(n)return n;}
    const pushed=this.names().get(id) || this.names().get(bare);if(pushed)return pushed;
    return id.endsWith('@s.whatsapp.net')?'+'+id.split('@')[0]:null;
  }
  withNames(text,mentioned=[]) {
    let out=String(text||'');
    for(const j of mentioned){const digits=String(j).split('@')[0].split(':')[0],name=this.nameFor(j);if(digits&&name)out=out.split('@'+digits).join('@'+name);}
    return out;
  }
  // Messages saved before a name was known: fill in names that are known now.
  repairMentions() {
    let fixed=0;
    // First run: learn the profile names people use from the messages already saved.
    if(!this.store.kv('names'))for(const m of this.store.messages({limit:1e9}))if(!m.fromMe&&m.pushName&&m.sender)this.notePushName(m.sender,m.pushName);
    for(const m of this.store.messages({query:'@',limit:1e9})){
      if(!/@\d{5,}/.test(m.text||''))continue;
      let mentioned=m.mentions?.map(x=>x.id);
      if(!mentioned&&m.raw){try{const raw=JSON.parse(m.raw);const body=this.lib?.normalizeMessageContent?.(raw.message) || raw.message || {};const k=Object.keys(body).find(x=>body[x]?.contextInfo);mentioned=body[k]?.contextInfo?.mentionedJid;}catch{}}
      if(!mentioned?.length)continue;
      const text=this.withNames(m.text,mentioned);
      if(text!==m.text){this.store.message({...m,text,mentions:mentioned.map(j=>({id:this.canonical(j),name:this.nameFor(j)}))});fixed++;}
    }
    return fixed;
  }
  noteContact(c) { if(c?.lid&&c.id?.endsWith('@s.whatsapp.net'))this.learnLid(c.lid,c.id);if(c?.id?.endsWith('@lid')&&c.phoneNumber)this.learnLid(c.id,c.phoneNumber); }
  noteKey(k) { if(!k)return;this.learnLid(k.remoteJid,k.remoteJidAlt);this.learnLid(k.participant,k.participantAlt); }
  ingest(m,live=true) {
    this.noteKey(m?.key);
    const chat=this.canonical(m?.key?.remoteJid),id=m?.key?.id;if(!chat || !id || !this.permitted(chat) || chat==='status@broadcast')return;
    let body=this.lib.normalizeMessageContent(m.message) || {};
    if(body.protocolMessage?.editedMessage) {
      const targetId=body.protocolMessage.key?.id;
      if(!targetId)return;
      const old=this.raw(chat,targetId);
      if(old){this.ingest({...old,message:body.protocolMessage.editedMessage},false);const now=this.store.getMessage(chat,targetId);if(now)this.store.message({...now,edited:true});}
      this.store.event('message.edit',chat,{id:targetId});return;
    }
    if(body.protocolMessage) {
      const p=body.protocolMessage;
      if(p.type===0 && p.key?.id){const old=this.store.getMessage(chat,p.key.id);if(old)this.store.message({...old,deleted:true});this.store.event('message.delete',chat,{id:p.key.id});}
      return;
    }
    // Newer WhatsApp sends edits encrypted with the original message's secret: decrypt, then apply as an edit.
    if(body.secretEncryptedMessage){
      const edit=this.decryptEdit(chat,m.key,body.secretEncryptedMessage);
      if(edit)return this.ingest({...m,message:edit},live);
      return; // not readable (yet): never show it as a message
    }
    const missed=MISSED_STUBS[m.messageStubType];
    if(missed)return this.storeCall(chat,id,Number(m.messageTimestamp)||Math.floor(Date.now()/1000),{...missed,direction:'incoming',outcome:'missed'},live,m.key);
    if(body.callLogMesssage){
      const c=body.callLogMesssage,duration=Number(c.durationSecs?.low ?? c.durationSecs) || 0;
      return this.storeCall(chat,id,Number(m.messageTimestamp)||Math.floor(Date.now()/1000),{video:!!c.isVideo,direction:m.key.fromMe?'outgoing':'incoming',outcome:OUTCOMES[c.callOutcome] || 'ended',durationSecs:duration,group:(c.participants||[]).length>1},live,m.key);
    }
    const kind=Object.keys(body).find(k=>!['messageContextInfo','senderKeyDistributionMessage'].includes(k));
    if(!kind)return;
    const content=body[kind];
    const sender=String((m.key.participant&&this.canonical(m.key.participant)) || (m.key.fromMe?this.sock?.user?.id:chat) || '').replace(/:\d+@/,'@');
    if(!m.key.fromMe&&m.pushName)this.notePushName(sender,m.pushName);
    const mentioned=(content?.contextInfo?.mentionedJid || []).filter(j=>typeof j==='string');
    const text=this.withNames(body.conversation || content?.text || content?.caption || content?.name || content?.displayName || interactiveText(content) || '',mentioned);
    const forwarded=!!content?.contextInfo?.isForwarded;
    const timestamp=Number(m.messageTimestamp || Math.floor(Date.now()/1000));
    const media=mediaInfo({message:body});
    const value={...pollMetadata(kind,content),chat,id,key:m.key,fromMe:!!m.key.fromMe,sender,pushName:m.pushName,text,kind,timestamp,status:m.status,hasMedia:!!media,media,...(forwarded?{forwarded:true}:{}),...(mentioned.length?{mentions:mentioned.map(j=>({id:this.canonical(j),name:this.nameFor(j)}))}:{}),raw:JSON.stringify(m,this.BufferJSON.replacer)};
    const fresh=this.store.message(value);
    const oldChat=this.store.getChat(chat);
    this.store.put('chats',{id:chat,...(!oldChat?.conversationTimestamp || timestamp>=Number(oldChat.conversationTimestamp)?{conversationTimestamp:timestamp,preview:text}:{}),...(!m.key.fromMe&&m.pushName&&!chat.endsWith('@g.us')&&!oldChat?.name?{name:m.pushName}:{})});
    if(live&&fresh)this.store.event('message',chat,{...value,raw:undefined});
    if(live&&fresh&&!value.fromMe&&media?.voiceNote)this.emit('voice-note',{chat,id});
  }
  // Decrypts an encrypted edit ("Message Edit"): key = HKDF(original messageSecret, id + original author
  // + editor + "Message Edit"), AES-256-GCM. Returns the inner message (a protocolMessage edit) or null.
  decryptEdit(chat,key,enc) {
    const type=enc.secretEncType;if(!(type===2 || type==='MESSAGE_EDIT'))return null;
    const target=enc.targetMessageKey;if(!target?.id)return null;
    const original=this.raw(chat,target.id);const secret=original?.message?.messageContextInfo?.messageSecret;if(!secret)return null;
    const bin=v=>typeof v==='string'?Buffer.from(v,'base64'):Buffer.from(v||[]),bare=j=>j?String(j).replace(/:\d+@/,'@'):null;
    const me=[this.sock?.user?.lid,this.sock?.user?.id].map(bare).filter(Boolean);
    const authors=k=>[...new Set((k?.fromMe?me:[k?.participant,k?.participantAlt,k?.remoteJid,k?.remoteJidAlt]).map(bare).filter(j=>j&&!j.endsWith('@g.us')))];
    const {hmacSign,aesDecryptGCM,proto}=this.lib;
    const prk=hmacSign(bin(secret),new Uint8Array(32),'sha256');
    // The original author comes from the stored original: the edit's own targetMessageKey says fromMe
    // from the editor's side.
    for(const creator of authors(original.key || target))for(const editor of authors(key)){
      try{
        const info=Buffer.concat([Buffer.from(target.id),Buffer.from(creator),Buffer.from(editor),Buffer.from('Message Edit'),new Uint8Array([1])]);
        const plain=aesDecryptGCM(bin(enc.encPayload),hmacSign(info,prk,'sha256'),bin(enc.encIv),Buffer.alloc(0));
        return proto.Message.decode(plain);
      }catch{}
    }
    return null;
  }
  // Earlier versions stored encrypted edits as unreadable messages: apply them now and remove the rows.
  repairStored() {
    for(const m of this.store.messagesOfKind('secretEncryptedMessage')){
      const raw=m.raw?JSON.parse(m.raw,this.BufferJSON?.reviver):null;
      const edit=raw&&this.decryptEdit(m.chat,raw.key,raw.message?.secretEncryptedMessage || {});
      if(edit)this.ingest({...raw,message:edit},false);
      this.store.deleteMessage(m.chat,m.id);
    }
  }
  // One entry per call, keyed by the call ID, so later updates (answered, ended) refine the same entry.
  storeCall(chat,id,timestamp,info,live,key) {
    if(!chat || !id || !this.permitted(chat))return;
    const old=this.store.getMessage(chat,id),merged={...(old?.call||{}),...info};
    if(old?.call?.outcome&&old.call.outcome!=='ringing'&&info.outcome==='ringing')return; // don't go backwards
    const text=callText(merged);
    const value={chat,id,key:key || {remoteJid:chat,id,fromMe:merged.direction==='outgoing'},fromMe:merged.direction==='outgoing',sender:merged.direction==='outgoing'?this.sock?.user?.id:chat,text,kind:'call',timestamp:old?.timestamp || timestamp,call:merged,hasMedia:false};
    const fresh=this.store.message(value);
    const chatRow=this.store.getChat(chat);
    if(!chatRow?.conversationTimestamp || value.timestamp>=Number(chatRow.conversationTimestamp))this.store.put('chats',{id:chat,conversationTimestamp:value.timestamp,preview:text});
    if(live)this.store.event(fresh?'call':'call.update',chat,{...value});
  }
  // Live call events reach Relay because it's a linked device: incoming calls ring here too.
  onCall(c) {
    if(!c?.id)return;
    this.learnLid(c.from,c.callerPn);
    const chat=this.canonical(c.isGroup&&c.groupJid?c.groupJid:(c.callerPn || c.chatId || c.from));
    if(!chat)return;
    const at=Math.floor(new Date(c.date).getTime()/1000) || Math.floor(Date.now()/1000);
    const live=this._calls || (this._calls=new Map()),state=live.get(c.id) || {};
    const base={video:!!c.isVideo,group:!!c.isGroup,direction:'incoming',callFrom:c.from};
    if(c.status==='offer' || c.status==='ringing'){live.set(c.id,{...state,start:at});this.storeCall(chat,c.id,at,{...base,outcome:'ringing'},true);if(!state.start)this.autoDecline(chat,c,base).catch(()=>{});return;}
    if(c.status==='accept'){live.set(c.id,{...state,accepted:at});return this.storeCall(chat,c.id,at,{...base,outcome:'answered'},true);}
    if(c.status==='reject'){live.delete(c.id);return this.storeCall(chat,c.id,at,{...base,outcome:'declined'},true);}
    if(c.status==='timeout'){live.delete(c.id);return this.storeCall(chat,c.id,at,{...base,outcome:'missed'},true);}
    if(c.status==='terminate'){
      live.delete(c.id);
      const durationSecs=state.accepted?Math.max(0,at-state.accepted):0;
      const outcome=state.accepted?'answered':(this.store.getMessage(chat,c.id)?.call?.outcome==='ringing'?'missed':undefined);
      return this.storeCall(chat,c.id,at,{...base,...(outcome?{outcome}:{}),...(durationSecs?{durationSecs}:{})},true);
    }
  }
  // Optional (off by default): decline a ringing one-to-one call and text the caller once in a while, so a call doesn't go unanswered.
  async autoDecline(chat,c,base) {
    const settings=voiceSettings(this.store);
    if(!settings.autoDecline||base.group||chat.endsWith('@g.us')||!this.sock?.rejectCall||this.state!=='connected')return;
    await this.sock.rejectCall(c.id,c.from);
    this.storeCall(chat,c.id,Math.floor(Date.now()/1000),{...base,outcome:'declined'},true);
    const key='auto-decline:'+chat,last=Number(this.store.kv(key)||0),now=Date.now();
    if(now-last>600000){this.store.kv(key,now);await this.send(chat,{text:settings.autoDeclineMessage});} // one text per caller per 10 minutes
  }
  // ----- WhatsApp Business labels -----
  labels() { return this.store.kv('labels') || {}; }
  noteLabel(l) {
    if(!l?.id)return;const all=this.labels();
    all[l.id]={...(all[l.id]||{}),id:String(l.id),name:l.name ?? all[l.id]?.name ?? '',color:l.color ?? all[l.id]?.color ?? 0,deleted:!!l.deleted,...(l.predefinedId?{predefinedId:String(l.predefinedId)}:{})};
    this.store.kv('labels',all);this.store.event('label',null,{label:all[l.id]});
  }
  noteLabelAssociation(type,a) {
    if(!a?.labelId||!a.chatId)return;
    const all=this.store.kv('label-links') || {},chat=this.canonical(a.chatId),key=a.messageId?`${chat} ${a.messageId}`:chat;
    const set=new Set(all[a.labelId] || []);type==='remove'?set.delete(key):set.add(key);all[a.labelId]=[...set];
    this.store.kv('label-links',all);
  }
  labelLinks() { return this.store.kv('label-links') || {}; }
  // The phone's app: "smba"/"smbi" is WhatsApp Business (Android/iPhone); labels exist only there.
  business() { const p=this.sock?.authState?.creds?.platform;return p?String(p).startsWith('smb'):undefined; }
  // Send a message WhatsApp's own format describes but Baileys' sendMessage doesn't build (list and
  // interactive replies), quoting the message it answers.
  async sendProto(chat,message,quoted) {
    const sock=this.connected();
    const m=this.lib.generateWAMessageFromContent(chat,message,{userJid:sock.user.id,...(quoted?{quoted}:{})});
    await sock.relayMessage(chat,m.message,{messageId:m.key.id});
    this.ingest(m,true);return {id:m.key.id,chat,key:m.key,status:'submitted'};
  }
  connected() { if(this.state!=='connected' || !this.sock)throw new Error('WhatsApp is not connected. Pair it in the dashboard first.');return this.sock; }
  // Remembers who got and who read one of your messages, for "Info" in the dashboard.
  noteReceipt(chat,item){
    const id=item.key?.id,r=item.receipt,who=r?.userJid&&this.canonical(r.userJid);if(!id||!who)return;
    const m=this.store.getMessage(chat,id);if(!m||!m.fromMe)return;
    const sec=v=>{const n=Number(v?.toNumber?.()??v);return n>0?n:undefined;};
    const old=m.receipts?.[who]||{};
    this.store.message({...m,receipts:{...(m.receipts||{}),[who]:{...old,delivered:sec(r.receiptTimestamp)??old.delivered,read:sec(r.readTimestamp)??old.read,played:sec(r.playedTimestamp)??old.played}}});
  }
  async pair(phone) {
    if(!/^\d{7,15}$/.test(phone))throw new Error('Use 7–15 digits including country code, without +');
    if(!this.sock || this.state!=='pairing')throw new Error('Connect first, then wait until the QR code appears before requesting a phone code');
    return {code:await this.sock.requestPairingCode(phone)};
  }
  async send(chat,content,options={}) {
    const m=await this.connected().sendMessage(chat,content,options);
    if(!m)throw new Error('WhatsApp returned no message acknowledgment');
    this.ingest(m,true);return {id:m.key.id,chat,key:m.key,status:'submitted'};
  }
  // Opens a media download. An older file's stored link may have expired (the CDN answers 403, 404 or 410):
  // ask the phone for a new link once with updateMediaMessage, keep it, and try again. Needs WhatsApp
  // connected only for that refresh, so files with a working link still download while offline.
  async mediaStream(chat,id,raw) {
    let refreshed=false;
    const refresh=async message=>{refreshed=true;return this.refreshMediaLink(chat,id,message);};
    const ctx={logger:pino({level:'silent'}),reuploadRequest:refresh};
    try{return await this.lib.downloadMediaMessage(raw,'stream',{},ctx);}
    catch(error){
      if(refreshed)throw expiredAfterRefresh(error);
      if(!MEDIA_REFRESH_STATUS.includes(mediaStatus(error)))throw error;
      const fresh=await refresh(raw);
      try{return await this.lib.downloadMediaMessage(fresh,'stream',{},{...ctx,reuploadRequest:async()=>{throw expiredAfterRefresh(null);}});}
      catch(again){throw expiredAfterRefresh(again);}
    }
  }
  // Baileys' updateMediaMessage waits for the phone with no time limit, so Relay sets one.
  async refreshMediaLink(chat,id,message) {
    let sock;try{sock=this.connected();}
    catch{throw new Error('This file\'s download link has expired. Connect WhatsApp so Relay can ask your phone for a new link, then try again.');}
    const ms=Number(process.env.MEDIA_REFRESH_TIMEOUT_MS)||30000;let timer;
    try{
      const updated=await Promise.race([sock.updateMediaMessage(message),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),ms);})]);
      const fresh=updated?.message?updated:message;
      this.ingest({...fresh,messageTimestamp:this.raw(chat,id)?.messageTimestamp??fresh.messageTimestamp},false);
      this.store.event('media.refreshed',chat,{id});
      return fresh;
    }catch(error){
      if(error?.message==='timeout')throw new Error('This file\'s download link has expired, and your phone did not send a new one within '+Math.ceil(ms/1000)+(Math.ceil(ms/1000)===1?' second':' seconds')+'. Make sure the phone is online, then try again.');
      if(mediaStatus(error)===404)throw new Error('This file\'s download link has expired, and your phone no longer has the file, so WhatsApp cannot make a new link.');
      throw new Error('This file\'s download link has expired, and WhatsApp could not make a new one: '+(error?.message||error));
    }finally{clearTimeout(timer);}
  }
  async download(chat,id,maxBytes=INLINE_MEDIA_LIMIT) {
    const limitError=maxBytes===MEDIA_LIMIT?MEDIA_LIMIT_ERROR:'Media exceeds the inline download limit';
    const raw=this.raw(chat,id);if(!raw)throw new Error('Message not found');
    const body=this.lib.normalizeMessageContent(raw.message);
    const media=Object.entries(body || {}).find(([kind,value])=>MEDIA_KINDS[kind] && value?.mediaKey)?.[1];
    if(!media)throw new Error('No downloadable media');
    if((mediaInfo({message:body})?.sizeBytes || 0)>maxBytes)throw new Error(limitError);
    const stream=await this.mediaStream(chat,id,raw);
    const chunks=[];let size=0;for await(const c of stream){size+=c.length;if(size>maxBytes){stream.destroy?.();throw new Error(limitError);}chunks.push(c);}
    return {mimeType:media.mimetype || 'application/octet-stream',filename:media.fileName || id,base64:Buffer.concat(chunks).toString('base64')};
  }
  async downloadToFile(chat,id,destination,{checkSpace}={}) {
    const raw=this.raw(chat,id);if(!raw)throw new Error('Message not found');
    const body=this.lib.normalizeMessageContent(raw.message),media=Object.entries(body||{}).find(([kind,value])=>MEDIA_KINDS[kind]&&value?.mediaKey)?.[1];
    if(!media)throw new Error('No downloadable media');
    const expected=mediaInfo({message:body})?.sizeBytes||0;
    if(expected>MEDIA_LIMIT)throw new Error(MEDIA_LIMIT_ERROR);
    if(expected)checkSpace?.(expected);
    const stream=await this.mediaStream(chat,id,raw);
    let size=0;const guard=new Transform({transform(chunk,_encoding,callback){size+=chunk.length;callback(size>MEDIA_LIMIT?new Error(MEDIA_LIMIT_ERROR):null,chunk);}});
    try{await pipeline(stream,guard,createWriteStream(destination,{flags:'w',mode:0o600}));}
    catch(error){rmSync(destination,{force:true});if(error?.code==='ENOSPC')throw new Error('The disk filled up while downloading this attachment, so the partial file was removed. Free up space and try again.');throw error;}
    return {mimeType:media.mimetype||'application/octet-stream',filename:media.fileName||id,sizeBytes:size};
  }
  // Unlinks this device from the WhatsApp account (used when a profile is removed).
  async logout() {const sock=this.sock;if(sock&&this.state==='connected'){try{await sock.logout();}catch{}}await this.stop();}
  async stop() {this.stopped=true;clearTimeout(this.retry);clearTimeout(this.keepAliveTimer);const sock=this.sock;this.sock=null;sock?.end(new Error('Bridge stopped'));await this.credentialWrites;this.state='disconnected';this.qr=null;this.emit('status',this.status());}
}
