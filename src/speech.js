// Text to speech for voice notes. Everything runs on this computer: no cloud voice service, no account.
// Voices, best first: Piper (a natural neural voice, installed by "Enable Voice.command"), then the system voice
// (macOS `say`, Windows speech), then espeak-ng. ffmpeg turns the audio into the OGG/Opus file WhatsApp plays as a voice note.
import { spawn } from 'node:child_process';
import { existsSync,mkdirSync,writeFileSync,rmSync,statSync,readFileSync,readdirSync } from 'node:fs';
import { resolve,dirname,basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export const MAX_SPEECH_CHARS=2000;      // one voice note
export const MAX_SPEECH_TOTAL=6000;      // one send_voice_note call (split into several notes)
export const SPEEDS=['slow','normal','fast'];
// Every Piper voice (all languages) with a pinned download link and checksum. The voice files are not shipped (about 12 GB); see voice-library.js.
export function piperCatalog() {try{return JSON.parse(readFileSync(resolve(root,'deploy/piper-catalog.json'),'utf8'));}catch{return {voices:[]};}}
const VOICE=/^[\p{L}\p{N}_ .()'@-]{1,60}$/u;        // a voice name such as "Samantha" or "en-us"; never a path or an option
const SAY_WPM={slow:140,normal:0,fast:230},ESPEAK_WPM={slow:120,normal:0,fast:230},PIPER_LENGTH={slow:1.25,normal:1,fast:0.8},WINDOWS_RATE={slow:-3,normal:0,fast:3};

function run(command,args,{timeout=180000,input}={}) {
  return new Promise((accept,reject)=>{
    let child;
    try{child=spawn(command,args,{stdio:[input===undefined?'ignore':'pipe','pipe','pipe']});}catch(e){return reject(e);}
    let out='',err='',late=false;const timer=setTimeout(()=>{late=true;child.kill('SIGTERM');},timeout);
    child.stdout.on('data',d=>{out=(out+d).slice(-200000);});child.stderr.on('data',d=>{err=(err+d).slice(-4000);});
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('close',code=>{clearTimeout(timer);if(late)return reject(new Error(`${basename(command)} took longer than ${Math.round(timeout/1000)} seconds. Is the computer very busy?`));code===0?accept(out):reject(new Error(err.trim().split('\n').pop()||`${command} stopped (code ${code})`));});
    if(input!==undefined){child.stdin.on('error',()=>{});child.stdin.end(input);}
  });
}

// Long text becomes several voice notes, cut at the end of a sentence (or a space) so no word is split.
export function splitForSpeech(text,max=1500) {
  const parts=[];let rest=String(text||'').trim();
  while(rest.length>max){
    const window=rest.slice(0,max);
    let cut=Math.max(window.lastIndexOf('. '),window.lastIndexOf('! '),window.lastIndexOf('? '),window.lastIndexOf('\n'));
    if(cut<max*0.4)cut=window.lastIndexOf(' ');
    if(cut<1)cut=max-1;
    parts.push(rest.slice(0,cut+1).trim());rest=rest.slice(cut+1).trim();
  }
  if(rest)parts.push(rest);
  return parts;
}

// The 64-bar picture WhatsApp draws for a voice note. Baileys can make it too, but only when it keeps a copy of the file;
// since we already know the length it doesn't, so we make it here. A missing waveform only means a flat bar, so any failure is quiet.
export async function waveformOf(file,samples=64) {
  try{
    const { default: decode }=await import('audio-decode');
    const data=(await decode(new Uint8Array(readFileSync(file)))).getChannelData(0),block=Math.floor(data.length/samples);
    if(block<1)return undefined;
    const bars=[];for(let i=0;i<samples;i++){let sum=0;for(let j=0;j<block;j++)sum+=Math.abs(data[i*block+j]);bars.push(sum/block);}
    const peak=Math.max(...bars);if(!(peak>0))return undefined;
    return new Uint8Array(bars.map(n=>Math.min(100,Math.round(100*n/peak)))); // round, not floor: 100*peak/peak can come out as 99.999… and lose the tallest bar
  }catch{return undefined;}
}

export class Speech {
  constructor(config={}) {
    this.dir=config.dir?resolve(config.dir,'speech'):null;
    this.demo=!!config.demo;
    this.ffmpeg=process.env.FFMPEG_PATH||(existsSync(resolve(homedir(),'.local/bin/ffmpeg'))?resolve(homedir(),'.local/bin/ffmpeg'):'ffmpeg');
    this.ffprobe=this.ffmpeg.replace(/ffmpeg(\.exe)?$/,'ffprobe$1');
    this.platform=config.platform||process.platform;
    const windows=this.platform==='win32';
    this.piper=resolve(root,'.voice-venv',windows?'Scripts/piper.exe':'bin/piper');
    this.voiceDir=resolve(root,'.voice-models');
    this.forced=process.env.RELAY_TTS_ENGINE||'';
  }
  // Leftovers from a crash (they can contain the text of a voice note) are removed after an hour.
  prune() {try{for(const f of readdirSync(this.dir)){const path=resolve(this.dir,f);if(Date.now()-statSync(path).mtimeMs>3600000)rmSync(path,{force:true});}}catch{}}
  get piperModel() {return process.env.RELAY_PIPER_MODEL||this.firstPiperModel();}
  installedVoices() {try{return readdirSync(this.voiceDir).filter(n=>n.endsWith('.onnx')&&existsSync(resolve(this.voiceDir,n+'.json'))).map(n=>basename(n,'.onnx'));}catch{return [];}}
  // "fr_FR-siwis-medium" or "en_GB-vctk-medium@12" (a numbered speaker of a multi-speaker model). No voice means the default one.
  piperVoice(voice) {
    if(!voice)return {model:this.piperModel};
    const [id,number]=String(voice).split('@'),entry=piperCatalog().voices.find(v=>v.id===id);
    if(!entry)throw new Error(`Unknown Piper voice "${id}". Use list_voices (pass language to browse them all).`);
    const model=resolve(this.voiceDir,id+'.onnx');
    if(!existsSync(model)||!existsSync(model+'.json'))throw new Error(`The voice ${id} is not downloaded yet (${Math.round(entry.files[0].size/1e6)} MB). Open Relay's dashboard > Voice settings > Voices and click Download.`);
    let speaker;
    if(number!==undefined){speaker=Number(number);if(!Number.isInteger(speaker)||speaker<0||speaker>=Math.max(1,entry.speakers))throw new Error(`${id} has speakers 0 to ${Math.max(1,entry.speakers)-1}`);}
    return {model,speaker};
  }
  firstPiperModel() {try{const f=readdirSync(this.voiceDir).filter(n=>n.endsWith('.onnx')).sort()[0];return f?resolve(this.voiceDir,f):'';}catch{return '';}}
  // Which engines can speak, best first. Cheap: nothing is run except a quick version check for espeak.
  async engines() {
    if(this._engines&&Date.now()-this._enginesAt<10000)return this._engines;
    const found=[];
    if(this.piperModel&&existsSync(this.piperModel)&&existsSync(this.piper))found.push('piper');
    else if(this.piperModel&&existsSync(this.piperModel)&&await this.has('piper',['--help']))found.push('piper-path');
    if(this.platform==='darwin'&&existsSync('/usr/bin/say'))found.push('say'); // not run to test it: `say -v ?` alone takes seconds
    if(this.platform==='win32')found.push('windows');
    if(await this.has('espeak-ng',['--version']))found.push('espeak-ng');
    else if(await this.has('espeak',['--version']))found.push('espeak');
    this._enginesAt=Date.now();return this._engines=found;
  }
  async engine() {const all=await this.engines();return this.forced&&all.includes(this.forced)?this.forced:all[0]||null;}
  async has(command,probe){try{await run(command,probe,{timeout:8000});return true;}catch(e){return !/ENOENT|not found/i.test(String(e?.code||e?.message));}}
  async capabilities() {
    if(this.demo)return {ready:true,engine:'practice',voice:'Practice mode (no real audio)',natural:false,speeds:SPEEDS,maxCharacters:MAX_SPEECH_CHARS,maxCharactersPerCall:MAX_SPEECH_TOTAL};
    const engine=await this.engine(),ffmpeg=await this.has(this.ffmpeg,['-version']),natural=(await this.engines()).some(e=>e.startsWith('piper'));
    const setup=!engine?(this.platform==='darwin'?'macOS has the `say` voice built in; check that it is not removed.':this.platform==='win32'?'Windows speech should be built in.':'Install espeak-ng (Termux: pkg install espeak; Linux: apt install espeak-ng).'):!ffmpeg?'Install ffmpeg (Enable Media Analysis.command installs it).':!natural?'For a more natural voice, double-click Enable Voice.command (one-time download of about 63 MB).':undefined;
    return {ready:!!engine&&ffmpeg,engine,voice:engine?.startsWith('piper')?'Piper '+basename(this.piperModel,'.onnx'):engine,natural,ffmpeg,speeds:SPEEDS,maxCharacters:MAX_SPEECH_CHARS,maxCharactersPerCall:MAX_SPEECH_TOTAL,setup};
  }
  // Voices the current engine offers. `say -v ?` is slow (seconds), so this only runs when asked.
  async voices(language) {
    const engine=await this.engine();
    if(this.demo)return {engine:'practice',voices:[{name:'Practice voice',language:'en'}]};
    if(!engine)return {engine:null,voices:[]};
    if(engine.startsWith('piper')){
      const have=new Set(this.installedVoices()),wanted=String(language||'').toLowerCase(),all=piperCatalog().voices;
      const rows=all.filter(v=>!wanted||v.language.toLowerCase()===wanted||v.family.toLowerCase()===wanted||v.languageName.toLowerCase()===wanted).map(v=>({name:v.id,language:v.language,languageName:v.languageName,country:v.country,quality:v.quality,speakers:v.speakers,installed:have.has(v.id),downloadMB:Math.round(v.files[0].size/1e6)}));
      const note='Pass a name as `voice` to send_voice_note; for a model with several speakers add @number (en_GB-vctk-medium@12). A voice that is not installed can only be downloaded by the owner, in the dashboard under Voice settings > Voices.';
      return {engine,installedCount:have.size,catalogCount:all.length,languages:new Set(all.map(v=>v.languageName)).size,voices:language?rows:rows.filter(v=>v.installed),note:language?note:note+' Showing installed voices; pass language (for example fr, Spanish, en_GB) to browse the full catalog.'};
    }
    if(engine==='say'){const out=await run('say',['-v','?'],{timeout:60000});return {engine,voices:out.split('\n').map(l=>l.match(/^(.+?)\s{2,}(\S+)\s+#/)).filter(Boolean).map(m=>({name:m[1].trim(),language:m[2]}))};}
    if(engine==='espeak-ng'||engine==='espeak'){const out=await run(engine,['--voices'],{timeout:20000});return {engine,voices:out.split('\n').slice(1).map(l=>l.trim().split(/\s+/)).filter(p=>p.length>=4).map(p=>({name:p[3],language:p[1]}))};}
    return {engine,voices:[],note:'Use the voice name from Windows speech settings.'};
  }
  // Returns {path, seconds, waveform, mimetype, cleanup()} for an OGG/Opus voice note.
  async synthesize({text,voice,speed='normal',format}) {
    const clean=String(text||'').replace(/\u0000/g,'').trim();
    if(!clean)throw new Error('There is no text to speak');
    if(clean.length>MAX_SPEECH_CHARS)throw new Error(`Voice notes are limited to ${MAX_SPEECH_CHARS} characters; split the text into several voice notes`);
    if(voice!==undefined&&!VOICE.test(voice))throw new Error('Invalid voice name. Use a plain voice name such as Samantha or en-us');
    if(!SPEEDS.includes(speed))throw new Error('Speed must be slow, normal or fast');
    if(!this.dir)throw new Error('Speech storage is not configured');
    mkdirSync(this.dir,{recursive:true,mode:0o700});this.prune();
    if(this.demo){const path=resolve(this.dir,randomUUID()+'.ogg');writeFileSync(path,'OggS practice voice note',{mode:0o600});return {path,seconds:Math.max(1,Math.round(clean.length/15)),mimetype:'audio/ogg; codecs=opus',engine:'practice',cleanup:()=>{try{rmSync(path,{force:true});}catch{}}};}
    const engine=await this.engine();
    const piper=engine?.startsWith('piper')?this.piperVoice(voice):null;
    if(!engine)throw new Error('No text-to-speech voice is installed. '+((await this.capabilities()).setup||''));
    if(format!=='wav'&&!await this.has(this.ffmpeg,['-version']))throw new Error('ffmpeg is needed to make voice notes. Run Enable Media Analysis.command (or install ffmpeg).');
    const base=resolve(this.dir,randomUUID()),textFile=base+'.txt',raw=base+(engine==='say'?'.aiff':'.wav'),out=base+'.ogg';
    const cleanup=()=>{for(const f of [textFile,raw,out])try{rmSync(f,{force:true});}catch{}};
    try{
      writeFileSync(textFile,clean,{mode:0o600});
      if(engine==='say')await run('say',[...(voice?['-v',voice]:[]),...(SAY_WPM[speed]?['-r',String(SAY_WPM[speed])]:[]),'-o',raw,'-f',textFile]);
      else if(engine.startsWith('piper'))await run(engine==='piper'?this.piper:'piper',['--model',piper.model,'--output_file',raw,...(piper.speaker!==undefined?['--speaker',String(piper.speaker)]:[]),...(PIPER_LENGTH[speed]!==1?['--length-scale',String(PIPER_LENGTH[speed])]:[])],{input:clean});
      else if(engine==='espeak-ng'||engine==='espeak')await run(engine,[...(voice?['-v',voice]:[]),...(ESPEAK_WPM[speed]?['-s',String(ESPEAK_WPM[speed])]:[]),'-w',raw,'-f',textFile]);
      else await run('powershell',['-NoProfile','-Command','Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;'+(voice?`$s.SelectVoice('${voice.replace(/'/g,"''")}');`:'')+`$s.Rate=${WINDOWS_RATE[speed]};$s.SetOutputToWaveFile('${raw.replace(/'/g,"''")}');$s.Speak([IO.File]::ReadAllText('${textFile.replace(/'/g,"''")}'));$s.Dispose()`]);
      if(!existsSync(raw)||statSync(raw).size<100)throw new Error('The voice engine produced no audio');
      if(format==='wav'&&engine.startsWith('piper'))return {path:raw,mimetype:'audio/wav',engine,cleanup};
      await run(this.ffmpeg,['-v','error','-nostdin','-y','-i',raw,'-vn','-ac','1','-ar','48000','-c:a','libopus','-b:a','32k','-application','voip',out]);
      if(!existsSync(out))throw new Error('Could not make the voice note file');
      let seconds;try{seconds=Math.max(1,Math.round(parseFloat(await run(this.ffprobe,['-v','error','-show_entries','format=duration','-of','csv=p=0',out],{timeout:15000}))));}catch{}
      return {path:out,seconds:Number.isFinite(seconds)?seconds:undefined,waveform:await waveformOf(out),mimetype:'audio/ogg; codecs=opus',engine,cleanup};
    }catch(e){cleanup();throw e;}
  }
  // Turn an audio file the user already has (mp3, m4a, wav, ogg...) into a playable WhatsApp voice note.
  // input is a Buffer or a path to a private file Relay owns (an upload); never a path the AI chose.
  async voiceNote(input){
    if(!this.dir)throw new Error('Speech storage is not configured');
    mkdirSync(this.dir,{recursive:true,mode:0o700});this.prune();
    if(this.demo){const path=resolve(this.dir,randomUUID()+'.ogg');writeFileSync(path,'OggS practice voice note',{mode:0o600});return {path,seconds:1,mimetype:'audio/ogg; codecs=opus',cleanup:()=>rmSync(path,{force:true})};}
    if(!await this.has(this.ffmpeg,['-version']))throw new Error('ffmpeg is needed to send audio as a voice note. Run Enable Media Analysis.command (or install ffmpeg), or send it as a plain audio file.');
    const base=resolve(this.dir,randomUUID()),source=Buffer.isBuffer(input)?base+'.in':input,out=base+'.ogg';
    const cleanup=()=>{for(const f of [Buffer.isBuffer(input)?source:null,out])if(f)try{rmSync(f,{force:true});}catch{}};
    try{
      if(Buffer.isBuffer(input))writeFileSync(source,input,{mode:0o600});
      await run(this.ffmpeg,['-v','error','-nostdin','-y','-i',source,'-vn','-ac','1','-ar','48000','-c:a','libopus','-b:a','32k','-application','voip',out]);
      if(!existsSync(out)||statSync(out).size<100)throw new Error('That file has no audio ffmpeg could read');
      let seconds;try{seconds=Math.max(1,Math.round(parseFloat(await run(this.ffprobe,['-v','error','-show_entries','format=duration','-of','csv=p=0',out],{timeout:15000}))));}catch{}
      return {path:out,seconds:Number.isFinite(seconds)?seconds:undefined,waveform:await waveformOf(out),mimetype:'audio/ogg; codecs=opus',cleanup};
    }catch(e){cleanup();throw e;}
  }
}
