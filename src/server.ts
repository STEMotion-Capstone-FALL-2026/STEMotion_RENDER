import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { config } from './config.js';
import { createQueue, type RenderQueue } from './queue.js';
import type { RenderRequest } from './types.js';

const app = express();
app.use(express.json({ limit: '5mb' }));

let queue: RenderQueue;

/**
 * Guards the render endpoints with the shared key the Spring API sends.
 * An empty configured key disables the check for local development.
 */
const requireApiKey = (req: Request, res: Response, next: NextFunction) => {
  if (!config.apiKey) {
    return next();
  }
  if (req.header('X-Api-Key') !== config.apiKey) {
    return res.status(401).json({ error: 'Invalid or missing X-Api-Key' });
  }
  return next();
};

app.get('/health', (_req, res) => {
  res.json({
    status: 'UP',
    queue: queue?.driver ?? 'starting',
    remotionEntry: config.remotionEntry,
  });
});

/** Finished clips are served from here; the URL is handed back to the API. */
app.use('/videos', express.static(config.outputDir));

/** Narration clips, referenced by the composition through inputProps. */
app.use('/audio', express.static(path.join(config.outputDir, 'audio')));

app.post('/render', requireApiKey, async (req, res) => {
  const body = req.body as Partial<RenderRequest>;

  if (!body.jobId || !body.composition || !body.inputProps) {
    return res.status(400).json({ error: 'jobId, composition and inputProps are required' });
  }

  const request: RenderRequest = {
    jobId: body.jobId,
    composition: body.composition,
    inputProps: body.inputProps,
    width: body.width ?? 1920,
    height: body.height ?? 1080,
    fps: body.fps ?? 30,
    ttsVoice: body.ttsVoice,
    callbackUrl: body.callbackUrl,
  };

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
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Could not queue the render job',
    });
  }
});

app.delete('/render/:jobId', requireApiKey, async (req, res) => {
  const removed = await queue.cancel(req.params.jobId);
  return res.status(removed ? 204 : 404).send();
});

const server = app.listen(config.port, async () => {
  queue = await createQueue();
  console.log(`[server] STEMotion render service on http://localhost:${config.port}`);
  console.log(`[server] compositions from ${config.remotionEntry}`);
  console.log(`[server] output to ${config.outputDir}`);
});

const shutdown = async () => {
  console.log('[server] shutting down...');
  server.close();
  await queue?.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
