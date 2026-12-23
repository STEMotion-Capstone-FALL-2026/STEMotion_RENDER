import {fitSceneToNarration} from './narrationTiming.js';
import fs from 'node:fs';
import path from 'node:path';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { getBundle } from './bundler.js';
import { createProgressReporter, postCallback } from './callback.js';
import { describeClip } from './clipFile.js';
import { config } from './config.js';
import { storeVideo } from './storage.js';
import { synthesizeNarration } from './tts.js';
import { alignCaptions, alignmentConfigured, captionsUnavailable, type CaptionSync } from './captions.js';
import type { RenderRequest } from './types.js';
import { jobStatuses } from './server.js';

/**
 * Renders one clip to MP4, uploads to MinIO/local storage, and reports progress.
 */
export const runRender = async (request: RenderRequest): Promise<string> => {
  const { jobId, composition, inputProps, width, fps, callbackUrl } = request;
  const reportProgress = createProgressReporter(jobId, callbackUrl);

  jobStatuses.set(jobId, {
    jobId,
    status: 'PROCESSING',
    progress: 0,
    stage: 'Đang chuẩn bị bundle Remotion...',
    videoUrl: null,
    errorMessage: null,
  });

  await postCallback(callbackUrl, {
    jobId,
    status: 'PROCESSING',
    progress: 0,
    stage: 'Đang chuẩn bị bundle Remotion...',
  });

  // Narration first: a scene's audio is part of what the composition renders.
  const scenes = (inputProps?.script as { scenes?: any[] } | undefined)?.scenes ?? [];
  const narration = await synthesizeNarration(
    jobId,
    scenes.map((s: any) => ({ sceneId: s.id, text: s.narration ?? '' })),
    request.ttsVoice
  );

  if (narration && narration.provider !== 'none') {
    jobStatuses.set(jobId, {
      jobId,
      status: 'PROCESSING',
      progress: 5,
      stage: `Đã tạo giọng đọc cho ${narration.segments.length} phân cảnh...`,
    });
    await postCallback(callbackUrl, {
      jobId,
      status: 'PROCESSING',
      progress: 5,
      stage: `Đã tạo giọng đọc cho ${narration.segments.length} phân cảnh...`,
    });
  }

  // Hand each scene its narration audio; keep the composition's length unless the voice needs more
  if (narration?.segments.length) {
    const bySceneId = new Map(narration.segments.map((seg) => [seg.sceneId, seg]));
    for (const scene of scenes) {
      const seg = bySceneId.get(scene.id);
      if (seg) {
        scene.narrationAudioUrl = seg.dataUrl || `${config.audioBaseUrl}/${jobId}/${scene.id}.mp3`;
        fitSceneToNarration(scene, seg.durationSec, fps || 30);
      }
    }
    if (inputProps?.script) {
      (inputProps.script as any).totalDurationSeconds = Math.round(
        scenes.reduce((sum: number, s: any) => sum + (s.durationInFrames || 150), 0) / (fps || 30)
      );
    }
  }

  // Word-timed captions from Whisper, aligned to each scene's narration audio.
  let captionSync: CaptionSync | undefined;
  if (narration?.segments.length) {
    if (alignmentConfigured()) {
      jobStatuses.set(jobId, { jobId, status: 'PROCESSING', progress: 7, stage: 'Đang căn phụ đề theo giọng đọc (Whisper)...' });
      await postCallback(callbackUrl, { jobId, status: 'PROCESSING', progress: 7, stage: 'Đang căn phụ đề theo giọng đọc (Whisper)...' });
      captionSync = await alignCaptions(scenes, narration.segments, fps || 30);
      console.log(`[captions] job ${jobId}: ${captionSync.status} (${captionSync.scenes.filter((s) => s.status === 'ALIGNED').length}/${captionSync.scenes.length} scenes)`);
    } else {
      captionSync = captionsUnavailable(scenes, fps || 30);
    }
  }

  const serveUrl = await getBundle();

  jobStatuses.set(jobId, {
    jobId,
    status: 'PROCESSING',
    progress: 10,
    stage: 'Đang chuẩn bị khung hình video...',
  });
  await postCallback(callbackUrl, {
    jobId,
    status: 'PROCESSING',
    progress: 10,
    stage: 'Đang dựng danh sách phân cảnh...',
  });

  const selected = await selectComposition({
    serveUrl,
    id: composition,
    inputProps,
    timeoutInMilliseconds: config.frameTimeoutMs,
  });

  fs.mkdirSync(config.outputDir, { recursive: true });
  const fileName = `${jobId}.mp4`;
  const outputLocation = path.join(config.outputDir, fileName);

  // Compositions are laid out on a 1920x1080 canvas. Other resolutions keep
  // that canvas and scale the output, so a 1440p or 4K render has exactly the
  // same layout as the preview instead of a stretched or cropped one.
  const scale = width && width !== selected.width ? width / selected.width : 1;

  await renderMedia({
    serveUrl,
    composition: {
      ...selected,
      fps: fps ?? selected.fps,
    },
    scale,
    codec: 'h264',
    imageFormat: config.quality.imageFormat,
    crf: config.quality.crf,
    pixelFormat: 'yuv420p',
    outputLocation,
    inputProps,
    concurrency: config.frameConcurrency,
    timeoutInMilliseconds: config.frameTimeoutMs,
    onProgress: ({ progress }) => {
      const percent = Math.min(95, Math.round(10 + progress * 85));
      jobStatuses.set(jobId, {
        jobId,
        status: 'RENDERING',
        progress: percent,
        stage: `Đang kết xuất khung hình (${percent}%)...`,
      });
      void reportProgress(percent, `Đang kết xuất khung hình (${percent}%)...`);
    },
  });

  jobStatuses.set(jobId, {
    jobId,
    status: 'PROCESSING',
    progress: 96,
    stage: 'Đang lưu trữ video vào kho lưu trữ (MinIO / Local)...',
  });
  await postCallback(callbackUrl, {
    jobId,
    status: 'PROCESSING',
    progress: 96,
    stage: 'Đang tải video lên kho lưu trữ...',
  });

  // Read before storing: the local copy may be removed once MinIO holds the clip.
  const file = await describeClip(outputLocation);
  const stored = await storeVideo(outputLocation, fileName);

  jobStatuses.set(jobId, {
    jobId,
    status: 'COMPLETED',
    progress: 100,
    stage: 'Hoàn tất kết xuất video MP4!',
    videoUrl: stored.url,
    errorMessage: null,
  });

  await postCallback(callbackUrl, {
    jobId,
    status: 'COMPLETED',
    progress: 100,
    stage: 'Hoàn tất',
    videoUrl: stored.url,
    captionSync,
    file,
  });

  console.log(`[render] job ${jobId} finished -> ${stored.storage}: ${stored.url}`);
  return stored.url;
};

/** Reports a failure so the API can move the project out of RENDERING. */
export const reportFailure = async (request: RenderRequest, error: unknown): Promise<void> => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[render] job ${request.jobId} failed:`, error);

  jobStatuses.set(request.jobId, {
    jobId: request.jobId,
    status: 'FAILED',
    progress: 0,
    stage: 'Kết xuất thất bại',
    videoUrl: null,
    errorMessage: message,
  });

  await postCallback(request.callbackUrl, {
    jobId: request.jobId,
    status: 'FAILED',
    stage: 'Kết xuất thất bại',
    errorMessage: message,
  });
};
