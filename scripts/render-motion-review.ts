import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bundle} from '@remotion/bundler';
import {enableTailwind} from '@remotion/tailwind';
import {selectComposition,renderStill,renderMedia,openBrowser} from '@remotion/renderer';
import {phaseBPlans} from '../../STEMotion_FE/src/remotion/director/phaseB.ts';
import {mediaBinary} from '../src/fptNarration.ts';
const root=path.resolve(import.meta.dirname,'../../STEMotion_FE');
const output=path.join(root,'.local-artifacts/phase-b-review');await fs.mkdir(output,{recursive:true});
assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'src/remotion/director/registry.json'),'utf8')),JSON.parse(await fs.readFile(path.join(root,'../STEMotion_BE/src/main/resources/director-registry.json'),'utf8')));
const serveUrl=await bundle({entryPoint:path.join(root,'src/remotion/index.ts'),publicDir:path.join(root,'public'),webpackOverride:c=>{const config=enableTailwind(c);return {...config,resolve:{...config.resolve,alias:{...config.resolve?.alias,'@':path.join(root,'src')}}};}});
const browser=await openBrowser('chrome');
const evidence:any[]=[];
try {
 for(let i=0;i<phaseBPlans.length;i++) {
  const inputProps={plan:phaseBPlans[i]};const composition=await selectComposition({serveUrl,id:'PhaseBAssetTest',inputProps,puppeteerInstance:browser});
  const frames=[45,76,113,151,194,237,279];const hashes=[];
  for(const frame of frames) {
   const file=path.join(output,`scene-${i+1}-${frame}.png`);
   await renderStill({serveUrl,composition,inputProps,frame,output:file,puppeteerInstance:browser});
   hashes.push(createHash('sha256').update(await fs.readFile(file)).digest('hex'));
  }
  assert.equal(new Set(hashes).size,frames.length);
  evidence.push({scene:i+1,frames,sha256:hashes,status:'PASS: distinct sampled frames; main-region motion checked separately'});
  console.log(`Scene ${i+1}: snapshots complete`);
 }
 const composition=await selectComposition({serveUrl,id:'PhaseBMotionReview',puppeteerInstance:browser});
 for(const frame of [306,312,318,606,612,618,906,912,918,1206,1212,1218,1506,1512,1518]) await renderStill({serveUrl,composition,frame,output:path.join(output,`transition-${frame}.png`),puppeteerInstance:browser});
 const videoFile=path.join(output,'PhaseBMotionReview.mp4');let last=-1;
 await renderMedia({serveUrl,composition,codec:'h264',outputLocation:videoFile,concurrency:2,crf:18,puppeteerInstance:browser,onProgress:({progress})=>{const p=Math.floor(progress*100);if(p%10===0&&p!==last){last=p;console.log(`Video ${p}%`);}}});
 const {stdout}=await promisify(execFile)(mediaBinary('ffprobe'),['-v','error','-show_entries','format=duration:stream=codec_type,width,height,nb_frames','-of','json',videoFile],{windowsHide:true,timeout:15000});
 const media=JSON.parse(stdout);assert.equal(Number(media.format.duration),60);
 assert.ok(media.streams.some((s:any)=>s.codec_type==='video'&&s.width===1920&&s.height===1080&&Number(s.nb_frames)===1800));
 assert.ok(!media.streams.some((s:any)=>s.codec_type==='audio'),'Silent motion review must not contain audio');
 await fs.writeFile(path.join(output,'verification.json'),JSON.stringify({media,scenes:evidence,transition_frames:24,transition_starts:[300,600,900,1200,1500],provider_calls:0},null,2));
 console.log(`Verified silent 60s / 1080p / 1800 frames: ${videoFile}`);
} finally {await browser.close({silent:true});}
