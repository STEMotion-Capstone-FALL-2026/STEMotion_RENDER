import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { enableTailwind } from '@remotion/tailwind';
import { config } from './config.js';

let bundlePromise: Promise<string> | null = null;

/**
 * Bundles the front end's Remotion entry once and reuses the result.
 *
 * Bundling spawns a full webpack build and takes tens of seconds, so doing it
 * per job would dominate render time. The cache is cleared by restarting the
 * service, which is also what a template deploy does.
 */
export const getBundle = (): Promise<string> => {
  if (!bundlePromise) {
    bundlePromise = bundle({
      entryPoint: config.remotionEntry,
      onProgress: (percent) => {
        if (percent % 25 === 0) {
          console.log(`[bundler] ${percent}%`);
        }
      },
      webpackOverride: (webpackConfig) => {
        const withTailwind = enableTailwind(webpackConfig);
        return {
          ...withTailwind,
          resolve: {
            ...withTailwind.resolve,
            alias: {
              ...withTailwind.resolve?.alias,
              // The compositions import "@/types/stem"; mirror the Vite alias.
              '@': path.resolve(config.remotionSrcRoot),
            },
          },
        };
      },
    }).catch((error) => {
      // Let the next call retry instead of caching a failed build forever.
      bundlePromise = null;
      throw error;
    });
  }
  return bundlePromise;
};
