import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

/**
 * Vietnamese narration for a clip.
 *
 * Two providers are supported, matching the proposal: FPT.AI (Vietnamese
 * voices, what the project targets) and Google Cloud TTS as the alternative.
 * With neither configured the render still succeeds and the clip is silent,
 * so a missing key never blocks production.
 */

export interface NarrationTrack {
  /** Local path of the generated audio, or null when TTS is off. */
  audioPath: string | null;
  /** Per-scene audio, aligned to the scene order. */
  segments: { sceneId: string; audioPath: string; durationSec: number }[];
  provider: 'fpt' | 'google' | 'none';
}

export interface NarrationInput {
  sceneId: string;
  text: string;
}

/** FPT.AI answers with a URL that takes a moment to become downloadable. */
const FPT_POLL_ATTEMPTS = 10;
const FPT_POLL_DELAY_MS = 1500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const synthesizeWithFpt = async (text: string, outPath: string): Promise<boolean> => {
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
    return false;
  }

  const body = (await res.json()) as { async?: string; error?: number };
  if (!body.async) {
    console.warn('[tts] FPT.AI returned no audio url', body);
    return false;
  }

  // The file is produced asynchronously; poll until it is downloadable.
  for (let attempt = 0; attempt < FPT_POLL_ATTEMPTS; attempt++) {
    await sleep(FPT_POLL_DELAY_MS);
    const audio = await fetch(body.async).catch(() => null);
    if (audio?.ok) {
      const buffer = Buffer.from(await audio.arrayBuffer());
      fs.writeFileSync(outPath, buffer);
      return true;
    }
  }

  console.warn('[tts] FPT.AI audio was not ready in time');
  return false;
};

const synthesizeWithGoogle = async (text: string, outPath: string): Promise<boolean> => {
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
    return false;
  }

  const body = (await res.json()) as { audioContent?: string };
  if (!body.audioContent) {
    console.warn('[tts] Google TTS returned no audio');
    return false;
  }

  fs.writeFileSync(outPath, Buffer.from(body.audioContent, 'base64'));
  return true;
};

/**
 * Generates one audio file per scene.
 *
 * A failure on any single scene is tolerated: the clip is still produced, just
 * without narration for that scene, which beats discarding a whole render.
 */
export const synthesizeNarration = async (
  jobId: string,
  scenes: NarrationInput[]
): Promise<NarrationTrack> => {
  if (!config.tts.enabled || !config.tts.apiKey) {
    return { audioPath: null, segments: [], provider: 'none' };
  }

  const dir = path.join(config.outputDir, 'audio', jobId);
  fs.mkdirSync(dir, { recursive: true });

  const segments: NarrationTrack['segments'] = [];

  for (const scene of scenes) {
    if (!scene.text || !scene.text.trim()) continue;

    const outPath = path.join(dir, `${scene.sceneId}.mp3`);
    try {
      const ok =
        config.tts.provider === 'google'
          ? await synthesizeWithGoogle(scene.text, outPath)
          : await synthesizeWithFpt(scene.text, outPath);

      if (ok) {
        segments.push({
          sceneId: scene.sceneId,
          audioPath: outPath,
          // Rough estimate; the mixer uses the real length from the file.
          durationSec: scene.text.trim().split(/\s+/).length / 2.2,
        });
      }
    } catch (error) {
      console.warn(`[tts] scene ${scene.sceneId} failed:`, error);
    }
  }

  console.log(`[tts] generated ${segments.length}/${scenes.length} narration clips`);

  return {
    audioPath: segments.length ? dir : null,
    segments,
    provider: config.tts.provider,
  };
};
