import { config } from './config.js';
import { reportFailure, runRender } from './renderer.js';
import type { RenderRequest } from './types.js';
import { addOrReplace, type JobStore } from './jobStore.js';

export interface RenderQueue {
  readonly driver: 'bullmq' | 'in-process';
  enqueue(request: RenderRequest): Promise<{ jobId: string; estimatedSeconds: number }>;
  cancel(jobId: string): Promise<boolean>;
  close(): Promise<void>;
}

/** Rough guess so the producer sees a countdown; refined by real progress. */
const estimateSeconds = (request: RenderRequest): number => {
  const scenes = (request.inputProps?.script as { scenes?: unknown[] } | undefined)?.scenes;
  const sceneCount = Array.isArray(scenes) ? scenes.length : 6;
  return 30 + sceneCount * 8;
};

/**
 * BullMQ + Redis: the production path from the project proposal. Workers can be
 * scaled horizontally by running more instances against the same Redis.
 */
const createBullQueue = async (): Promise<RenderQueue> => {
  const { Queue, Worker } = await import('bullmq');
  const connection = { host: config.redis.host, port: config.redis.port };
  const queueName = 'stemotion-render';

  const queue = new Queue<RenderRequest>(queueName, { connection });

  const worker = new Worker<RenderRequest>(
    queueName,
    async (job) => runRender(job.data),
    { connection, concurrency: config.concurrency }
  );

  worker.on('failed', (job, error) => {
    if (job?.data) {
      void reportFailure(job.data, error);
    }
  });

  console.log(`[queue] BullMQ connected to redis://${connection.host}:${connection.port}`);

  return {
    driver: 'bullmq',
    async enqueue(request) {
      const outcome = await addOrReplace(queue as unknown as JobStore<RenderRequest>, request.jobId, request);
      if (outcome === 'already-queued') {
        console.log(`[queue] job ${request.jobId} is already waiting or running; not queued twice`);
      }
      return { jobId: request.jobId, estimatedSeconds: estimateSeconds(request) };
    },
    async cancel(jobId) {
      const job = await queue.getJob(jobId);
      if (!job) {
        return false;
      }
      await job.remove();
      return true;
    },
    async close() {
      await worker.close();
      await queue.close();
    },
  };
};

/**
 * Single-process fallback used when no Redis is available. Jobs run one after
 * another on a promise chain, which keeps the same ordering guarantees for a
 * demo without needing extra infrastructure.
 */
const createInProcessQueue = (): RenderQueue => {
  const pending = new Set<string>();
  let chain: Promise<unknown> = Promise.resolve();

  console.warn(
    '[queue] running the in-process queue (USE_REDIS=false). ' +
      'Set USE_REDIS=true with a Redis instance for the scalable worker pool.'
  );

  return {
    driver: 'in-process',
    async enqueue(request) {
      pending.add(request.jobId);
      chain = chain.then(async () => {
        if (!pending.has(request.jobId)) {
          console.log(`[queue] job ${request.jobId} was cancelled before it started`);
          return;
        }
        try {
          await runRender(request);
        } catch (error) {
          await reportFailure(request, error);
        } finally {
          pending.delete(request.jobId);
        }
      });
      return { jobId: request.jobId, estimatedSeconds: estimateSeconds(request) };
    },
    async cancel(jobId) {
      return pending.delete(jobId);
    },
    async close() {
      await chain;
    },
  };
};

export const createQueue = async (): Promise<RenderQueue> => {
  if (!config.redis.enabled) {
    return createInProcessQueue();
  }
  try {
    return await createBullQueue();
  } catch (error) {
    console.error('[queue] could not start BullMQ, falling back to in-process:', error);
    return createInProcessQueue();
  }
};
