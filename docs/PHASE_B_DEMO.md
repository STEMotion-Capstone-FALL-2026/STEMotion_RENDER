# Phase B narration tooling

See ../../STEMotion_FE/docs/VISUAL_PHASE_B.md for the acceptance report and sources.

- `scripts/render-phase-b.ts --video --edge --audio-offset-sec=-0.042666667`: explicit Edge demo with measured local AAC timestamp calibration (re-measure for another encoder).
- `scripts/demo-requirements.txt`: pinned Python tool, installed only into ignored .local-tools.
- `src/fptNarration.ts`: strict FPT synthesis and real ffprobe duration; no provider fallback.
- `src/narrationTiming.ts`: synchronize scene frames and visual plan seconds.
- `npm test`: ten tests, including real decoded audio normalization, per-job voice and Google key header/redaction.
- `--video` without `--edge` uses FPT explicitly and writes phase-b-fpt artifacts. The 2026-10-11 attempt failed HTTP 429; no narrated FPT MP4 produced.
- `--preview` writes a music-only 60s transition preview, not narrated acceptance evidence.
- User approved Edge for this task; narrated 60s demo is now delivered locally, FPT quota remains unresolved.
- Latest completed local demo report: ../../STEMotion_FE/docs/TRACK3_2026-10-11.md.

No key is committed or printed. No production deployment was performed.
