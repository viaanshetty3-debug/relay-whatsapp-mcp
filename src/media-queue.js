// Runs a few media downloads at a time and lets the rest wait their turn, oldest first.
// Ten downloads at once split the connection ten ways, so every one of them ran into the client's time limit.
export function downloadLimit(env=process.env){
  const n=Number(env.MEDIA_DOWNLOAD_CONCURRENCY);
  return Number.isInteger(n)&&n>=1&&n<=6?n:3;
}
export class DownloadQueue {
  constructor(limit=downloadLimit()){this.limit=limit;this.active=0;this.waiting=[];}
  async run(task){
    // A finishing download hands its slot straight to the next one, so a new arrival can't jump the line.
    if(this.active>=this.limit)await new Promise(resolve=>this.waiting.push(resolve));else this.active++;
    try{return await task();}
    finally{const next=this.waiting.shift();if(next)next();else this.active--;}
  }
  status(){return {active:this.active,waiting:this.waiting.length,limit:this.limit};}
}
const queues=new WeakMap();
// One queue per WhatsApp connection, shared by file downloads, inline downloads and media analysis.
export function downloadQueue(wa){let queue=queues.get(wa);if(!queue){queue=new DownloadQueue();queues.set(wa,queue);}return queue;}
