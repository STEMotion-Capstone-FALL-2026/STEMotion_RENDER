/** Keep camera/scene timing synchronized with decoded narration plus a short pause. */
export function applyNarrationTiming(scene:{durationInFrames:number;visualPlan?:{duration_sec:number}},seconds:number,fps:number,pause=.6):void {
 if(!Number.isFinite(seconds)||seconds<=0||!Number.isFinite(fps)||fps<=0||!Number.isFinite(pause)||pause<0)throw new Error('Invalid narration timing');
 scene.durationInFrames=Math.ceil((seconds+pause)*fps);
 if(scene.visualPlan)scene.visualPlan.duration_sec=scene.durationInFrames/fps;
}

/** Seconds of silence after the voice, and the shortest scene a narrated scene may be. */
export const NARRATION_PAUSE_SEC = 0.6;
export const MIN_NARRATED_SCENE_SEC = 2.5;

/**
 * Frames a scene needs to hold its narration: the measured speech, a short pause, and never
 * under 2.5 s. `/sync-durations` sets scenes to exactly this, so a synced composition and its
 * render agree to the frame.
 */
export function narrationFrames(speechSec: number, fps: number): number {
  if (!Number.isFinite(speechSec) || speechSec < 0 || !Number.isFinite(fps) || fps <= 0) {
    throw new Error('Invalid narration timing');
  }
  return Math.ceil(Math.max(MIN_NARRATED_SCENE_SEC, speechSec + NARRATION_PAUSE_SEC) * fps);
}

/**
 * At render time: the composition's length is what the producer edited and the reviewer
 * approved on the web player, and what pre-publish QA measured, so it is kept. A scene grows
 * only when its voice no longer fits (narration re-synthesised longer than when it was synced).
 */
export function fitSceneToNarration(
  scene: { durationInFrames?: number; visualPlan?: { duration_sec: number } },
  speechSec: number,
  fps: number
): void {
  const needed = narrationFrames(speechSec, fps);
  const current = Number(scene.durationInFrames);
  scene.durationInFrames = Number.isFinite(current) && current > 0 ? Math.max(Math.round(current), needed) : needed;
  if (scene.visualPlan) scene.visualPlan.duration_sec = scene.durationInFrames / fps;
}
