import http from 'node:http';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require = createRequire('/workspace/STEMotion_RENDER/package.json');
const {RenderInternals} = require('@remotion/renderer');
const callback = 'http://127.0.0.1:4999/api/v1/render/callback';
if (process.env.API_CALLBACK_URL !== callback) throw new Error('Refusing smoke with non-local callback');
const withTts = process.argv.includes('--tts');
if (withTts !== (process.env.USE_TTS === 'true')) throw new Error('USE_TTS must match --tts choice');
const events = [];
const stub = http.createServer((req,res)=>{let data='';req.on('data',chunk=>data+=chunk);req.on('end',()=>{events.push(JSON.parse(data));res.writeHead(200);res.end('{}');});});
await new Promise(resolve=>stub.listen(4999,'127.0.0.1',resolve));
const start = Date.now();
try {
  const headers = {'X-Api-Key':process.env.RENDER_SERVICE_KEY,'Content-Type':'application/json'};
  const jobId = `gcp-smoke-${Date.now()}`;
  const script = {id:jobId,title:'Worker smoke',subject:'Physics',fps:30,totalDurationSeconds:2,scenes:[{id:'scene-smoke',type:'TITLE_HERO',title:'STEMotion',subtitle:'Worker smoke',subject:'Physics',gradeLevel:'11',badgeText:'Smoke test',durationInFrames:60,narration:withTts?'Xin chào, đây là kiểm thử giọng đọc của STEMotion.':''}]};
  const response = await fetch('http://127.0.0.1:4000/render',{method:'POST',headers,body:JSON.stringify({jobId,composition:'FullSTEMVideo',inputProps:{script},width:1920,height:1080,fps:30,ttsVoice:process.env.TTS_VOICE,callbackUrl:callback})});
  if(response.status!==202) throw new Error(`enqueue ${response.status}: ${await response.text()}`);
  let status;
  for(let i=0;i<360;i++) {
    await new Promise(resolve=>setTimeout(resolve,2000));
    const poll = await fetch(`http://127.0.0.1:4000/render-status/${jobId}`,{headers});
    if(!poll.ok) throw new Error(`poll ${poll.status}`);
    status = await poll.json();
    if(status.status==='FAILED') throw new Error(JSON.stringify(status));
    if(status.status==='COMPLETED') break;
  }
  if(status?.status!=='COMPLETED') throw new Error('Render timed out after 12 minutes');
  await new Promise(resolve=>setTimeout(resolve,500));
  const output = `${process.env.OUTPUT_DIR}/${jobId}.mp4`;
  const probe = JSON.parse(execFileSync(RenderInternals.getExecutablePath({type:'ffprobe',indent:false,logLevel:'error',binariesDirectory:null}),['-v','error','-show_streams','-show_format','-of','json',output],{encoding:'utf8'}));
  const video = probe.streams.find(stream=>stream.codec_type==='video');
  if(video?.codec_name!=='h264'||video.width!==1920||video.height!==1080||video.r_frame_rate!=='30/1') throw new Error('Video contract mismatch');
  const audio = probe.streams.find(stream=>stream.codec_type==='audio');
  if(withTts&&!audio) throw new Error('Missing TTS audio stream');
  if(!events.some(event=>event.status==='COMPLETED')) throw new Error('Missing completion callback');
  const result = {jobId,elapsedSeconds:(Date.now()-start)/1000,video,audio:audio??null,duration:probe.format.duration,callbacks:events.map(event=>({status:event.status,progress:event.progress})),output,ttsVerified:withTts};
  fs.writeFileSync(`${process.env.OUTPUT_DIR}/smoke-result.json`,JSON.stringify(result,null,2));
  console.log(JSON.stringify(result,null,2));
} finally {await new Promise(resolve=>stub.close(resolve));}
