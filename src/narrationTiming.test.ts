import test from 'node:test';
import assert from 'node:assert/strict';
import { fitSceneToNarration, narrationFrames } from './narrationTiming.js';

test('a narrated scene needs its speech plus a pause, never under 2.5 s', () => {
  assert.equal(narrationFrames(7.123, 30), 232); // ceil(7.723 * 30)
  assert.equal(narrationFrames(1, 30), 75); // 2.5 s minimum
  assert.equal(narrationFrames(0, 30), 75);
  assert.throws(() => narrationFrames(NaN, 30));
  assert.throws(() => narrationFrames(3, 0));
});

test('the render keeps a composition scene the producer made longer than its voice', () => {
  // Reviewed and QA-measured at 10 s; the voice needs 7.723 s.
  const scene = { durationInFrames: 300, visualPlan: { duration_sec: 10 } };
  fitSceneToNarration(scene, 7.123, 30);
  assert.equal(scene.durationInFrames, 300);
  assert.equal(scene.visualPlan.duration_sec, 10);
});

test('the render lengthens a scene only when its voice no longer fits', () => {
  const scene = { durationInFrames: 150, visualPlan: { duration_sec: 5 } };
  fitSceneToNarration(scene, 7.123, 30);
  assert.equal(scene.durationInFrames, 232);
  assert.equal(scene.visualPlan.duration_sec, 232 / 30);
});

test('a synced scene renders at exactly its synced length', () => {
  const scene = { durationInFrames: narrationFrames(4.31, 30) };
  fitSceneToNarration(scene, 4.31, 30);
  assert.equal(scene.durationInFrames, narrationFrames(4.31, 30));
});

test('a scene without a usable length gets the length of its voice', () => {
  for (const durationInFrames of [undefined, 0, -5, Number.NaN]) {
    const scene: { durationInFrames?: number } = { durationInFrames };
    fitSceneToNarration(scene, 7.123, 30);
    assert.equal(scene.durationInFrames, 232);
  }
});
