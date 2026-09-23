import fs from 'node:fs';
import path from 'node:path';
import * as googleTTS from 'google-tts-api';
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
  provider: 'fpt' | 'google' | 'google-free' | 'none';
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
      'speed': String(config.tts.speed),
      'voice': config.tts.voice,
      'Content-Type': 'text/plain',
    },
    body: text,
  });

  if (!res.ok) {
    console.warn(`[tts] FPT.AI responded ${res.status}`);
    return null;
  }

  const body = (await res.json()) as { async?: string; error?: number };
  if (!body.async) {
    console.warn('[tts] FPT.AI returned no audio url', body);
    return null;
  }

  // The file is produced asynchronously; poll until it is downloadable.
  for (let attempt = 0; attempt < FPT_POLL_ATTEMPTS; attempt++) {
    await sleep(FPT_POLL_DELAY_MS);
    const audio = await fetch(body.async).catch(() => null);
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
      let durationSec: number | null = null;

      if (config.tts.enabled && config.tts.apiKey) {
        if (config.tts.provider === 'google') {
          durationSec = await synthesizeWithGoogleCloud(scene.text, outPath);
          providerUsed = 'google';
        } else {
          durationSec = await synthesizeWithFpt(scene.text, outPath);
          providerUsed = 'fpt';
        }
      }

      // If no API key configured or paid TTS failed, use automated Free Google TTS
      if (durationSec === null) {
        durationSec = await synthesizeWithFreeGoogle(scene.text, outPath);
        if (durationSec !== null) {
          providerUsed = 'google-free';
        }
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
