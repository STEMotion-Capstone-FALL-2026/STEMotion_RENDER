import {synthesizeFpt} from './fptNarration.js';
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

export function narrationOptions(ttsVoice?: string) {
  if (ttsVoice != null && !/^[A-Za-z][A-Za-z0-9-]{1,80}$/.test(ttsVoice)) throw new Error('Invalid TTS voice');
  return {...config.tts, voice: ttsVoice ?? config.tts.voice};
}
const synthesizeWithFpt = (text: string, outPath: string, ttsVoice?: string): Promise<number> => synthesizeFpt(text, outPath, narrationOptions(ttsVoice));

const synthesizeWithGoogleCloud = async (text: string, outPath: string, ttsVoice?: string): Promise<number | null> => {
  const res = await fetch(
    `https://texttospeech.googleapis.com/v1/text:synthesize?key=${config.tts.apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: { text },
        voice: { languageCode: 'vi-VN', name: narrationOptions(ttsVoice).voice || undefined },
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
 * Synthesizes a single text snippet, using configured provider (FPT / Google) or fallback
 */
export const synthesizeSingleText = async (
  text: string,
  outPath: string,
  ttsVoice?: string
): Promise<{ durationSec: number | null; provider: NarrationTrack['provider'] }> => {
  let durationSec: number | null = null;
  let provider: NarrationTrack['provider'] = 'none';

  if (config.tts.enabled && config.tts.provider === 'fpt') {
    return {durationSec:await synthesizeWithFpt(text,outPath,ttsVoice),provider:'fpt'};
  }
  if (config.tts.enabled && config.tts.apiKey) {
    if (config.tts.provider === 'google') {
      durationSec = await synthesizeWithGoogleCloud(text, outPath,ttsVoice);
      if (durationSec !== null) provider = 'google';
    } else {
      durationSec = await synthesizeWithFpt(text, outPath,ttsVoice);
      if (durationSec !== null) provider = 'fpt';
    }
  }

  // Fallback to Free Google if paid TTS failed or was disabled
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
