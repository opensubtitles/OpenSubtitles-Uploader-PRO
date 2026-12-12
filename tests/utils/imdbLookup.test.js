import { test, describe } from 'node:test';
import assert from 'node:assert';
import { extractImdbId, featuresAttrToResult } from '../../src/services/imdbLookup.js';

describe('extractImdbId', () => {
  test('accepts URLs, tt IDs and bare numbers', () => {
    assert.strictEqual(extractImdbId('https://www.imdb.com/title/tt13759970/'), 'tt13759970');
    assert.strictEqual(extractImdbId(' tt13759970 '), 'tt13759970');
    assert.strictEqual(extractImdbId('749451'), 'tt0749451');
  });

  test('rejects titles', () => {
    assert.strictEqual(extractImdbId('Taxi Driver'), null);
    assert.strictEqual(extractImdbId(''), null);
  });
});

describe('featuresAttrToResult', () => {
  test('maps a features TV show row to the suggest shape', () => {
    assert.deepStrictEqual(
      featuresAttrToResult({
        feature_type: 'Tvshow',
        imdb_id: 13759970,
        title: 'Taxi Driver',
        year: 2021,
      }),
      {
        id: 'tt13759970',
        name: 'Taxi Driver',
        year: 2021,
        kind: 'tv series',
        source: 'features-api-fallback',
        pic: undefined,
      }
    );
  });
});
