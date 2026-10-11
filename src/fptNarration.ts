import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {RenderInternals} from '@remotion/renderer';
const execute=promisify(execFile);
export const mediaBinary=(type:'ffprobe'|'ffmpeg')=>RenderInternals.getExecutablePath({type,indent:false,logLevel:'error',binariesDirectory:null});
export async function measureAudio(file:string):Promise<number> {
 const {stdout}=await execute(mediaBinary('ffprobe'),['-v','error','-show_entries','format=duration','-of','json',file],{windowsHide:true,timeout:15000});
 const duration=Number(JSON.parse(stdout).format?.duration);
 if(!Number.isFinite(duration)||duration<=0) throw new Error('Audio has no measurable duration');
 return duration;
}
export interface FptOptions {apiKey:string;voice:string;speed:number;fetcher?:typeof fetch;wait?:(ms:number)=>Promise<void>;measure?:(p:string)=>Promise<number>}
/** Explicit FPT path: bounded polling, sanitized failures, no provider fallback. */
export async function synthesizeFpt(text:string,outPath:string,options:FptOptions):Promise<number> {
 if(!options.apiKey) throw new Error('FPT TTS credential is missing');
 if(text.trim().length<3||text.length>5000) throw new Error('FPT text must contain 3–5000 characters');
 const fetcher=options.fetcher??fetch;
 const wait=options.wait??((ms)=>new Promise(resolve=>setTimeout(resolve,ms)));
 let response:Response|undefined;
 for(let attempt=0;attempt<4;attempt++) {
  response=await fetcher('https://api.fpt.ai/hmi/tts/v5',{method:'POST',headers:{api_key:options.apiKey,voice:options.voice,speed:String(options.speed),format:'mp3'},body:text,signal:AbortSignal.timeout(20000)});
  if(response.status!==429 || attempt===3)break;
  const retryAfter=Number(response.headers.get('retry-after'));
  await wait(Math.min(60000,Math.max(15000,Number.isFinite(retryAfter)?retryAfter*1000:15000)*(attempt+1)));
 }
 if(!response)throw new Error('FPT TTS request failed');
 if(!response.ok) throw new Error(`FPT TTS HTTP ${response.status}`);
 const body=await response.json() as {error?:number;async?:string};
 if(body.error!==0||!body.async) throw new Error(`FPT TTS rejected request (code ${body.error??'unknown'})`);
 const audioUrl=new URL(body.async);
 if(audioUrl.protocol!=='https:'||audioUrl.username||audioUrl.password) throw new Error('Unsafe FPT audio URL');
 const deadline=Date.now()+120000;
 for(let attempt=0;attempt<40 && Date.now()<deadline;attempt++) {
  await wait(3000);
  const audio=await fetcher(audioUrl,{signal:AbortSignal.timeout(15000)}).catch(()=>null);
  if(!audio?.ok) continue;
  const bytes=Buffer.from(await audio.arrayBuffer());
  if(!bytes.length||bytes.length>20*1024*1024) throw new Error('Invalid FPT audio size');
  await fs.mkdir(path.dirname(outPath),{recursive:true});await fs.writeFile(outPath,bytes);
  return (options.measure??measureAudio)(outPath);
 }
 throw new Error('FPT audio was not ready within bounded polling');
}
/** Distribute requested demo length in frames proportional to measured narration. */
export function allocateAudioFrames(durations:number[],fps:number,targetSec:number):number[] {
 if(!durations.length||durations.some(d=>!Number.isFinite(d)||d<=0)||![30,60].includes(fps)||!Number.isFinite(targetSec)||targetSec<=0) throw new Error('Invalid timing input');
 const total=durations.reduce((a,b)=>a+b,0),budget=Math.round(fps*targetSec);
 const exact=durations.map(d=>d/total*budget),frames=exact.map(Math.floor);
 let remain=budget-frames.reduce((a,b)=>a+b,0);
 const order=exact.map((x,i)=>({i,fraction:x-frames[i]})).sort((a,b)=>b.fraction-a.fraction||a.i-b.i);
 for(let i=0;i<remain;i++) frames[order[i].i]++;
 if(frames.some(f=>f<fps)) throw new Error('Narration too short for a scene');
 return frames;
}
/** Sample-accurate WAV timing; speech speed comes from measured audio, not text. */
export async function fitNarration(source:string,outPath:string,targetDuration:number):Promise<number> {
 const measured=await measureAudio(source),tempo=measured/targetDuration;
 if(tempo<.8||tempo>1.3) throw new Error('Narration needs editorial adjustment; refusing excessive tempo change');
 const samples=Math.round(targetDuration*48000);
 await execute(mediaBinary('ffmpeg'),['-y','-v','error','-i',source,'-af',`atempo=${tempo},aresample=48000,apad,atrim=end_sample=${samples},asetpts=PTS-STARTPTS`,'-ar','48000','-ac','1','-c:a','pcm_s16le',outPath],{windowsHide:true,timeout:30000});
 const duration=await measureAudio(outPath);
 if(Math.abs(duration-targetDuration)>1/48000+.00001) throw new Error('Audio normalization timing mismatch');
 return duration;
}
