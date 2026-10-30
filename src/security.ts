import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Every operation that consumes worker resources requires the BE shared key. */
export function apiKeyGuard(expected: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!expected) return res.status(503).json({ error: 'Worker API key is not configured' });
    const supplied = req.header('X-Api-Key') ?? '';
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Invalid or missing X-Api-Key' });
    }
    return next();
  };
}

export function validateRenderEnvelope(body: any, callbackUrl: string): string | null {
  // IDs also become output filenames. Reject path separators and traversal.
  if (typeof body?.jobId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.jobId)) return 'Invalid jobId';
  if (body.composition !== 'FullSTEMVideo') return 'Unsupported composition';
  const scenes = body.inputProps?.script?.scenes;
  if (!Array.isArray(scenes)) return 'Invalid inputProps.script.scenes';
  if (scenes.length < 1 || scenes.length > 100) return 'Expected 1–100 scenes';
  if (body.callbackUrl && body.callbackUrl !== callbackUrl) return 'Callback URL must match API_CALLBACK_URL';
  if ((body.fps ?? 30) !== 30) return 'Output FPS must be 30';
  if ((body.width ?? 1920) !== 1920 || (body.height ?? 1080) !== 1080) return 'Output must be 1920x1080';
  if (body.inputProps.script.fps != null && body.inputProps.script.fps !== 30) return 'Script frames must use 30 FPS';
  if (body.ttsVoice != null && (typeof body.ttsVoice !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{1,127}$/.test(body.ttsVoice))) return 'Invalid TTS voice';
  return null;
}
