import {applyNarrationTiming} from './narrationTiming.js';
import {mediaBinary,fitNarration,measureAudio} from './fptNarration.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {allocateAudioFrames,synthesizeFpt} from './fptNarration.js';
test('timing uses measured durations, preserves budget and rejects invented estimates',()=>{
 const frames=allocateAudioFrames([8.4,9.2,10.1,11.2,10.4,10.7],30,60);
 assert.equal(frames.reduce((a,b)=>a+b),1800);assert.ok(frames[0]<frames[3]);
 assert.throws(()=>allocateAudioFrames([0,10],30,60));
 assert.throws(()=>allocateAudioFrames([NaN],30,60));
});
test('FPT fails closed, polls async audio and records only measured duration',async()=>{
 await assert.rejects(synthesizeFpt('sample','unused',{apiKey:'',voice:'banmai',speed:0}),/credential/);
 await assert.rejects(synthesizeFpt('sample','unused',{apiKey:'private',voice:'banmai',speed:0,fetcher:async()=>new Response('{}',{status:401})}),/HTTP 401/);
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'stemotion-fpt-test-'));let calls=0;
 try {
  const duration=await synthesizeFpt('sample',path.join(dir,'test.mp3'),{apiKey:'private',voice:'banmai',speed:0,wait:async()=>{},measure:async()=>9.75,fetcher:async()=>{
   calls++;if(calls===1)return new Response(JSON.stringify({error:0,async:'https://example.com/audio.mp3'}));
   if(calls===2)return new Response('',{status:404});return new Response(new Uint8Array([1,2,3]));
  }});
  assert.equal(duration,9.75);assert.equal(calls,3);
 } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('FPT rate limit retries are bounded and do not switch provider',async()=>{
 let calls=0;const waits:number[]=[];
 await assert.rejects(synthesizeFpt('sample','unused',{apiKey:'private',voice:'banmai',speed:0,fetcher:async()=>{calls++;return new Response('{}',{status:429});},wait:async(ms)=>{waits.push(ms);}}),/HTTP 429/);
 assert.equal(calls,4);assert.equal(waits.length,3);assert.ok(waits.every(ms=>ms<=60000));
});

test('real ffmpeg audio is measured and fitted without losing frame budget',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'stemotion-audio-test-'));
 try {
  const source=path.join(dir,'source.wav'),target=path.join(dir,'target.wav');
  await promisify(execFile)(mediaBinary('ffmpeg'),['-y','-v','error','-f','lavfi','-i','sine=frequency=440:duration=1.25','-ar','48000',source],{windowsHide:true});
  assert.ok(Math.abs(await measureAudio(source)-1.25)<.001);
  assert.ok(Math.abs(await fitNarration(source,target,1.5)-1.5)<.001);
  await assert.rejects(fitNarration(source,target,10),/editorial/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('decoded narration synchronizes legacy scene frames and visual plan seconds',()=>{
 const scene={durationInFrames:300,visualPlan:{duration_sec:10}};
 applyNarrationTiming(scene,7.123,30);assert.equal(scene.durationInFrames,232);assert.equal(scene.visualPlan.duration_sec,232/30);
 assert.throws(()=>applyNarrationTiming(scene,NaN,30));
});
