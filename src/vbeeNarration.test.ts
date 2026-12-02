import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {audioHostAllowed, synthesizeVbee, type VbeeOptions} from './vbeeNarration.js';
import {synthesizeSingleText, narrationCacheKey} from './tts.js';
import {config} from './config.js';

const json = (body: unknown, status=200) => new Response(JSON.stringify(body), {status, headers:{'Content-Type':'application/json'}});
async function fixture(run: (o: VbeeOptions, file: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stemotion-vbee-'));
  try { await run({appId:'test-app', accessToken:'test-token', voice:'hn_female_voice_48k', speed:1,
    webhookUrl:'https://worker.example/tts/vbee/notify', paidRequestsEnabled:true,
    cacheDir:path.join(dir,'cache'), audioHosts:['audio.vbee.example'], wait:async()=>{}, measure:async()=>1.5,
    maxPolls:3}, path.join(dir,'scene.mp3')); }
  finally { await fs.rm(dir, {recursive:true, force:true}); }
}

test('Vbee uses v1 auth, polls request, measures audio and reuses content cache', async () => fixture(async (o,file) => {
  let posts=0, polls=0;
  o.fetcher = async (url, init) => {
    if (init?.method==='POST') {
      posts++;
      assert.equal((init.headers as Record<string,string>).Authorization, 'Bearer test-token');
      assert.equal((init.headers as Record<string,string>)['App-Id'], 'test-app');
      const body=JSON.parse(String(init.body));
      assert.equal(body.voiceCode,o.voice); assert.equal(body.mode,'async'); assert.equal(body.speed,1);
      return json({requestId:'req-1',status:'PROCESSING'});
    }
    if (String(url).includes('/requests/')) {
      polls++;
      return json(polls===1 ? {requestId:'req-1',status:'PROCESSING'}
        : {requestId:'req-1',status:'COMPLETED',audioLink:'https://audio.vbee.example/one.mp3'});
    }
    assert.equal(init?.headers,undefined, 'provider credentials must not reach audio host');
    assert.equal(init?.redirect,'manual', 'redirects are followed by hand, each hop checked');
    return new Response(new Uint8Array([1,2,3]), {headers:{'Content-Type':'audio/mpeg'}});
  };
  assert.equal(await synthesizeVbee('Fixture narration',file,o),1.5);
  assert.equal(await synthesizeVbee('Fixture narration',file,o),1.5);
  assert.equal(posts,1); assert.equal(polls,2); assert.equal((await fs.readFile(file)).length,3);
}));

test('Vbee refuses missing credentials and disabled paid requests before network',async()=>fixture(async(o,file)=>{
  o.fetcher=async()=>{assert.fail('unexpected paid request');};
  await assert.rejects(synthesizeVbee('text',file,{...o,accessToken:''}),/required/);
  await assert.rejects(synthesizeVbee('text',file,{...o,paidRequestsEnabled:false}),/disabled/);
  await assert.rejects(synthesizeVbee('text',file,{...o,speed:0}),/speed/);
}));

test('expired audio URL refreshes via authenticated GET without another paid POST',async()=>fixture(async(o,file)=>{
  let posts=0, polls=0, downloads=0;
  o.fetcher=async(url,init)=>{
    if(init?.method==='POST'){posts++;return json({requestId:'req-1'});}
    if(String(url).includes('/requests/')){
      assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer test-token');
      polls++;
      return json({requestId:'req-1',status:'COMPLETED',audioLink:`https://audio.vbee.example/${polls}.mp3`});
    }
    downloads++;
    assert.equal(String(url),`https://audio.vbee.example/${downloads}.mp3`);
    return downloads===1 ? new Response('expired',{status:403})
      : new Response(new Uint8Array([1,2]),{headers:{'Content-Type':'audio/mpeg'}});
  };
  assert.equal(await synthesizeVbee('text',file,o),1.5);
  assert.equal(posts,1);assert.equal(polls,2);assert.equal(downloads,2);
}));

test('audio URL refresh is bounded and callback payload is not accepted as polling result',async()=>fixture(async(o,file)=>{
  let posts=0, polls=0, downloads=0;
  o.fetcher=async(url,init)=>{
    if(init?.method==='POST'){posts++;return json({requestId:'req-1'});}
    if(String(url).includes('/requests/')){
      polls++;return json({requestId:'req-1',status:'COMPLETED',audioLink:'https://audio.vbee.example/a.mp3'});
    }
    downloads++;return new Response('expired',{status:403});
  };
  await assert.rejects(synthesizeVbee('text',file,o),/no fallback/);
  assert.equal(posts,1);assert.equal(polls,2);assert.equal(downloads,2);
  await assert.rejects(fs.stat(file));
  o.fetcher=async(_url,init)=>init?.method==='POST'?json({requestId:'req-1'})
    :json({requestId:'req-1',status:'SUCCESS',audio_link:'https://audio.vbee.example/a.mp3'});
  await assert.rejects(synthesizeVbee('text',file,o),/no fallback/);
}));

test('Vbee failure/timeout is bounded and never produces audio or retries paid creation',async()=>fixture(async(o,file)=>{
  let posts=0;
  o.fetcher=async(_url,init)=>{
    if(init?.method==='POST'){posts++;return json({requestId:'req-1',status:'PROCESSING'});}
    return json({requestId:'req-1',status:'PROCESSING'});
  };
  await assert.rejects(synthesizeVbee('text',file,o),/no fallback/);
  assert.equal(posts,1); await assert.rejects(fs.stat(file));
  o.fetcher=async()=>{throw new Error('private-token-provider-error');};
  await assert.rejects(synthesizeVbee('text',file,o),e=>e instanceof Error && !e.message.includes('private-token'));
}));

test('Vbee rejects unknown audio host and failed/non-audio responses',async()=>fixture(async(o,file)=>{
  for(const audioLink of ['http://audio.vbee.example/a.mp3','https://127.0.0.1/a.mp3','https://untrusted.example/a.mp3']) {
    o.fetcher=async(_url,init)=>init?.method==='POST'?json({requestId:'req-1'}):json({requestId:'req-1',status:'COMPLETED',audioLink});
    await assert.rejects(synthesizeVbee('text',file,o),/no fallback/);
  }
  for(const status of ['FAILED','UNKNOWN']) {
    o.fetcher=async(_url,init)=>init?.method==='POST'?json({requestId:'req-1'}):json({requestId:'req-1',status});
    await assert.rejects(synthesizeVbee('text',file,o),/no fallback/);
  }
}));

test('dispatcher selects Vbee without falling back and rejects unknown providers',async()=>{
  const old=config.tts.provider;
  try {
    config.tts.provider='vbee';
    const fail=async()=>{assert.fail('fallback provider called');};
    const result=await synthesizeSingleText('hello','unused','hn_voice',{fpt:fail,gcloud:fail,vbee:async()=>2});
    assert.deepEqual(result,{durationSec:2,provider:'vbee'});
    Object.assign(config.tts,{provider:'misspelled'});
    await assert.rejects(synthesizeSingleText('hello','unused'),/Unsupported/);
  } finally {config.tts.provider=old;}
});

test('preview cache identity changes when provider or Vbee voice settings change',()=>{
  const oldProvider=config.tts.provider; const oldVoice=config.vbee.voice; const oldSpeed=config.vbee.speed;
  try {
    config.tts.provider='fpt'; const fpt=narrationCacheKey('same words');
    config.tts.provider='vbee'; const vbee=narrationCacheKey('same words');
    assert.notEqual(fpt,vbee);
    config.vbee.voice='different_voice'; assert.notEqual(vbee,narrationCacheKey('same words'));
    const changed=narrationCacheKey('same words'); config.vbee.speed=1.2;
    assert.notEqual(changed,narrationCacheKey('same words'));
  } finally {config.tts.provider=oldProvider;config.vbee.voice=oldVoice;config.vbee.speed=oldSpeed;}
});

test('Vbee short link redirects to a signed S3 URL: followed when allowed, without credentials',async()=>fixture(async(o,file)=>{
  o.audioHosts=['vbee.vn','vbee*.s3.ap-southeast-1.amazonaws.com'];
  const hops:string[]=[];
  o.fetcher=async(url,init)=>{
    if(init?.method==='POST')return json({requestId:'req-1'});
    if(String(url).includes('/requests/'))return json({requestId:'req-1',status:'COMPLETED',audioLink:'https://vbee.vn/s/req-1/abc'});
    hops.push(String(url));
    assert.equal(init?.headers,undefined,'provider credentials must not follow the redirect');
    assert.equal(init?.redirect,'manual');
    return String(url).startsWith('https://vbee.vn/')
      ? new Response('moved',{status:302,headers:{Location:'https://vbee-studio2-3.s3.ap-southeast-1.amazonaws.com/a.mp3?X-Amz-Signature=x'}})
      : new Response(new Uint8Array([9,9]),{headers:{'Content-Type':'audio/mpeg'}});
  };
  assert.equal(await synthesizeVbee('redirected',file,o),1.5);
  assert.deepEqual(hops.map(h=>new URL(h).hostname),['vbee.vn','vbee-studio2-3.s3.ap-southeast-1.amazonaws.com']);
  assert.equal((await fs.readFile(file)).length,2);
}));

test('Vbee redirect to a host off the allow-list, or an endless redirect, is refused',async()=>fixture(async(o,file)=>{
  o.audioHosts=['vbee.vn','vbee*.s3.ap-southeast-1.amazonaws.com'];
  for(const location of ['https://evil.s3.ap-southeast-1.amazonaws.com/a.mp3','http://vbee-x.s3.ap-southeast-1.amazonaws.com/a.mp3','https://vbee.vn/s/again']){
    o.fetcher=async(url,init)=>{
      if(init?.method==='POST')return json({requestId:'req-1'});
      if(String(url).includes('/requests/'))return json({requestId:'req-1',status:'COMPLETED',audioLink:'https://vbee.vn/s/req-1/abc'});
      return new Response('moved',{status:302,headers:{Location:location}});
    };
    await assert.rejects(synthesizeVbee(`loop ${location}`,file,o),/no fallback/);
  }
}));

test('audio host allow-list matches exact hosts and one-label wildcards only',()=>{
  const allowed=['vbee.vn','vbee*.s3.ap-southeast-1.amazonaws.com'];
  assert.equal(audioHostAllowed('vbee.vn',allowed),true);
  assert.equal(audioHostAllowed('VBEE-STUDIO-TMP.s3.ap-southeast-1.amazonaws.com',allowed),true);
  assert.equal(audioHostAllowed('vbee-studio2-3.s3.ap-southeast-1.amazonaws.com',allowed),true);
  assert.equal(audioHostAllowed('evil.s3.ap-southeast-1.amazonaws.com',allowed),false);
  assert.equal(audioHostAllowed('vbee.evil.s3.ap-southeast-1.amazonaws.com',allowed),false);
  assert.equal(audioHostAllowed('s3.ap-southeast-1.amazonaws.com.evil.com',allowed),false);
  assert.equal(audioHostAllowed('sub.vbee.vn',allowed),false);
});
