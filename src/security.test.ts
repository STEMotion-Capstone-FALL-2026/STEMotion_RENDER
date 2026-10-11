import test from 'node:test';
import assert from 'node:assert/strict';
import { apiKeyGuard, validateRenderEnvelope } from './security.js';

test('compute requests fail closed with missing/wrong keys', () => {
  for (const [expected, supplied, status] of [['', '', 503], ['shared-secret', '', 401], ['shared-secret', 'wrong', 401]] as const) {
    let result = 0;
    const req = { header: () => supplied };
    const res = { status: (code: number) => { result = code; return res; }, json: () => undefined };
    apiKeyGuard(expected)(req as any, res as any, () => assert.fail('Must reject'));
    assert.equal(result, status);
  }
  let accepted = false;
  apiKeyGuard('shared-secret')({ header: () => 'shared-secret' } as any, {} as any, () => { accepted = true; });
  assert.equal(accepted, true);
});

test('BE-shaped render request accepts only fixed callback and safe filenames', () => {
  const callback = 'https://stemotion-be.onrender.com/api/v1/render/callback';
  const valid = { jobId: 'safe-uuid', composition: 'FullSTEMVideo', inputProps: { script: { scenes: [{}] } }, callbackUrl: callback, fps: 30 };
  assert.equal(validateRenderEnvelope(valid, callback), null);
  for (const invalid of [
    { ...valid, jobId: '../escape' },
    { ...valid, callbackUrl: 'http://169.254.169.254/' },
    { ...valid, composition: 'Unknown' },
    { ...valid, fps: 1 },
    { ...valid, fps: 60 },
    { ...valid, width: 1280, height: 1080 },
    { ...valid, width: 3840, height: 2160 },
    { ...valid, inputProps: {script: {fps:60,scenes:[{}]}} },
    { ...valid, ttsVoice: '../escape' },
    { ...valid, inputProps: { scenes: [{}] } },
  ]) assert.notEqual(validateRenderEnvelope(invalid, callback), null);
});
