import {synthesizeGoogleCloud} from './googleCloudNarration.js';
import {synthesizeFpt} from './fptNarration.js';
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

export function narrationOptions(ttsVoice?: string) {
  if (ttsVoice != null && !/^[A-Za-z][A-Za-z0-9-]{1,80}$/.test(ttsVoice)) throw new Error('Invalid TTS voice');
  return {...config.tts, voice: ttsVoice ?? config.tts.voice};
}
const synthesizeWithFpt = (text: string, outPath: string, ttsVoice?: string): Promise<number> => synthesizeFpt(text, outPath, narrationOptions(ttsVoice));

const synthesizeWithGoogleCloud = (text: string, outPath: string, ttsVoice?: string): Promise<number | null> =>
  synthesizeGoogleCloud(text, outPath, narrationOptions(ttsVoice));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Escape XML special characters so MsEdgeTTS SSML never fails on <, >, & in STEM formulas */
const sanitizeForSsml = (raw: string): string =>
  raw
    .replace(/&/g, ' và ')
    .replace(/</g, ' nhỏ hơn ')
    .replace(/>/g, ' lớn hơn ')
    .replace(/["']/g, '');

/** Sequential mutex so concurrent browser <Audio> preloads don't get throttled by Edge WebSocket */
let edgeQueue: Promise<unknown> = Promise.resolve();

/** High Quality Edge Neural TTS (Microsoft Azure Neural Voice - vi-VN-HoaiMyNeural) with retry & queue */
export const synthesizeWithEdgeTts = (text: string, outPath: string): Promise<number | null> => {
  const task = edgeQueue.then(async () => {
    const cleanText = sanitizeForSsml(text);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const tts = new MsEdgeTTS();
      try {
        await tts.setMetadata('vi-VN-HoaiMyNeural', OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        const { audioStream } = tts.toStream(cleanText);
        const out = fs.createWriteStream(outPath);
        await new Promise<void>((resolve, reject) => {
          audioStream.pipe(out);
          out.on('finish', () => resolve());
          out.on('error', reject);
          audioStream.on('error', reject);
        });
        tts.close();
        const buffer = fs.readFileSync(outPath);
        if (buffer.length > 256) {
          const durationMs = getMP3Duration(buffer);
          return durationMs > 0 ? durationMs / 1000 : text.trim().split(/\s+/).length / 2.3;
        }
      } catch (error) {
        try { tts.close(); } catch { /* ignore */ }
        if (attempt === 3) {
          console.warn(`[tts] Edge Neural TTS failed after ${attempt} attempts:`, error);
        } else {
          await sleep(250 * attempt);
        }
      }
    }
    return null;
  });
  edgeQueue = task.catch(() => null);
  return task;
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
 * Synthesizes a single text snippet using one 100% consistent voice across all scenes:
 * Uses Google Vietnamese TTS uniformly so scenes never mix different voice providers.
 */
export const synthesizeSingleText = async (
  text: string,
  outPath: string,
  _ttsVoice?: string
): Promise<{ durationSec: number | null; provider: NarrationTrack['provider'] }> => {
  const durationSec = await synthesizeWithFreeGoogle(text, outPath);
  if (durationSec !== null) {
    return { durationSec, provider: 'google-free' };
  }

  return { durationSec: null, provider: 'none' };
};

/**
 * Generates one audio file per scene.
 */
export const synthesizeNarration = async (
  jobId: string,
  scenes: NarrationInput[],
  ttsVoice?: string
): Promise<NarrationTrack> => {
  const dir = path.join(config.outputDir, 'audio', jobId);
  fs.mkdirSync(dir, { recursive: true });

  const segments: NarrationTrack['segments'] = [];
  let providerUsed: NarrationTrack['provider'] = 'none';

  for (const scene of scenes) {
    if (!scene.text || !scene.text.trim()) continue;

    const outPath = path.join(dir, `${scene.sceneId}.mp3`);
    try {
      const { durationSec, provider } = await synthesizeSingleText(scene.text, outPath,ttsVoice);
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
      if (config.tts.enabled && config.tts.provider === 'fpt') throw error;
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
