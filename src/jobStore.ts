/** The part of a BullMQ queue that enqueueing needs, so it can be tested without Redis. */
export interface JobStore<T> {
  getJob(jobId: string): Promise<{ getState(): Promise<string>; remove(): Promise<void> } | undefined>;
  add(name: string, data: T, opts: Record<string, unknown>): Promise<unknown>;
}

/**
 * Adds a render under the API's job id. The API retries a failed render with
 * the same id, and BullMQ silently ignores an add whose id it still holds,
 * failed jobs included (removeOnFail keeps them). So a finished or failed job
 * with that id is removed first; one still waiting or running is left alone,
 * which keeps a repeated request from rendering twice.
 */
export const addOrReplace = async <T>(store: JobStore<T>, jobId: string, data: T): Promise<'added' | 'already-queued'> => {
  const existing = await store.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === 'failed' || state === 'completed') {
      await existing.remove();
    } else if (state !== 'unknown') {
      return 'already-queued';
    }
  }
  await store.add('render', data, {
    jobId,
    // The API owns the retry policy, so the queue does not retry on its own.
    attempts: 1,
    removeOnComplete: 50,
    removeOnFail: 50,
  });
  return 'added';
};
