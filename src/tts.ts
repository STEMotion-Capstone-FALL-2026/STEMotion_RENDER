import fs from 'node:fs';
import path from 'node:path';
import * as googleTTS from 'google-tts-api';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import getMP3Duration from 'get-mp3-duration';
import { config } from './config.js';

export interface NarrationTrack {
  /** Local path of the generated audio, or null when TTS is off. */
  audioPath: string | null;
  /** Per-scene audio, aligned to the scene order. */
  segments: {
    sceneId: string;
    audioPath: string;
    durationSec: number;
    dataUrl?: string;
  }[];
  provider: 'fpt' | 'google' | 'google-free' | 'edge-neural' | 'none';
}

export interface NarrationInput {
  sceneId: string;
  text: string;
}

/** FPT.AI answers with a URL that takes a moment to become downloadable. */
const FPT_POLL_ATTEMPTS = 10;
const FPT_POLL_DELAY_MS = 1500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const synthesizeWithFpt = async (text: string, outPath: string): Promise<number | null> => {
  const res = await fetch('https://api.fpt.ai/hmi/tts/v5', {
    method: 'POST',
    headers: {
      'api-key': config.tts.apiKey,
      'api_key': config.tts.apiKey,
      'speed': String(config.tts.speed),
      'voice': config.tts.voice,
      'Cache-Control': 'no-cache',
    },
    body: text,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.warn(`[tts] FPT.AI responded ${res.status}: ${errText}`);
    return null;
  }

  const body = (await res.json()) as { async?: string; message?: string; error?: number };
  const audioUrl = body.async || (body.message && body.message.startsWith('http') ? body.message : undefined);

  if (!audioUrl) {
    console.warn('[tts] FPT.AI returned no audio url', body);
    return null;
  }

  // The file is produced asynchronously; poll until it is downloadable.
  for (let attempt = 0; attempt < FPT_POLL_ATTEMPTS; attempt++) {
    await sleep(FPT_POLL_DELAY_MS);
    const audio = await fetch(audioUrl).catch(() => null);
    if (audio?.ok) {
      const buffer = Buffer.from(await audio.arrayBuffer());
      fs.writeFileSync(outPath, buffer);
      const durationMs = getMP3Duration(buffer);
      return durationMs > 0 ? durationMs / 1000 : text.trim().split(/\s+/).length / 2.2;
    }
  }

  console.warn('[tts] FPT.AI audio was not ready in time');
  return null;
};

const synthesizeWithGoogleCloud = async (text: string, outPath: string): Promise<number | null> => {
  const res = await fetch(
    `https://texttospeech.googleapis.com/v1/text:synthesize?key=${config.tts.apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: { text },
        voice: { languageCode: 'vi-VN', name: config.tts.voice || undefined },
        audioConfig: { audioEncoding: 'MP3', speakingRate: config.tts.speed || 1 },
      }),
    }
  );

  if (!res.ok) {
    console.warn(`[tts] Google TTS responded ${res.status}`);
    return null;
  }

  const body = (await res.json()) as { audioContent?: string };
  if (!body.audioContent) {
    console.warn('[tts] Google TTS returned no audio');
    return null;
  }

  const buffer = Buffer.from(body.audioContent, 'base64');
  fs.writeFileSync(outPath, buffer);
  const durationMs = getMP3Duration(buffer);
  return durationMs > 0 ? durationMs / 1000 : text.trim().split(/\s+/).length / 2.2;
};

/** High Quality Edge Neural TTS (Microsoft Azure Neural Voice - vi-VN-HoaiMyNeural) */
export const synthesizeWithEdgeTts = async (text: string, outPath: string): Promise<number | null> => {
  try {
    const tts = new MsEdgeTTS();
    await tts.setMetadata('vi-VN-HoaiMyNeural', OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(text);
    const out = fs.createWriteStream(outPath);
    await new Promise<void>((resolve, reject) => {
      audioStream.pipe(out);
      out.on('finish', () => resolve());
      out.on('error', reject);
      audioStream.on('error', reject);
    });
    const buffer = fs.readFileSync(outPath);
    const durationMs = getMP3Duration(buffer);
    return durationMs > 0 ? durationMs / 1000 : text.trim().split(/\s+/).length / 2.3;
  } catch (error) {
    console.warn('[tts] Edge Neural TTS failed:', error);
    return null;
  }
};

/** Free Google TTS (via google-tts-api, no API key required) */
export const synthesizeWithFreeGoogle = async (text: string, outPath: string): Promise<number | null> => {
  try {
    const results = await googleTTS.getAllAudioBase64(text, {
      lang: 'vi',
      slow: false,
      host: 'https://translate.google.com',
      timeout: 10000,
    });
    const buffer = Buffer.concat(results.map(r => Buffer.from(r.base64, 'base64')));
    fs.writeFileSync(outPath, buffer);
    const durationMs = getMP3Duration(buffer);
    return durationMs > 0 ? durationMs / 1000 : text.trim().split(/\s+/).length / 2.5;
  } catch (error) {
    console.warn('[tts] Free Google TTS failed:', error);
    return null;
  }
};

/**
 * Synthesizes a single text snippet, using configured provider (FPT / Google) or Edge Neural / Google fallback
 */
export const synthesizeSingleText = async (
  text: string,
  outPath: string
): Promise<{ durationSec: number | null; provider: NarrationTrack['provider'] }> => {
  let durationSec: number | null = null;
  let provider: NarrationTrack['provider'] = 'none';

  if (config.tts.enabled && config.tts.apiKey) {
    if (config.tts.provider === 'google') {
      durationSec = await synthesizeWithGoogleCloud(text, outPath);
      if (durationSec !== null) provider = 'google';
    } else {
      durationSec = await synthesizeWithFpt(text, outPath);
      if (durationSec !== null) provider = 'fpt';
    }
  }

  // High quality fallback: Microsoft Edge Neural TTS (Hoài My - vi-VN)
  if (durationSec === null) {
    durationSec = await synthesizeWithEdgeTts(text, outPath);
    if (durationSec !== null) provider = 'edge-neural';
  }

  // Last-resort fallback to Free Google if Edge TTS failed
  if (durationSec === null) {
    durationSec = await synthesizeWithFreeGoogle(text, outPath);
    if (durationSec !== null) provider = 'google-free';
  }

  return { durationSec, provider };
};

/**
 * Generates one audio file per scene.
 */
export const synthesizeNarration = async (
  jobId: string,
  scenes: NarrationInput[]
): Promise<NarrationTrack> => {
  const dir = path.join(config.outputDir, 'audio', jobId);
  fs.mkdirSync(dir, { recursive: true });

  const segments: NarrationTrack['segments'] = [];
  let providerUsed: NarrationTrack['provider'] = 'none';

  for (const scene of scenes) {
    if (!scene.text || !scene.text.trim()) continue;

    const outPath = path.join(dir, `${scene.sceneId}.mp3`);
    try {
      const { durationSec, provider } = await synthesizeSingleText(scene.text, outPath);
      if (provider !== 'none') {
        providerUsed = provider;
      }

      if (durationSec !== null) {
        const audioBuf = fs.readFileSync(outPath);
        const dataUrl = `data:audio/mp3;base64,${audioBuf.toString('base64')}`;
        segments.push({
          sceneId: scene.sceneId,
          audioPath: outPath,
          durationSec,
          dataUrl,
        });
        console.log(`[tts] Cảnh ${scene.sceneId}: Lời đọc "${scene.text.slice(0, 30)}..." -> ${durationSec.toFixed(2)}s`);
      }
    } catch (error) {
      console.warn(`[tts] Scene ${scene.sceneId} narration error:`, error);
    }
  }

  console.log(`[tts] Đã tạo thành công giọng đọc cho ${segments.length}/${scenes.length} phân cảnh (provider: ${providerUsed})`);

  return {
    audioPath: segments.length ? dir : null,
    segments,
    provider: providerUsed,
  };
};
