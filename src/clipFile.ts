import fs from 'node:fs';
import path from 'node:path';
import { RenderInternals } from '@remotion/renderer';

/** A finished MP4 as people will see it: every figure is read from the file, not from the request. */
export interface ClipFile {
  name: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  durationSec: number | null;
}

const positive = (value: number): number | null => (Number.isFinite(value) && value > 0 ? value : null);

/** Never fails a finished render: when the MP4 cannot be probed, only its name and size are reported. */
export const describeClip = async (localPath: string): Promise<ClipFile> => {
  const file: ClipFile = {
    name: path.basename(localPath),
    sizeBytes: fs.statSync(localPath).size,
    width: null,
    height: null,
    fps: null,
    durationSec: null,
  };
  try {
    // ffprobe ships with Remotion. Its own getVideoMetadata() never returns for a damaged file.
    const probe = await RenderInternals.callFf({
      bin: 'ffprobe',
      args: ['-v', 'error', '-select_streams', 'v:0', '-of', 'json',
        '-show_entries', 'stream=width,height,r_frame_rate:format=duration', localPath],
      indent: false,
      logLevel: 'error',
      binariesDirectory: null,
      cancelSignal: undefined,
      options: { timeout: 20_000 },
    });
    const { streams, format } = JSON.parse(probe.stdout);
    const [frames, seconds] = String(streams[0].r_frame_rate).split('/').map(Number);
    return {
      ...file,
      width: positive(streams[0].width),
      height: positive(streams[0].height),
      fps: positive(frames / (seconds || 1)),
      durationSec: positive(Number(format.duration)),
    };
  } catch (err: any) {
    console.warn(`[render] could not read the details of ${file.name}: ${err?.shortMessage ?? err?.message ?? err}`);
    return file;
  }
};
