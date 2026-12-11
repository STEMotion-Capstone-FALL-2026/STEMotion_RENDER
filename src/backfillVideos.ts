/**
 * One-off: uploads clips rendered before MinIO was enabled.
 *   docker exec stemotion-render npm run backfill:videos
 * Safe to run again: a clip MinIO already holds at the same size is skipped.
 */
import { videoStore } from './storage.js';

const report = await videoStore.backfill();
console.log(
  `[backfill] uploaded ${report.uploaded.length}, already stored ${report.alreadyStored.length}, ` +
    `local copies removed ${report.removedLocal.length}, failed ${report.failed.length}`
);
for (const name of report.failed) console.log(`[backfill] FAILED ${name}`);
process.exit(report.failed.length > 0 ? 1 : 0);
