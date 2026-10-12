import { config } from './config.js';
import type { RenderCallback } from './types.js';

/**
 * Pushes progress to the Spring API.
 *
 * A failed callback must never fail the render itself: the clip is still being
 * produced and the API can recover the final state by polling. Errors are
 * logged and swallowed.
 */
export const postCallback = async (url: string | undefined, payload: RenderCallback): Promise<void> => {
  const target = url ?? config.defaultCallbackUrl;
  if (!config.apiKey || target !== config.defaultCallbackUrl) {
    throw new Error('Callback key or configured destination is invalid');
  }
  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': config.apiKey || 'stemotion_render_secret_key_2026',
        'X-Render-Api-Key': config.apiKey || 'stemotion_render_secret_key_2026',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      console.warn(`[callback] ${target} responded ${response.status} for job ${payload.jobId}`);
    }
  } catch (error) {
    console.warn(`[callback] could not reach ${target} for job ${payload.jobId}:`, error);
  }
};

/** Throttles progress callbacks so a render does not flood the API. */
export const createProgressReporter = (jobId: string, callbackUrl?: string) => {
  let lastSent = -1;

  return async (progress: number, stage: string): Promise<void> => {
    const percent = Math.max(0, Math.min(100, Math.round(progress)));
    // Only report every 5 points; the FE polls anyway.
    if (percent < 100 && percent - lastSent < 5) {
      return;
    }
    lastSent = percent;
    await postCallback(callbackUrl, {
      jobId,
      status: 'PROCESSING',
      progress: percent,
      stage,
    });
  };
};
