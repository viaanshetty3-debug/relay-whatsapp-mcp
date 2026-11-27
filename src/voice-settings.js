// Voice settings, kept with the account's data. Everything that acts on its own is off until you turn it on.
export const VOICE_DEFAULTS={
  autoTranscribe:false,        // write the text under every incoming voice note (local transcription)
  autoDecline:false,           // decline incoming calls and text the caller
  autoDeclineMessage:"I can't take calls right now. Please send a message or a voice note and I'll get back to you.",
  voice:'',                    // default spoken voice (a Piper voice such as fr_FR-siwis-medium, chosen in the dashboard); empty = the default one
  maxVoiceNotesPerHour:10,     // AI voice notes per chat per hour (a runaway AI can't flood someone)
};
const KEY='settings:voice';
export function voiceSettings(store){return {...VOICE_DEFAULTS,...(store?.kv(KEY)||{})};}
export function saveVoiceSettings(store,patch){
  const next={...voiceSettings(store)};
  for(const [k,v] of Object.entries(patch||{})){
    if(v===undefined)continue;
    if(!(k in VOICE_DEFAULTS))throw new Error('Unknown voice setting: '+k);
    if(k==='voice'){if(typeof v!=='string'||(v!==''&&!/^[\p{L}\p{N}_ .()'@-]{1,60}$/u.test(v)))throw new Error('voice must be a voice name such as fr_FR-siwis-medium, or empty for the default');next[k]=v;continue;}
    if(typeof VOICE_DEFAULTS[k]==='boolean'){if(typeof v!=='boolean')throw new Error(k+' must be true or false');}
    else if(typeof VOICE_DEFAULTS[k]==='number'){if(!Number.isInteger(v)||v<1||v>100)throw new Error(k+' must be a whole number from 1 to 100');}
    else if(typeof v!=='string'||!v.trim()||v.length>500)throw new Error(k+' must be text up to 500 characters');
    next[k]=typeof v==='string'?v.trim():v;
  }
  store.kv(KEY,next);return next;
}
// Counts voice notes sent to one chat in the last hour; returns how many more are allowed.
export function voiceBudget(store,chat,limit,count=0,now=Date.now()){
  const key='voice-rate:'+chat,recent=(store.kv(key)||[]).filter(t=>now-t<3600000);
  if(count>0){store.kv(key,[...recent,...Array(count).fill(now)]);return limit-recent.length-count;}
  return limit-recent.length;
}
