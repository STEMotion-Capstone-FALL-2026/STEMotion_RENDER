# Dependency remediation — 10 October 2026

Applied npm audit fix within existing semver ranges and pinned the former free TTS
Axios dependency to 0.33.0 instead of its vulnerable 0.21.x branch. Kept Remotion
4.0.526 and did not apply the audit's suggested TTS/MinIO downgrades.

TypeScript build and worker security tests pass. Before: 30 affected package
nodes, 0 critical and 8 high. After: 29 affected nodes, 0 critical and 6 high.
Transitive effects account for some of these counts; they are not a count of
independently exploitable defects. The unresolved braces/globbing/PostCSS chain,
MinIO parsing dependencies and other moderate findings need separate treatment.
This change does not establish that the worker is vulnerability-free or deployed.
