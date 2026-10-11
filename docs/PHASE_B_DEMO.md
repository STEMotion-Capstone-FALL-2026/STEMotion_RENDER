# Phase B narration tooling

See ../../STEMotion_FE/docs/VISUAL_PHASE_B.md for the acceptance report and sources.

- `scripts/render-phase-b.ts --video --edge`: explicit demo Edge provider.
- `scripts/demo-requirements.txt`: pinned Python tool, installed only into ignored .local-tools.
- `src/fptNarration.ts`: strict FPT synthesis and real ffprobe duration; no provider fallback.
- `src/narrationTiming.ts`: synchronize scene frames and visual plan seconds.
- `npm test`: seven tests, including real decoded audio normalization.

No key is committed or printed. No production deployment was performed.
