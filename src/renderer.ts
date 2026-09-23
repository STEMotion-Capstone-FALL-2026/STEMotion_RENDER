import fs from 'node:fs';
import path from 'node:path';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { getBundle } from './bundler.js';
import { createProgressReporter, postCallback } from './callback.js';
import { config } from './config.js';
import { storeVideo } from './storage.js';
import { synthesizeNarration } from './tts.js';
import type { RenderRequest } from './types.js';

/**
 * Renders one clip to MP4 and reports progress back to the API.
 *
 * Bundling and composition selection happen before any frame is drawn, so the
 * first slice of progress is reported as setup rather than leaving the
 * producer staring at 0% while webpack runs.
 */
export const runRender = async (request: RenderRequest): Promise<string> => {
  const { jobId, composition, inputProps, width, height, fps, callbackUrl } = request;
  const reportProgress = createProgressReporter(jobId, callbackUrl);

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
    scenes.map((s: any) => ({ sceneId: s.id, text: s.narration ?? '' }))
  );
  if (narration.provider !== 'none') {
    await postCallback(callbackUrl, {
      jobId,
      status: 'PROCESSING',
      progress: 3,
      stage: `Đã tạo giọng đọc cho ${narration.segments.length} phân cảnh...`,
    });
  }

  // Hand each scene the URL of its narration so the composition can play it.
  if (narration.segments.length) {
    const bySceneId = new Map(narration.segments.map((seg) => [seg.sceneId, seg]));
    for (const scene of scenes) {
      const seg = bySceneId.get(scene.id);
      if (seg) {
        scene.narrationAudioUrl = `${config.audioBaseUrl}/${jobId}/${scene.id}.mp3`;
      }
    }
  }

  const serveUrl = await getBundle();

  await postCallback(callbackUrl, {
    jobId,
    status: 'PROCESSING',
    progress: 5,
    stage: 'Đang dựng danh sách phân cảnh...',
  });

  // durationInFrames comes from the scene list, so the composition metadata is
  // resolved with the same props the render will use.
  const selected = await selectComposition({
    serveUrl,
    id: composition,
    inputProps,
  });

  fs.mkdirSync(config.outputDir, { recursive: true });
  const fileName = `${jobId}.mp4`;
  const outputLocation = path.join(config.outputDir, fileName);

  await renderMedia({
    serveUrl,
    composition: {
      ...selected,
      width: width ?? selected.width,
      height: height ?? selected.height,
      fps: fps ?? selected.fps,
    },
    codec: 'h264',
    outputLocation,
    inputProps,
    concurrency: 1,
    onProgress: ({ progress }) => {
      // Remotion reports 0..1; reserve the first 10% for setup.
      void reportProgress(10 + progress * 85, 'Đang kết xuất khung hình...');
    },
  });

  await postCallback(callbackUrl, {
    jobId,
    status: 'PROCESSING',
    progress: 96,
    stage: 'Đang tải video lên kho lưu trữ...',
  });

  const stored = await storeVideo(outputLocation, fileName);

  await postCallback(callbackUrl, {
    jobId,
    status: 'COMPLETED',
    progress: 100,
    stage: 'Hoàn tất',
    videoUrl: stored.url,
  });

  console.log(`[render] job ${jobId} finished -> ${stored.storage}: ${stored.url}`);
  return stored.url;
};

/** Reports a failure so the API can move the project out of RENDERING. */
export const reportFailure = async (request: RenderRequest, error: unknown): Promise<void> => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[render] job ${request.jobId} failed:`, error);
  await postCallback(request.callbackUrl, {
    jobId: request.jobId,
    status: 'FAILED',
    stage: 'Kết xuất thất bại',
    errorMessage: message,
  });
};
