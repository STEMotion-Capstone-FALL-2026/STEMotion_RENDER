/** Keep camera/scene timing synchronized with decoded narration plus a short pause. */
export function applyNarrationTiming(scene:{durationInFrames:number;visualPlan?:{duration_sec:number}},seconds:number,fps:number,pause=.6):void {
 if(!Number.isFinite(seconds)||seconds<=0||!Number.isFinite(fps)||fps<=0||!Number.isFinite(pause)||pause<0)throw new Error('Invalid narration timing');
 scene.durationInFrames=Math.ceil((seconds+pause)*fps);
 if(scene.visualPlan)scene.visualPlan.duration_sec=scene.durationInFrames/fps;
}
