import { test as it, describe } from 'node:test';
import assert from 'node:assert';
import { applyFpsOverride, videoMetadataParams } from '../../src/utils/fpsUtils.js';

describe('applyFpsOverride', () => {
  const extracted = { fps: 23.976, moviefps: 23.976, movietimems: 7200000, movieframes: 172627 };

  it('returns the extracted metadata when nothing was picked', () => {
    assert.strictEqual(applyFpsOverride(extracted, ''), extracted);
    assert.strictEqual(applyFpsOverride(extracted, undefined), extracted);
    assert.strictEqual(applyFpsOverride(null, ''), null);
  });

  it('replaces the frame rate and recomputes the frame count', () => {
    const result = applyFpsOverride(extracted, '25');
    assert.strictEqual(result.moviefps, '25');
    assert.strictEqual(result.fps, '25');
    assert.strictEqual(result.movieframes, 180000);
    assert.strictEqual(result.movietimems, 7200000);
  });

  it('works for a video whose metadata could not be read', () => {
    const result = applyFpsOverride(null, '29.97');
    assert.strictEqual(result.moviefps, '29.97');
    assert.strictEqual(result.movieframes, undefined);
  });

  it('ignores values that are not a frame rate', () => {
    assert.strictEqual(applyFpsOverride(extracted, 'abc'), extracted);
    assert.strictEqual(applyFpsOverride(extracted, '0'), extracted);
  });
});

describe('videoMetadataParams', () => {
  it('stringifies the fields the upload sends', () => {
    assert.deepStrictEqual(videoMetadataParams({ movietimems: 1000, moviefps: 25, movieframes: 25 }), {
      movietimems: '1000',
      moviefps: '25',
      movieframes: '25',
    });
  });

  it('leaves out missing fields instead of sending "undefined"', () => {
    assert.deepStrictEqual(videoMetadataParams({ moviefps: '25', movieframes: undefined }), {
      moviefps: '25',
    });
    assert.deepStrictEqual(videoMetadataParams(null), {});
  });
});
