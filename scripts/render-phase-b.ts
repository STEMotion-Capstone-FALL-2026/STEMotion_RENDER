import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {bundle} from '@remotion/bundler';
import {enableTailwind} from '@remotion/tailwind';
import {selectComposition,renderStill,renderMedia} from '@remotion/renderer';
import {phaseBPlans,phaseBScript} from '../../STEMotion_FE/src/remotion/director/phaseB.ts';
import {config} from '../src/config.ts';
import {synthesizeFpt,measureAudio,allocateAudioFrames,fitNarration,mediaBinary} from '../src/fptNarration.ts';
const root=path.resolve(import.meta.dirname,'../../STEMotion_FE');
const edge=process.argv.includes('--edge');
// Optional, measured calibration of the local encoder; never infer speech duration from it.
const audioOffset=Number(process.argv.find(arg=>arg.startsWith('--audio-offset-sec='))?.split('=')[1]??0);
assert.ok(Number.isFinite(audioOffset)&&Math.abs(audioOffset)<=.1,'Audio timestamp offset must be within 100ms');
const output=path.join(root,'.local-artifacts',edge?'phase-b':'phase-b-fpt');await fs.mkdir(output,{recursive:true});
const readJson=async(p:string)=>JSON.parse(await fs.readFile(p,'utf8'));
const registry=await readJson(path.join(root,'src/remotion/director/registry.json'));
assert.deepEqual(registry,await readJson(path.join(root,'../STEMotion_BE/src/main/resources/director-registry.json')));
const plans=structuredClone(phaseBPlans);
const assets=['force_vector','orbit_path','pendulum','lens','wave','atom','molecule','flask','element_tile'];
let script=phaseBScript(plans);
const tts={...config.tts,speed:-1};
const voice=edge?'vi-VN-HoaiMyNeural':tts.voice;
const provider=edge?'edge-tts-7.2.8':'FPT.AI';
const timing:any[]=[];
let last=-1;
if(process.argv.includes('--video')) {
 // Explicit provider: no fallback, no duration estimates, no secret in cache/evidence.
 const raw:number[]=[];
 for(let i=0;i<plans.length;i++) {
  const fingerprint=createHash('sha256').update(JSON.stringify({text:plans[i].narration,voice,rate:edge?'-10%':tts.speed,provider})).digest('hex').slice(0,20);
  const source=path.join(output,`narration-${fingerprint}.mp3`);
  let duration:number;
  try{duration=await measureAudio(source);}catch{if(edge){await promisify(execFile)(process.env.DEMO_PYTHON??'python',['-m','edge_tts','--voice',voice,'--rate=-10%','--text',plans[i].narration,'--write-media',source],{env:{...process.env,PYTHONPATH:path.resolve(root,'../STEMotion_RENDER/.local-tools/edge-tts')},timeout:120000,windowsHide:true});duration=await measureAudio(source);}else{duration=await synthesizeFpt(plans[i].narration,source,tts);await new Promise(resolve=>setTimeout(resolve,15000));}}
  raw.push(duration);timing.push({scene:i+1,source,raw_seconds:duration,narration:plans[i].narration,layout:`${plans[i].template_id}/${plans[i].layout_variant}`});
  console.log(`${provider} scene ${i+1}: ${duration.toFixed(3)} actual seconds`);
 }
 const frames=allocateAudioFrames(raw,30,60);
 for(let i=0;i<plans.length;i++) {
  const audio=path.join(output,`scene-${i+1}.wav`);
  const measured=await fitNarration(timing[i].source,audio,frames[i]/30);
  plans[i].duration_sec=measured;
  Object.assign(timing[i],{seconds:measured,frames:frames[i],tempo:raw[i]/measured});
 }
 script=phaseBScript(plans);
 for(let i=0;i<script.scenes.length;i++) (script.scenes[i] as any).narrationAudioUrl=`data:audio/wav;base64,${(await fs.readFile(path.join(output,`scene-${i+1}.wav`))).toString('base64')}`;
 assert.equal(script.scenes.reduce((n,s)=>n+s.durationInFrames,0),1800);
 await fs.writeFile(path.join(output,'timing.json'),JSON.stringify({provider,voice,rate:edge?'-10%':tts.speed,fps:30,raw_total_seconds:raw.reduce((a,b)=>a+b,0),method:'ffprobe measured; proportional frame allocation; bounded atempo; sample-accurate WAV remeasured',scenes:timing},null,2));
}
const serveUrl=await bundle({entryPoint:path.join(root,'src/remotion/index.ts'),publicDir:path.join(root,'public'),webpackOverride:(config)=>{const c=enableTailwind(config);return {...c,resolve:{...c.resolve,alias:{...c.resolve?.alias,'@':path.join(root,'src')}}};}});
const hash=async(p:string)=>createHash('sha256').update(await fs.readFile(p)).digest('hex');
const evidence:any[]=[];
for(const asset_id of assets){
 const plan={template_id:'talking_diagram',duration_sec:10,narration:'',assets:[{asset_id,slot:'main',props:{}}]};
 const inputProps={plan};const composition=await selectComposition({serveUrl,id:'PhaseBAssetTest',inputProps});
 const a=path.join(output,`${asset_id}.png`),b=path.join(output,`${asset_id}.repeat.png`);
 await renderStill({serveUrl,composition,inputProps,frame:150,output:a});await renderStill({serveUrl,composition,inputProps,frame:150,output:b});
 const digest=await hash(a);assert.equal(digest,await hash(b));evidence.push({asset_id,sha256:digest,status:'PASS'});console.log(`${asset_id}: real Chromium render + deterministic repeat PASS`);
}
for(let i=0;i<plans.length;i++){
 const inputProps={plan:plans[i]};const composition=await selectComposition({serveUrl,id:'PhaseBAssetTest',inputProps});
 await renderStill({serveUrl,composition,inputProps,frame:150,output:path.join(output,`layout-${i+1}.png`)});
}
await fs.writeFile(path.join(output,'render-tests.json'),JSON.stringify(evidence,null,2));
if(process.argv.includes('--video')||process.argv.includes('--preview')){
 const inputProps={script};const composition=await selectComposition({serveUrl,id:'PhaseBVideo',inputProps});
 await renderMedia({serveUrl,composition,inputProps,codec:'h264',outputLocation:path.join(output,process.argv.includes('--video')?'PhaseBDemo.mp4':'PhaseBVisualPreview.mp4'),concurrency:2,crf:18,onProgress:({progress})=>{const pct=Math.floor(progress*100);if(pct%10===0&&pct!==last){last=pct;console.log(`Video ${pct}%`);}}});
 const videoFile=path.join(output,process.argv.includes('--video')?'PhaseBDemo.mp4':'PhaseBVisualPreview.mp4');
 // Bound container duration without encoding AAC twice (which adds another audio delay).
 const intermediate=videoFile+'.render.mp4';await fs.rename(videoFile,intermediate);
 const mapping=audioOffset===0?[]:['-itsoffset',String(audioOffset),'-i',intermediate,'-map','0:v:0','-map','1:a:0'];
 await promisify(execFile)(mediaBinary('ffmpeg'),['-y','-v','error','-i',intermediate,...mapping,'-t','60','-c:v','copy','-c:a','copy','-avoid_negative_ts','disabled','-use_editlist','1','-movflags','+faststart',videoFile],{windowsHide:true,timeout:30000});
 await fs.unlink(intermediate);
 const {stdout}=await promisify(execFile)(mediaBinary('ffprobe'),['-v','error','-show_entries','format=duration:stream=codec_type,width,height,nb_frames','-of','json',videoFile],{windowsHide:true,timeout:15000});
 const media=JSON.parse(stdout);
 assert.ok(Math.abs(Number(media.format.duration)-60)<.05,'Video duration must be 60 seconds');
 assert.ok(media.streams.some((s:any)=>s.codec_type==='audio'),'Audio stream missing');
 assert.ok(media.streams.some((s:any)=>s.codec_type==='video'&&s.width===1920&&s.height===1080&&Number(s.nb_frames)===1800),'1080p / 1800 frames required');
 await fs.writeFile(path.join(output,'media-verification.json'),JSON.stringify(media,null,2));
 await fs.writeFile(path.join(output,'export-settings.json'),JSON.stringify({audioTimestampOffsetSec:audioOffset,audioReencoded:false},null,2));
 console.log(process.argv.includes('--video')?`PhaseBDemo: ${provider} narration + licensed music rendered`:'VISUAL PREVIEW ONLY: music, no narration; editorial timing');
}
console.log(`Artifacts: ${output}`);
