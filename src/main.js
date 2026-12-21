import { resolve } from 'node:path';
import { createServer } from 'node:http';
import { config } from './config.js';
import { Store } from './store.js';
import { openVault } from './vault.js';
import { WhatsApp } from './whatsapp.js';
import { DemoWhatsApp } from './demo.js';
import { Bridge } from './tools.js';
import { createApp } from './server.js';
import { Profiles } from './profiles.js';
import { Spaces } from './spaces.js';
import { openBrowser, shouldOpenBrowser } from './open-browser.js';
const cfg=config();
let store;
try{store=new Store(resolve(cfg.dir,'bridge.sqlite'),{vault:cfg.demo?null:openVault(cfg.dir)});}
catch(e){console.error(`Relay can't open its data: ${e.message}`);process.exit(1);}
const wa=cfg.demo?new DemoWhatsApp(store,cfg):new WhatsApp(store,cfg);
const bridge=new Bridge(store,wa,cfg);
const profiles=new Spaces(cfg,new Profiles(cfg,bridge)); // every account on this computer
const app=createApp(profiles,cfg);
let activeRequests=0,draining=false,tick;
let startingUpdate=Boolean(process.send && process.env.RELAY_WAIT_FOR_ACTIVATION==='1');
app.locals.updateDraining=startingUpdate;
const server=createServer((request,response)=>{
  if(draining || startingUpdate){response.writeHead(503,{'Retry-After':'5'});response.end('Relay is restarting for an update.');return;}
  // The dashboard's event stream is read-only and reconnects after a restart.
  if(!(request.method==='GET' && request.url.split('?')[0]==='/api/events')){
    activeRequests++;
    response.once('close',()=>activeRequests--);
  }
  app(request,response);
});
function connectSavedProfiles(){
  app.locals.chatgpt.resume(); // ChatGPT access comes back on if it was on
  if(process.env.RELAY_RESUME_PROFILES){
    for(const [account,profile] of JSON.parse(process.env.RELAY_RESUME_PROFILES)){
      const wa=profiles.get(account)?.profiles.all().find(entry=>entry.id===profile)?.bridge.wa;
      if(wa?.hasSavedSession?.())wa.start().catch(e=>console.error('WhatsApp reconnect:',e.message));
    }
  }else if(cfg.autoConnect)profiles.reconnect();
}
server.listen(cfg.port,cfg.host,()=>{
  console.log(`WhatsApp AI Bridge${cfg.demo?' — DEMO':''}\nDashboard: ${cfg.base}\nMCP: ${cfg.base}/mcp`);
  console.log('Open the dashboard to sign in or create your account.');
  if(!startingUpdate){
    if(shouldOpenBrowser({production:cfg.production}))openBrowser(cfg.base);
    connectSavedProfiles();
  }
  if(!wa.hasSavedSession?.())console.log('Click Connect WhatsApp in the dashboard to pair.');
  process.send?.({type:'relay-ready'});
});
server.on('error',async e=>{
  // Already running (for example, the background service): just open it.
  if(e.code==='EADDRINUSE'){
    const ok=await fetch(`http://127.0.0.1:${cfg.port}/healthz`).then(r=>r.ok).catch(()=>false);
    if(ok){console.log(`Relay is already running: ${cfg.base}`);if(shouldOpenBrowser({production:cfg.production}))openBrowser(cfg.base);store.close();process.exit(0);}
    console.error(`Port ${cfg.port} is in use by another program. Set PORT in .env to use a different one.`);process.exit(1);
  }
  console.error(e.message);process.exit(1);
});
const timer=setInterval(()=>{
  if(draining || startingUpdate || tick)return;
  tick=profiles.tick().catch(e=>console.error('Scheduler:',e.message)).finally(()=>{tick=null;});
},1000);
let closing=false;
async function shutdown(){if(closing)return;closing=true;clearInterval(timer);await app.locals.chatgpt.close().catch(()=>{});await profiles.stop();server.close();server.closeAllConnections();store.close();process.exit(0);}
async function stopForUpdate(){
  if(draining || closing)return;
  const busy=activeRequests || tick || app.locals.updateBusy() || profiles.all().some(space=>
    space.router.activeCalls || space.profiles.all().some(({bridge})=>bridge.wa.state==='pairing' ||
      [...(bridge.analysis?.jobs.values() || [])].some(job=>['queued','running'].includes(job.status))));
  if(busy){
    process.send?.({type:'relay-update-deferred'});
    return;
  }
  draining=app.locals.updateDraining=true;
  const profilesToResume=profiles.all().flatMap(space=>space.profiles.all()
    .filter(({bridge})=>['connected','connecting'].includes(bridge.wa.state))
    .map(({id})=>[space.id,id]));
  await new Promise(resolve=>process.send({type:'relay-update-stopping',profiles:profilesToResume},resolve));
  await shutdown();
}
if(process.send)process.on('message',message=>{
  if(message?.type==='relay-activate' && startingUpdate){
    startingUpdate=app.locals.updateDraining=false;
    connectSavedProfiles();
  }
  if(message?.type==='relay-update-stop')stopForUpdate().catch(e=>console.error('Update shutdown:',e.message));
  if(message?.type==='relay-stop')shutdown().catch(e=>console.error('Shutdown:',e.message));
});
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
