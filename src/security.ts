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
  if (![30, 60].includes(body.fps ?? 30)) return 'FPS must be 30 or 60';
  if (![1280, 1920].includes(body.width ?? 1920) || ![720, 1080].includes(body.height ?? 1080)) return 'Unsupported resolution';
  return null;
}
