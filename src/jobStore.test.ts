import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addOrReplace, type JobStore } from './jobStore.js';

/** In-memory stand-in for the BullMQ queue, with BullMQ's dedupe by job id. */
const fakeStore = (initialState?: string) => {
  const jobs = new Map<string, { state: string; data: unknown }>();
  if (initialState) jobs.set('job-1', { state: initialState, data: 'old' });
  const removed: string[] = [];
  const store: JobStore<string> = {
    async getJob(id) {
      const job = jobs.get(id);
      if (!job) return undefined;
      return {
        getState: async () => job.state,
        remove: async () => { jobs.delete(id); removed.push(id); },
      };
    },
    async add(_name, data, opts) {
      const id = String(opts.jobId);
      if (jobs.has(id)) return jobs.get(id); // BullMQ ignores a duplicate id
      jobs.set(id, { state: 'waiting', data });
      return jobs.get(id);
    },
  };
  return { store, jobs, removed };
};

test('a retry after a failure replaces the failed job instead of being ignored', async () => {
  const { store, jobs, removed } = fakeStore('failed');
  assert.equal(await addOrReplace(store, 'job-1', 'new'), 'added');
  assert.deepEqual(removed, ['job-1']);
  assert.deepEqual(jobs.get('job-1'), { state: 'waiting', data: 'new' });
});

test('a finished job with the same id is replaced too', async () => {
  const { store, jobs } = fakeStore('completed');
  assert.equal(await addOrReplace(store, 'job-1', 'new'), 'added');
  assert.equal(jobs.get('job-1')?.data, 'new');
});

test('a job still waiting or running is not queued twice', async () => {
  for (const state of ['waiting', 'active', 'delayed']) {
    const { store, jobs, removed } = fakeStore(state);
    assert.equal(await addOrReplace(store, 'job-1', 'new'), 'already-queued');
    assert.deepEqual(removed, []);
    assert.equal(jobs.get('job-1')?.data, 'old');
  }
});

test('a new id is simply added', async () => {
  const { store, jobs } = fakeStore();
  assert.equal(await addOrReplace(store, 'job-1', 'new'), 'added');
  assert.equal(jobs.size, 1);
});
