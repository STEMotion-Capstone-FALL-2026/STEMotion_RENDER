/**
 * The contract with the Spring API. These shapes mirror
 * RenderServiceClient.enqueue and RenderCallbackRequest on the Java side.
 */

export type RenderStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface RenderRequest {
  /** The API's own RenderJob id; echoed back on every callback. */
  jobId: string;
  /** Remotion composition id, normally "FullSTEMVideo". */
  composition: string;
  /** Props passed to the composition, e.g. { script: STEMScript }. */
  inputProps: Record<string, unknown>;
  width: number;
  height: number;
  fps: number;
  ttsVoice?: string;
  /** Where to push progress; falls back to config.defaultCallbackUrl. */
  callbackUrl?: string;
}

export interface RenderCallback {
  jobId: string;
  status: RenderStatus;
  progress?: number;
  stage?: string;
  videoUrl?: string;
  errorMessage?: string;
  /** Caption/audio sync summary, sent with COMPLETED for pre-publish QA. */
  captionSync?: import('./captions.js').CaptionSync;
  /** The finished MP4, sent with COMPLETED. */
  file?: import('./clipFile.js').ClipFile;
}
