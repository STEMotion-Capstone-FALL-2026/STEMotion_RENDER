import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { apiKeyGuard, validateRenderEnvelope } from './security.js';
import cors from 'cors';
import { config, validateTtsProvider } from './config.js';
import { createQueue, type RenderQueue } from './queue.js';
import type { RenderRequest } from './types.js';
import { synthesizeSingleText, narrationCacheKey } from './tts.js';
import {measureAudio} from './fptNarration.js';
import {narrationFrames} from './narrationTiming.js';
import getMP3Duration from 'get-mp3-duration';
import { alignCaptions, alignmentConfigured, type CaptionSync } from './captions.js';
import { attachmentStore, videoStore } from './storage.js';
import { attachmentType, isAttachmentKey, MAX_ATTACHMENT_BYTES } from './attachments.js';
import { parseByteRange } from './byteRange.js';

validateTtsProvider(config.tts.provider);

const app = express();
app.use(cors());

// Vbee requires a public webhook. Notifications are acknowledgements only;
// the authenticated GET request in vbeeNarration is the sole source of synthesis results.
app.post('/tts/vbee/notify', express.json({limit:'4kb'}), (_req, res) => res.status(204).end());
app.use(express.json({ limit: '50mb' }));

let queue: RenderQueue;

export interface JobStatusRecord {
  jobId: string;
  status: 'QUEUED' | 'PROCESSING' | 'RENDERING' | 'COMPLETED' | 'FAILED';
  progress: number;
  stage: string;
  videoUrl?: string | null;
  errorMessage?: string | null;
}

export const jobStatuses = new Map<string, JobStatusRecord>();

const requireApiKey = apiKeyGuard(config.apiKey);

app.get('/health', (_req, res) => {
  res.json({
    status: 'UP',
    queue: queue?.driver ?? 'starting',
    remotionEntry: config.remotionEntry,
    videoStorage: videoStore.mode,
  });
});

/** Tra cứu tiến độ render. The API is told by callbacks; this is for operators, so it needs the key. */
app.get('/render-status/:jobId', requireApiKey, (req, res) => {
  const jobId = req.params.jobId;
  const statusObj = jobStatuses.get(jobId);
  if (!statusObj) {
    return res.status(404).json({ error: 'Job not found' });
  }
  return res.json(statusObj);
});

/** Tra cứu video đã render sẵn cho một script: GET /videos/for-script/:scriptId (lists files, so keyed) */
app.get('/videos/for-script/:scriptId', requireApiKey, async (req, res) => {
  const scriptId = req.params.scriptId;
  if (!scriptId) return res.status(400).json({ error: 'Missing scriptId' });

  try {
    const matching = await videoStore.list(`stem_${scriptId}`);
    if (matching.length > 0) {
      return res.json({ exists: true, video: matching[0], allVideos: matching });
    }
    return res.json({ exists: false });
  } catch (err: any) {
    console.error(`[server] listing clips of ${scriptId} failed: ${err?.message}`);
    return res.status(500).json({ error: 'Error listing videos' });
  }
});

/** Finished clips, streamed from MinIO (or the local folder) with Range and download support. */
app.get('/videos/:filename', async (req, res) => {
  const filename = path.basename(req.params.filename);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Disposition');

  let video;
  try {
    video = await videoStore.find(filename);
  } catch (err: any) {
    console.error(`[server] could not read ${filename} from storage: ${err?.message}`);
    return res.status(503).json({ error: 'Video storage unavailable' });
  }
  if (!video) {
    return res.status(404).json({ error: 'Video not found' });
  }

  const totalSize = video.size;
  const range = parseByteRange(req.headers.range, totalSize);
  if (range === 'unsatisfiable') {
    res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
    return res.end();
  }

  if (range) {
    res.writeHead(206, {
      'Content-Range': `bytes ${range.start}-${range.end}/${totalSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': range.end - range.start + 1,
      'Content-Type': 'video/mp4',
    });
  } else {
    const isDownload = req.query.download === '1';
    const customFileName = (req.query.filename as string) || filename;
    res.writeHead(200, {
      'Content-Length': totalSize,
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': isDownload
        ? `attachment; filename="video.mp4"; filename*=UTF-8''${encodeURIComponent(customFileName)}`
        : `inline; filename="${filename}"`,
    });
  }
  if (req.method === 'HEAD' || totalSize === 0) {
    return res.end();
  }

  try {
    const stream = await video.open(range ? range.start : 0, range ? range.end : totalSize - 1);
    req.on('close', () => stream.destroy());
    stream.on('error', (err) => {
      console.error(`[server] streaming ${filename} failed: ${err?.message}`);
      res.destroy();
    });
    return stream.pipe(res);
  } catch (err: any) {
    console.error(`[server] could not open ${filename}: ${err?.message}`);
    return res.destroy();
  }
});

/**
 * BR-NEW-E: a withdrawn clip is moved out of what is served, so an LMS embed pasted elsewhere
 * stops playing it. It is kept (moved, not deleted) under quarantine/, in the output folder and in
 * MinIO, which no route serves. Idempotent: a file already quarantined answers 200 again.
 */
const VIDEO_FILE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}\.mp4$/;
app.post('/videos/:filename/quarantine', requireApiKey, async (req, res) => {
  const filename = req.params.filename;
  if (!VIDEO_FILE.test(filename) || filename !== path.basename(filename)) {
    return res.status(400).json({ error: 'Invalid video file name' });
  }
  try {
    const result = await videoStore.quarantine(filename);
    if (result === 'NOT_FOUND') {
      return res.status(404).json({ error: 'Video not found', filename });
    }
    if (result === 'QUARANTINED') console.log(`[server] quarantined ${filename}`);
    return res.json({ filename, status: result });
  } catch (err: any) {
    console.error(`[server] quarantine of ${filename} failed: ${err?.message}`);
    return res.status(500).json({ error: 'Could not quarantine the video' });
  }
});

/** Files attached to review comments. Only the API calls these, with the worker key. */
const attachmentKey: express.RequestHandler = (req, res, next) =>
  isAttachmentKey(req.params.key) ? next() : res.status(400).json({ error: 'Invalid attachment key' });

app.put('/attachments/:key', requireApiKey, attachmentKey, express.raw({ type: () => true, limit: MAX_ATTACHMENT_BYTES }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Empty file' });
    try {
      await attachmentStore.save(req.params.key, req.body);
      return res.status(201).json({ key: req.params.key, size: req.body.length });
    } catch (err: any) {
      console.error(`[server] storing attachment ${req.params.key} failed: ${err?.message}`);
      return res.status(500).json({ error: 'Could not store the file' });
    }
  });

app.get('/attachments/:key', requireApiKey, attachmentKey, async (req, res) => {
  try {
    const file = await attachmentStore.open(req.params.key);
    if (!file) return res.status(404).json({ error: 'Attachment not found' });
    res.writeHead(200, { 'Content-Length': file.size, 'Content-Type': attachmentType(req.params.key) });
    req.on('close', () => file.stream.destroy());
    file.stream.on('error', () => res.destroy());
    return file.stream.pipe(res);
  } catch (err: any) {
    console.error(`[server] reading attachment ${req.params.key} failed: ${err?.message}`);
    return res.status(503).json({ error: 'File storage unavailable' });
  }
});

app.delete('/attachments/:key', requireApiKey, attachmentKey, async (req, res) => {
  try {
    await attachmentStore.remove(req.params.key);
    return res.status(204).end();
  } catch (err: any) {
    console.error(`[server] removing attachment ${req.params.key} failed: ${err?.message}`);
    return res.status(503).json({ error: 'File storage unavailable' });
  }
});

/** Narration clips */
app.use('/audio', express.static(path.join(config.outputDir, 'audio')));
app.use('/images', express.static(path.join(config.outputDir, 'images')));

/** Nghe thử giọng đọc AI TTS: GET /tts-preview?text=... (hỗ trợ cache & range streaming) */
app.get('/tts-preview', requireApiKey, async (req, res) => {
  const text = ((req.query.text as string) || '').trim();
  if (!text) {
    return res.status(400).json({ error: 'Missing text parameter' });
  }

  try {
    const cacheDir = path.join(config.outputDir, 'audio', 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });

    const hash = narrationCacheKey(text);
    const cachedFilePath = path.join(cacheDir, `tts_${hash}.mp3`);

    if (!fs.existsSync(cachedFilePath)) {
      const { durationSec } = await synthesizeSingleText(text, cachedFilePath);
      if (durationSec === null) {
        return res.status(500).json({ error: 'Failed to synthesize TTS' });
      }
    }

    const stat = fs.statSync(cachedFilePath);
    const totalSize = stat.size;
    const range = req.headers.range;

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=86400');

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;
      const chunksize = (end - start) + 1;

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Content-Length': chunksize,
      });

      if (req.method === 'HEAD') {
        return res.end();
      }
      const stream = fs.createReadStream(cachedFilePath, { start, end });
      req.on('close', () => stream.destroy());
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
      });
      return stream.pipe(res);
    } else {
      res.writeHead(200, { 'Content-Length': totalSize });
      if (req.method === 'HEAD') {
        return res.end();
      }
      const stream = fs.createReadStream(cachedFilePath);
      req.on('close', () => stream.destroy());
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
      });
      return stream.pipe(res);
    }
  } catch (err: any) {
    console.warn('[server] TTS Preview error:', err?.message);
    if (!res.headersSent) {
      return res.status(500).json({ error: err?.message || 'TTS Error' });
    }
  }
});

/** Đồng bộ nhanh thời lượng script theo AI TTS: POST /sync-durations */
app.post('/sync-durations', requireApiKey, async (req, res) => {
  try {
    const script = req.body?.script;
    const fps = req.body?.fps || 30;
    if (!script || !Array.isArray(script.scenes)) {
      return res.status(400).json({ error: 'Missing or invalid script.scenes' });
    }

    const cacheDir = path.join(config.outputDir, 'audio', 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const segments: { sceneId: string; audioPath: string; durationSec: number }[] = [];

    for (const sc of script.scenes) {
      if (sc.narration && sc.narration.trim()) {
          const text = sc.narration.trim();
          const hash = narrationCacheKey(text);
          const cachedFilePath = path.join(cacheDir, `tts_${hash}.mp3`);
          if (!fs.existsSync(cachedFilePath)) {
            const audio = await synthesizeSingleText(text, cachedFilePath);
            if (audio.durationSec == null) throw new Error('TTS did not produce measured audio');
          }
          if (fs.existsSync(cachedFilePath)) {
            const speechSec = await measureAudio(cachedFilePath);
            sc.durationInFrames = narrationFrames(speechSec, fps);
            segments.push({ sceneId: sc.id, audioPath: cachedFilePath, durationSec: speechSec });
          } else {
            throw new Error('TTS did not produce an audio file');
          }
      }
    }

    // Word timings for the studio's caption preview; the render aligns its own audio again.
    let captionSync: CaptionSync | null = null;
    if (alignmentConfigured() && segments.length > 0) {
      captionSync = await alignCaptions(script.scenes, segments, fps);
    }

    const totalFrames = script.scenes.reduce((sum: number, s: any) => sum + (s.durationInFrames || 150), 0);
    script.totalDurationSeconds = Math.round(totalFrames / fps);

    return res.json({ script, captionSync, success: true });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Sync Error' });
  }
});

app.post('/render', requireApiKey, async (req, res) => {
  const body = req.body as Partial<RenderRequest>;

  const validationError = validateRenderEnvelope(body, config.defaultCallbackUrl);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const request: RenderRequest = {
    jobId: body.jobId!,
    composition: body.composition!,
    inputProps: body.inputProps!,
    width: body.width ?? 1920,
    height: body.height ?? 1080,
    fps: body.fps ?? 30,
    ttsVoice: body.ttsVoice,
    callbackUrl: body.callbackUrl,
  };

  // Khởi tạo trạng thái ban đầu cho Client polling
  jobStatuses.set(request.jobId, {
    jobId: request.jobId,
    status: 'QUEUED',
    progress: 0,
    stage: 'Đang xếp hàng kết xuất...',
    videoUrl: null,
    errorMessage: null,
  });

  try {
    const result = await queue.enqueue(request);
    console.log(`[server] queued job ${result.jobId} (${request.composition})`);
    return res.status(202).json({
      jobId: result.jobId,
      status: 'QUEUED',
      estimatedSeconds: result.estimatedSeconds,
    });
  } catch (error) {
    console.error('[server] could not queue job:', error);
    jobStatuses.set(request.jobId, {
      jobId: request.jobId,
      status: 'FAILED',
      progress: 0,
      stage: 'Lỗi xếp hàng render',
      errorMessage: error instanceof Error ? error.message : 'Could not queue the render job',
    });
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Could not queue the render job',
    });
  }
});

app.delete('/render/:jobId', requireApiKey, async (req, res) => {
  const removed = await queue.cancel(req.params.jobId);
  jobStatuses.delete(req.params.jobId);
  return res.status(removed ? 204 : 404).send();
});

// Tailwind reads tailwind.config.ts and its content globs from the working
// directory, so the worker runs from the front-end folder, as the Docker image
// does. Every other path the service uses is absolute. Without this a worker
// started from this folder renders clips without their Tailwind styles.
const frontEndRoot = path.dirname(config.remotionSrcRoot);
if (fs.existsSync(path.join(frontEndRoot, 'tailwind.config.ts')) && path.resolve(process.cwd()) !== path.resolve(frontEndRoot)) {
  process.chdir(frontEndRoot);
}

const onListening = async () => {
  queue = await createQueue();
  const address = server.address();
  const where = typeof address === 'object' && address ? `${address.address}:${address.port}` : String(address);
  console.log(`[server] STEMotion render service listening on ${where} (http://localhost:${config.port})`);
  console.log(`[server] compositions from ${config.remotionEntry}`);
  console.log(`[server] output to ${config.outputDir}`);
  console.log(`[server] finished clips linked as ${config.publicBaseUrl}/<file>.mp4`);
};
const server = config.host
  ? app.listen(config.port, config.host, onListening)
  : app.listen(config.port, onListening);

const shutdown = async () => {
  console.log('[server] shutting down...');
  server.close();
  await queue?.close();
  process.exit(0);
};

process.on('uncaughtException', (err) => {
  console.error('[server] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[server] Unhandled Rejection:', reason);
});

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
