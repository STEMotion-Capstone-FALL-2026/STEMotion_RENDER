import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {narrationOptions} from './tts.js';
import {synthesizeFpt} from './fptNarration.js';
import {config} from './config.js';

test('per-job voice reaches the FPT request without changing global config',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'stemotion-voice-'));
 const original=config.tts.voice;
 let selected='';
 const fetcher:typeof fetch=async(url,init)=>{
  if(String(url).includes('api.fpt.ai')) {
   selected=(init?.headers as Record<string,string>).voice;
   return new Response(JSON.stringify({error:0,async:'https://fixture.example/audio.mp3'}),{status:200});
  }
  return new Response(new Uint8Array([1,2,3]),{status:200});
 };
 try {
  const duration=await synthesizeFpt('Fixture narration',path.join(dir,'voice.mp3'),{
   ...narrationOptions('leminh'),apiKey:'stub-only',fetcher,wait:async()=>{},measure:async()=>1.25});
  assert.equal(selected,'leminh');assert.equal(duration,1.25);assert.equal(config.tts.voice,original);
  assert.equal(narrationOptions().voice,original);
  assert.throws(()=>narrationOptions('../escape'),/Invalid TTS voice/);
 } finally {await fs.rm(dir,{recursive:true,force:true});}
});
