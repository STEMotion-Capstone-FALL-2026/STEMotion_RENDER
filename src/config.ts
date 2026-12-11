import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

export function validateTtsProvider(provider: string = config.tts?.provider ?? process.env.TTS_PROVIDER ?? 'fpt'): void {
  const p = String(provider).trim().toLowerCase();
  if (p === 'free') {
    throw new Error('free provider removed, use fpt|google|vbee|none');
  }
}

const num = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const config = {
  port: num(process.env.PORT, 4000),

  /**
   * Interface to listen on. Unset listens on every interface (IPv4 and IPv6),
   * so Docker, a LAN client or a Cloudflare tunnel can all reach the worker.
   */
  host: process.env.HOST || undefined,

  /** Shared secret the API sends as X-Api-Key. Empty rejects compute requests. */
  apiKey: process.env.RENDER_SERVICE_KEY ?? '',

  /**
   * The front end owns the Remotion compositions; this service bundles that
   * same entry so a rendered clip matches what the Player previewed.
   */
  remotionEntry:
    process.env.REMOTION_ENTRY ??
    path.join(repoRoot, 'STEMotion_FE', 'src', 'remotion', 'index.ts'),

  /** Resolves the "@/..." alias used inside the front-end sources. */
  remotionSrcRoot:
    process.env.REMOTION_SRC_ROOT ?? path.join(repoRoot, 'STEMotion_FE', 'src'),

  /** Where finished MP4 files land, served back over /videos. */
  outputDir: process.env.OUTPUT_DIR ?? path.join(repoRoot, 'STEMotion_RENDER', 'output'),

  /** Public base URL for finished files, handed back to the API. */
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? `http://localhost:${num(process.env.PORT, 4000)}/videos`,

  /** Where the composition fetches narration from during a render. */
  audioBaseUrl: process.env.AUDIO_BASE_URL ?? `http://localhost:${num(process.env.PORT, 4000)}/audio`,

  redis: {
    /**
     * BullMQ is the production queue per the project proposal. Without a Redis
     * instance the service falls back to an in-process queue so the pipeline
     * can still be demonstrated end to end on one machine.
     */
    enabled: (process.env.USE_REDIS ?? 'false').toLowerCase() === 'true',
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: num(process.env.REDIS_PORT, 6379),
  },

  /** How many clips may render at once. Each one drives a headless Chromium. */
  concurrency: num(process.env.RENDER_CONCURRENCY, 1),

  /**
   * Output quality. Flat graphics have hard edges and large gradients, which
   * Remotion's defaults (JPEG frames at quality 80, default CRF) blur and band.
   * PNG frames are lossless; CRF 16 keeps edges crisp at roughly 8-12 Mbps.
   */
  quality: {
    imageFormat: (process.env.RENDER_IMAGE_FORMAT === 'jpeg' ? 'jpeg' : 'png') as 'png' | 'jpeg',
    crf: num(process.env.RENDER_CRF, 16),
  },

  /**
   * Browser tabs rendering frames of one clip in parallel. Empty lets Remotion
   * choose (half the CPU cores), which is several times faster than one tab.
   */
  frameConcurrency: process.env.RENDER_FRAME_CONCURRENCY
    ? num(process.env.RENDER_FRAME_CONCURRENCY, 1)
    : null,

  /**
   * How long one frame may take before Remotion gives up on it (its delayRender timeout).
   * Remotion's default is 30 s; on a home laptop rendering on the CPU with several tabs while
   * Whisper aligns captions, a heavy frame went past that and the whole job failed.
   */
  frameTimeoutMs: num(process.env.RENDER_FRAME_TIMEOUT_MS, 120_000),

  /**
   * MinIO / S3 object storage, the store of record for finished clips when enabled. Either way
   * clips are served from this worker's /videos route, so MinIO need not be public.
   * MINIO_DELETE_LOCAL=true removes the local render once MinIO holds it at the same size.
   */
  storage: {
    enabled: (process.env.USE_MINIO ?? 'false').toLowerCase() === 'true',
    endPoint: process.env.MINIO_ENDPOINT ?? '127.0.0.1',
    port: num(process.env.MINIO_PORT, 9000),
    useSSL: (process.env.MINIO_USE_SSL ?? 'false').toLowerCase() === 'true',
    accessKey: process.env.MINIO_ACCESS_KEY ?? 'stemotion',
    secretKey: process.env.MINIO_SECRET_KEY ?? 'stemotion123',
    bucket: process.env.MINIO_BUCKET ?? 'stemotion-clips',
    region: process.env.MINIO_REGION ?? 'us-east-1',
    deleteLocalAfterUpload:
      (process.env.MINIO_DELETE_LOCAL ?? 'false').toLowerCase() === 'true',
  },

  /**
   * Vietnamese narration. Enabled FPT fails the job on synthesis errors; it
   * never silently swaps provider or invents timing.
   */
  tts: {
    enabled: (process.env.USE_TTS ?? 'false').toLowerCase() === 'true',
    /** Explicit provider; unknown names fail instead of falling back to free TTS. */
    provider: (process.env.TTS_PROVIDER ?? 'fpt') as 'fpt' | 'google' | 'vbee',
    apiKey: process.env.TTS_API_KEY ?? '',
    /** FPT voice id (banmai, lannhi, leminh...) or a Google voice name. */
    voice: process.env.TTS_VOICE ?? 'banmai',
    speed: Number(process.env.TTS_SPEED ?? '0') || 0,
  },

  vbee: {
    appId: process.env.VBEE_APP_ID ?? '',
    accessToken: process.env.VBEE_ACCESS_TOKEN ?? '',
    voice: process.env.VBEE_VOICE_CODE ?? '',
    speed: num(process.env.VBEE_SPEED, 1),
    webhookUrl: process.env.VBEE_WEBHOOK_URL ?? '',
    paidRequestsEnabled: process.env.VBEE_PAID_REQUESTS_ENABLED === 'true',
    cacheDir: process.env.VBEE_CACHE_DIR || path.join(repoRoot, 'STEMotion_RENDER', 'output', 'tts-cache'),
    // vbee.vn short links redirect to signed URLs in Vbee's S3 buckets (vbee-studio-tmp, vbee-studio2-3, ...).
    audioHosts: (process.env.VBEE_AUDIO_HOSTS ?? 'vbee.vn,api.vbee.vn,vbee*.s3.ap-southeast-1.amazonaws.com')
      .split(',').map(host => host.trim()).filter(Boolean),
  },

  /**
   * Whisper forced alignment for word-timed captions (ai-service
   * /transcribe/align, or the API's /api/v1/ai/internal/transcribe/align).
   * Empty URL or key turns captions off; a render never fails because of them.
   */
  alignment: {
    url: process.env.ALIGNMENT_URL ?? '',
    /** X-AI-Api-Key for ai-service directly, X-AI-Alignment-Key through the API. */
    header: process.env.ALIGNMENT_HEADER || 'X-AI-Api-Key',
    key: process.env.ALIGNMENT_KEY ?? '',
    language: process.env.ALIGNMENT_LANGUAGE || 'vi',
    timeoutMs: num(process.env.ALIGNMENT_TIMEOUT_MS, 120_000),
  },

  /** Fallback when the API does not send its own callback URL. */
  defaultCallbackUrl:
    process.env.API_CALLBACK_URL ?? 'http://localhost:8080/api/v1/render/callback',
};
