// The voice library: every Piper voice in every language, downloaded from the dashboard with one click.
// The voice files (about 12 GB for all of them) are not shipped in the package. The catalog is (deploy/piper-catalog.json): each voice has a
// pinned link, a size and an MD5 from Piper's own repository at a fixed revision, so a download is checked before it is used.
// Owner only, and only on your own computer: a hosted Relay never downloads gigabytes of voices.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync,mkdirSync,rmSync,renameSync,statSync,statfsSync,chmodSync,readFileSync,openSync,writeSync,closeSync } from 'node:fs';
import { resolve,basename } from 'node:path';
import { Speech,piperCatalog } from './speech.js';
import { runtimeRoot } from './paths.js';

const SAMPLES={en:'Hello, this is a sample of my voice.',fr:'Bonjour, voici un exemple de ma voix.',de:'Hallo, das ist eine Hörprobe meiner Stimme.',es:'Hola, esta es una muestra de mi voz.',it:'Ciao, questo è un esempio della mia voce.',pt:'Olá, esta é uma amostra da minha voz.',nl:'Hallo, dit is een voorbeeld van mijn stem.',ru:'Здравствуйте, это пример моего голоса.',uk:'Привіт, це приклад мого голосу.',pl:'Cześć, to jest próbka mojego głosu.',tr:'Merhaba, bu sesimin bir örneğidir.',sv:'Hej, det här är ett prov på min röst.',da:'Hej, dette er en prøve på min stemme.',fi:'Hei, tämä on näyte äänestäni.',cs:'Dobrý den, toto je ukázka mého hlasu.',el:'Γεια σας, αυτό είναι ένα δείγμα της φωνής μου.',hu:'Üdvözlöm, ez egy minta a hangomról.',ro:'Bună ziua, acesta este un exemplu al vocii mele.',ca:'Hola, aquesta és una mostra de la meva veu.',no:'Hei, dette er en prøve på stemmen min.',id:'Halo, ini adalah contoh suara saya.',vi:'Xin chào, đây là một mẫu giọng nói của tôi.',ar:'مرحبا، هذه عينة من صوتي.',hi:'नमस्ते, यह मेरी आवाज़ का एक नमूना है।',zh:'你好，这是我的声音样本。'};
const MIN_FREE=1024*1024*1024;          // keep 1 GB free after a download
const STALL_MS=60000;                   // a download that sends nothing for a minute is given up

const megabytes=n=>Math.round(n/1e6);
// A tiny silent WAV, so Test has something to play in practice mode.
function silentWav(seconds=1,rate=8000){const n=rate*seconds,b=Buffer.alloc(44+n*2);b.write('RIFF',0);b.writeUInt32LE(36+n*2,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);return b;}

export class VoiceLibrary {
  // The options are for tests: a smaller catalog, another folder, a local server standing in for the download host.
  constructor(config,{catalog,dir,mirror,engineReady}={}) {
    this.config=config;this.demo=!!config.demo;this.job=null;this.fake=new Set();
    this.dir=dir||resolve(runtimeRoot,'.voice-models');
    this.catalog=catalog||piperCatalog();
    this.mirror=mirror||`https://huggingface.co/${this.catalog.repository}/resolve/${this.catalog.revision}`;
    this.engineOverride=engineReady;
  }
  speech() {return new Speech({dir:this.config.dir,demo:false});}   // fresh each time, so a just-installed voice is noticed at once
  installedIds() {if(this.demo)return [...this.fake];return this.catalog.voices.filter(v=>v.files.every(f=>existsSync(resolve(this.dir,basename(f.path))))).map(v=>v.id);}
  engineReady() {if(this.demo)return true;if(this.engineOverride!==undefined)return this.engineOverride;return existsSync(this.speech().piper);}
  // Everything the dashboard needs to draw the voice library.
  status() {
    const have=new Set(this.installedIds()),voices=this.catalog.voices.map(v=>({id:v.id,name:v.name,language:v.language,languageName:v.languageName,country:v.country,family:v.family,quality:v.quality,speakers:v.speakers,mb:megabytes(v.files[0].size),installed:have.has(v.id)}));
    const total=this.catalog.voices.reduce((n,v)=>n+v.files[0].size,0),missing=this.catalog.voices.filter(v=>!have.has(v.id)).reduce((n,v)=>n+v.files[0].size,0);
    return {engineReady:this.engineReady(),voices,installedCount:have.size,languageCount:new Set(voices.map(v=>v.languageName)).size,totalMB:megabytes(total),missingMB:megabytes(missing),samples:SAMPLES,job:this.publicJob()};
  }
  publicJob() {
    const j=this.job;if(!j)return null;
    return {kind:j.kind,state:j.state,total:j.total,done:j.done,voices:j.voices,finished:j.finished,current:j.current,error:j.error,message:j.message};
  }
  pick({ids,language,all}) {
    const voices=this.catalog.voices;let chosen=[];
    if(all===true)chosen=voices;
    else if(typeof language==='string'&&language.trim()){const w=language.trim().toLowerCase();chosen=voices.filter(v=>v.language.toLowerCase()===w||v.family.toLowerCase()===w||v.languageName.toLowerCase()===w);if(!chosen.length)throw new Error('No voices for that language');}
    else if(Array.isArray(ids)&&ids.length){if(ids.length>500)throw new Error('Too many voices');chosen=ids.map(id=>{const v=voices.find(x=>x.id===id);if(!v)throw new Error('Unknown voice '+String(id).slice(0,60));return v;});}
    else throw new Error('Choose a voice, a language, or everything');
    return chosen;
  }
  // Starts a background download; returns at once. Poll status().job for progress.
  start(request) {
    if(this.job?.state==='running')throw new Error('A download is already running. Wait for it to finish or cancel it.');
    if(!this.engineReady())throw new Error('Install the voice engine first (the button at the top of the voice library).');
    const have=new Set(this.installedIds()),todo=this.pick(request||{}).filter(v=>!have.has(v.id));
    if(!todo.length)throw new Error('Those voices are already downloaded.');
    const total=todo.reduce((n,v)=>n+v.files.reduce((m,f)=>m+f.size,0),0);
    if(!this.demo){
      mkdirSync(this.dir,{recursive:true,mode:0o700});
      try{const fs=statfsSync(this.dir),free=fs.bavail*fs.bsize;if(free<total+MIN_FREE)throw new Error(`Not enough free disk space: this needs ${(total/1e9).toFixed(1)} GB and leaves too little free (${(free/1e9).toFixed(1)} GB available). Download fewer languages.`);}catch(e){if(/Not enough/.test(e.message))throw e;}
    }
    const abort=new AbortController();
    this.job={kind:'voices',state:'running',total,done:0,voices:todo.length,finished:0,current:'',error:null,abort};
    this.runVoices(this.job,todo).catch(()=>{});
    return this.publicJob();
  }
  async runVoices(job,todo) {
    try{
      for(const voice of todo){
        for(const file of [...voice.files].sort(a=>a.path.endsWith('.json')?1:-1)){   // the small .json last: a voice only counts as installed once both files are there
          job.current=voice.id;
          if(this.demo){await new Promise(r=>setTimeout(r,25));job.done+=file.size;continue;}
          await this.fetchFile(job,file);
        }
        if(this.demo)this.fake.add(voice.id);
        job.finished++;
      }
      job.state='done';job.current='';
    }catch(e){
      if(job.abort.signal.aborted){job.state='cancelled';job.error=null;}
      else{job.state='error';job.error=String(e.message||e).slice(0,300);}
    }
  }
  async fetchFile(job,file) {
    const target=resolve(this.dir,basename(file.path)),partial=target+'.partial';
    if(existsSync(target)&&statSync(target).size===file.size&&createHash('md5').update(readFileSync(target)).digest('hex')===file.md5){job.done+=file.size;return;}
    const url=`${this.mirror}/${file.path}`;
    for(let attempt=1;;attempt++){
      const before=job.done;
      try{await this.download(job,url,file,partial);break;}
      catch(e){rmSync(partial,{force:true});job.done=before;if(job.abort.signal.aborted||attempt>=2||/checksum/.test(e.message))throw e;}
    }
    renameSync(partial,target);try{chmodSync(target,0o600);}catch{}
  }
  async download(job,url,file,partial) {
    const stall=new AbortController(),signal=AbortSignal.any([job.abort.signal,stall.signal]);let timer;
    const kick=()=>{clearTimeout(timer);timer=setTimeout(()=>stall.abort(),STALL_MS);};kick();
    const hash=createHash('md5');let fd,size=0;
    try{
      const response=await fetch(url,{signal,redirect:'follow'});
      if(!response.ok||!response.body)throw new Error(`Download failed (HTTP ${response.status}). Check your internet connection and try again.`);
      fd=openSync(partial,'w',0o600);
      for await(const chunk of response.body){kick();hash.update(chunk);writeSync(fd,chunk);size+=chunk.length;job.done+=chunk.length;}
    }catch(e){
      if(job.abort.signal.aborted)throw e;
      throw new Error(stall.signal.aborted?'The download stalled. Check your internet connection and try again.':(/checksum|HTTP/.test(e.message)?e.message:'Download interrupted: '+(e.cause?.code||e.message)));
    }finally{clearTimeout(timer);if(fd!==undefined)closeSync(fd);}
    if(size!==file.size||hash.digest('hex')!==file.md5)throw new Error('A downloaded voice file failed its checksum, so it was discarded. Try again.');
  }
  cancel() {
    if(this.job?.state!=='running')throw new Error('Nothing is downloading');
    this.job.abort?.abort();this.job.child?.kill('SIGTERM');return {ok:true};
  }
  remove(id) {
    if(this.job?.state==='running')throw new Error('Wait for the running download to finish first');
    const v=this.catalog.voices.find(x=>x.id===id);if(!v)throw new Error('Unknown voice');
    if(this.demo){this.fake.delete(id);return {ok:true};}
    for(const f of v.files)rmSync(resolve(this.dir,basename(f.path)),{force:true});
    return {ok:true};
  }
  // Installs Piper itself (a small Python add-on, about 90 MB with the default voice) by running the same script as "Enable Voice.command".
  installEngine() {
    if(this.job?.state==='running')throw new Error('A download is already running');
    if(this.engineReady())throw new Error('The voice engine is already installed');
    const job={kind:'engine',state:'running',total:0,done:0,voices:0,finished:0,current:'Installing the voice engine',error:null,message:'',abort:new AbortController()};this.job=job;
    const python=process.platform==='win32'?'python':'python3';
    let child;try{child=spawn(python,['-I',resolve(runtimeRoot,'scripts/setup-voice.py')],{stdio:['ignore','pipe','pipe'],cwd:runtimeRoot});}catch(e){job.state='error';job.error='Python is needed: '+e.message;return this.publicJob();}
    job.child=child;let last='';
    const take=d=>{const line=String(d).trim().split('\n').pop();if(line){last=line.slice(0,200);job.message=last;}};
    child.stdout.on('data',take);child.stderr.on('data',take);
    child.once('error',e=>{job.state='error';job.error=/ENOENT/.test(String(e.code))?'Python 3.10 or newer is needed. Install it from python.org, then try again.':String(e.message);});
    child.once('close',code=>{if(job.state==='error')return;if(job.abort.signal.aborted||job.child?.killed)job.state='cancelled';else if(code===0){job.state='done';job.current='';}else{job.state='error';job.error=last||'The voice engine could not be installed';}});
    return this.publicJob();
  }
  // A short sample (WAV, so any browser can play it and ffmpeg is not needed).
  async test({voice,speaker,text,speed}) {
    const v=this.catalog.voices.find(x=>x.id===voice);if(!v)throw new Error('Choose a voice to test');
    const body=String(text||SAMPLES[v.family]||SAMPLES.en).trim();
    if(!body||body.length>300)throw new Error('The test text must be 1 to 300 characters');
    if(!this.installedIds().includes(v.id))throw new Error('Download this voice first');
    if(this.demo)return {mimetype:'audio/wav',buffer:silentWav(),cleanup(){}};
    let id=v.id;
    if(speaker!==undefined&&speaker!==null&&speaker!==''){const n=Number(speaker);if(!Number.isInteger(n)||n<0||n>=Math.max(1,v.speakers))throw new Error(`This voice has speakers 0 to ${Math.max(1,v.speakers)-1}`);if(v.speakers>1)id+='@'+n;}
    return this.speech().synthesize({text:body,voice:id,speed:['slow','normal','fast'].includes(speed)?speed:'normal',format:'wav'});
  }
}
