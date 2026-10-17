import fs from 'node:fs';
import { config } from './config.js';

/**
 * Word-timed captions (proposal: "automatic caption generation with timing
 * alignment (Whisper)" and "pre-publish QA: caption/audio sync").
 *
 * Each scene's narration audio is force-aligned against its known text by the
 * ai-service Whisper endpoint. The words come back with start/end seconds,
 * relative to the scene's audio, which starts with the scene. Alignment never
 * fails a render: a scene that cannot be aligned simply has no captions, and
 * the summary sent to the API says so, so QA can report it.
 */

export interface CaptionWord {
  text: string;
  start: number;
  end: number;
}

export type SceneCaptionStatus = 'ALIGNED' | 'FAILED' | 'SKIPPED';

export interface SceneCaptionSync {
  sceneId: string;
  status: SceneCaptionStatus;
  narrationWords: number;
  alignedWords: number;
  audioSec: number | null;
  sceneSec: number;
  lastWordEnd: number | null;
  /** Words Whisper found unexpected (spelling variants); kept, but worth a look. */
  lowConfidenceWords?: number;
  error?: string;
}

export interface CaptionSync {
  engine: 'whisper';
  model: string | null;
  /** ALIGNED: every narrated scene; PARTIAL: some; UNAVAILABLE: none (or alignment is off). */
  status: 'ALIGNED' | 'PARTIAL' | 'UNAVAILABLE';
  scenes: SceneCaptionSync[];
}

export interface AlignmentResult {
  words: CaptionWord[];
  model: string | null;
  lowConfidenceWords?: number;
}

export type Aligner = (audioPath: string, text: string) => Promise<AlignmentResult>;

const countWords = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

export const alignmentConfigured = () => Boolean(config.alignment.url && config.alignment.key);

/** POSTs one scene's audio and narration to the Whisper alignment endpoint. */
export const alignWithWhisper: Aligner = async (audioPath, text) => {
  const form = new FormData();
  const audio = fs.readFileSync(audioPath);
  form.append('file', new Blob([audio], { type: 'audio/mpeg' }), 'narration.mp3');
  form.append('text', text);
  form.append('language', config.alignment.language);
  const response = await fetch(config.alignment.url, {
    method: 'POST',
    headers: { [config.alignment.header]: config.alignment.key },
    body: form,
    signal: AbortSignal.timeout(config.alignment.timeoutMs),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`alignment ${response.status}: ${(body as any)?.detail ?? 'failed'}`);
  }
  const words = Array.isArray((body as any).words) ? (body as any).words : [];
  return {
    words: words
      .filter((w: any) => typeof w?.text === 'string' && Number.isFinite(w?.start) && Number.isFinite(w?.end))
      .map((w: any) => ({ text: w.text, start: w.start, end: w.end })),
    model: typeof (body as any).model === 'string' ? (body as any).model : null,
    lowConfidenceWords: Number.isFinite((body as any).lowConfidenceWords) ? (body as any).lowConfidenceWords : undefined,
  };
};

interface NarratedScene {
  id: string;
  narration?: string;
  durationInFrames: number;
  captionWords?: CaptionWord[];
}

interface NarrationSegment {
  sceneId: string;
  audioPath: string;
  durationSec: number;
}

/**
 * Aligns every narrated scene, one at a time (Whisper is CPU-heavy), puts the
 * words on the scene as `captionWords`, and returns the sync summary.
 */
export const alignCaptions = async (
  scenes: NarratedScene[],
  segments: NarrationSegment[],
  fps: number,
  aligner: Aligner = alignWithWhisper
): Promise<CaptionSync> => {
  const bySceneId = new Map(segments.map((s) => [s.sceneId, s]));
  const results: SceneCaptionSync[] = [];
  let model: string | null = null;
  for (const scene of scenes) {
    const text = (scene.narration ?? '').trim();
    const segment = bySceneId.get(scene.id);
    const sceneSec = scene.durationInFrames / fps;
    const base = { sceneId: scene.id, narrationWords: countWords(text), sceneSec, audioSec: segment?.durationSec ?? null };
    if (!text || !segment) {
      results.push({ ...base, status: 'SKIPPED', alignedWords: 0, lastWordEnd: null });
      continue;
    }
    try {
      const aligned = await aligner(segment.audioPath, text);
      if (!aligned.words.length) throw new Error('no words aligned');
      model = aligned.model ?? model;
      scene.captionWords = aligned.words;
      results.push({
        ...base,
        status: 'ALIGNED',
        alignedWords: aligned.words.length,
        lastWordEnd: aligned.words[aligned.words.length - 1].end,
        ...(aligned.lowConfidenceWords ? { lowConfidenceWords: aligned.lowConfidenceWords } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[captions] scene ${scene.id}: ${message}`);
      results.push({ ...base, status: 'FAILED', alignedWords: 0, lastWordEnd: null, error: message.slice(0, 200) });
    }
  }
  const narrated = results.filter((r) => r.status !== 'SKIPPED');
  const aligned = narrated.filter((r) => r.status === 'ALIGNED');
  const status = narrated.length > 0 && aligned.length === narrated.length
    ? 'ALIGNED'
    : aligned.length > 0 ? 'PARTIAL' : 'UNAVAILABLE';
  return { engine: 'whisper', model, status, scenes: results };
};

/** What the API is told when alignment is not configured on this worker. */
export const captionsUnavailable = (scenes: NarratedScene[], fps: number): CaptionSync => ({
  engine: 'whisper',
  model: null,
  status: 'UNAVAILABLE',
  scenes: scenes.map((scene) => ({
    sceneId: scene.id,
    status: 'SKIPPED',
    narrationWords: countWords(scene.narration ?? ''),
    alignedWords: 0,
    audioSec: null,
    sceneSec: scene.durationInFrames / fps,
    lastWordEnd: null,
    error: 'Whisper alignment is not configured on the render worker',
  })),
});
