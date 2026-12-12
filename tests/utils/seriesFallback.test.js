import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  findSeriesOverride,
  groupUnidentifiedVideos,
  isSameSeriesGuess,
  isSeriesKind,
  normalizeImdbId,
  planSeriesPropagation,
  seriesImdbIdOf,
  pickSeriesFromSuggestions,
  stripYearFromFilename,
} from '../../src/utils/fileUtils.js';

// Real data captured from GuessMovieFromString for
// Taxi.Driver.2025.S03E03.1080p.NF.WEB-DL.AAC2.0.H.264-unco@AvistaZ.mkv
// With the year, the server returns no BestGuess and no suggestions.
// Without it, BestGuess is the 1976 movie and the series sits in suggestions.
const FILENAME = 'Taxi.Driver.2025.S03E03.1080p.NF.WEB-DL.AAC2.0.H.264-unco@AvistaZ.mkv';

const GUESSIT_S03E03 = {
  title: 'Taxi Driver',
  year: '2025',
  season: '3',
  episode: '3',
  type: 'episode',
};

const SUGGESTIONS_WITHOUT_YEAR = [
  { imdbid: '0075314', title: 'Taxi Driver', year: '1976', kind: 'movie' },
  { imdbid: '13759970', title: 'Taxi Driver', year: '2021', kind: 'tv series' },
  { imdbid: '6878038', title: 'A Taxi Driver', year: '2017', kind: 'movie' },
  { imdbid: '0074094', title: 'Adventures of a Taxi Driver', year: '1976', kind: 'movie' },
  { imdbid: '0047561', title: 'Taxi Driver', year: '1954', kind: 'movie' },
];

describe('pickSeriesFromSuggestions', () => {
  test('picks the series over a same-titled movie for an episode filename', () => {
    const pick = pickSeriesFromSuggestions(SUGGESTIONS_WITHOUT_YEAR, GUESSIT_S03E03);
    assert.strictEqual(pick?.imdbid, '13759970');
  });

  test('accepts a series that started before the season year in the filename', () => {
    const pick = pickSeriesFromSuggestions(SUGGESTIONS_WITHOUT_YEAR, {
      ...GUESSIT_S03E03,
      year: '2021',
    });
    assert.strictEqual(pick?.imdbid, '13759970');
  });

  test('rejects a series that started after the year in the filename', () => {
    const pick = pickSeriesFromSuggestions(SUGGESTIONS_WITHOUT_YEAR, {
      ...GUESSIT_S03E03,
      year: '2019',
    });
    assert.strictEqual(pick, null);
  });

  test('ignores movie filenames', () => {
    const pick = pickSeriesFromSuggestions(SUGGESTIONS_WITHOUT_YEAR, {
      title: 'Taxi Driver',
      type: 'movie',
    });
    assert.strictEqual(pick, null);
  });

  test('requires a title match', () => {
    const pick = pickSeriesFromSuggestions(SUGGESTIONS_WITHOUT_YEAR, {
      ...GUESSIT_S03E03,
      title: 'Taxi',
    });
    assert.strictEqual(pick, null);
  });

  test('handles missing suggestions', () => {
    assert.strictEqual(pickSeriesFromSuggestions(undefined, GUESSIT_S03E03), null);
    assert.strictEqual(pickSeriesFromSuggestions([], GUESSIT_S03E03), null);
  });
});

describe('stripYearFromFilename', () => {
  test('removes the season year token', () => {
    assert.strictEqual(
      stripYearFromFilename(FILENAME, '2025'),
      'Taxi.Driver.S03E03.1080p.NF.WEB-DL.AAC2.0.H.264-unco@AvistaZ.mkv'
    );
  });

  test('removes a parenthesised year with spaces', () => {
    assert.strictEqual(stripYearFromFilename('Show (2025) S01E01.mkv', 2025), 'Show S01E01.mkv');
  });

  test('returns null when the year is not a standalone token', () => {
    assert.strictEqual(stripYearFromFilename('Blade.Runner.2049.S01E01.mkv', '2025'), null);
    assert.strictEqual(stripYearFromFilename('Show.S01E01.x20251.mkv', '2025'), null);
  });

  test('returns null without a usable year', () => {
    assert.strictEqual(stripYearFromFilename(FILENAME, undefined), null);
    assert.strictEqual(stripYearFromFilename(FILENAME, 'abc'), null);
  });
});

describe('isSameSeriesGuess', () => {
  test('matches episodes of the same show', () => {
    assert.strictEqual(
      isSameSeriesGuess(GUESSIT_S03E03, { ...GUESSIT_S03E03, episode: '7' }),
      true
    );
  });

  test('matches across seasons and when only one filename has a year', () => {
    assert.strictEqual(
      isSameSeriesGuess(GUESSIT_S03E03, {
        title: 'Taxi Driver',
        season: '1',
        episode: '1',
        type: 'episode',
      }),
      true
    );
  });

  test('rejects different titles, different years and movies', () => {
    assert.strictEqual(
      isSameSeriesGuess(GUESSIT_S03E03, { ...GUESSIT_S03E03, title: 'Lost' }),
      false
    );
    assert.strictEqual(
      isSameSeriesGuess(GUESSIT_S03E03, { ...GUESSIT_S03E03, year: '2018' }),
      false
    );
    assert.strictEqual(
      isSameSeriesGuess(GUESSIT_S03E03, { title: 'Taxi Driver', type: 'movie' }),
      false
    );
  });

  test('rejects missing or placeholder GuessIt state', () => {
    assert.strictEqual(isSameSeriesGuess(GUESSIT_S03E03, undefined), false);
    assert.strictEqual(isSameSeriesGuess(GUESSIT_S03E03, 'processing'), false);
  });
});

// Taxi Driver S03 batch from the user video: nine episodes, none identified.
const episode = n => ({ ...GUESSIT_S03E03, episode: String(n) });
const PICKED_SERIES = {
  imdbid: '13759970',
  title: 'Taxi Driver',
  year: '2021',
  kind: 'tv series',
  reason: 'User selected',
};

describe('normalizeImdbId / seriesImdbIdOf', () => {
  test('treats tt-prefixed, zero-padded and bare IDs as equal', () => {
    assert.strictEqual(normalizeImdbId('tt0075314'), '75314');
    assert.strictEqual(normalizeImdbId('0075314'), '75314');
    assert.strictEqual(normalizeImdbId(75314), '75314');
    assert.strictEqual(normalizeImdbId(undefined), '');
  });

  test('prefers the series ID recorded on episode data', () => {
    assert.strictEqual(
      seriesImdbIdOf({ imdbid: '99999', series_imdb_id: 'tt13759970', kind: 'episode' }),
      '13759970'
    );
    assert.strictEqual(seriesImdbIdOf({ imdbid: '0075314', kind: 'movie' }), '75314');
    assert.strictEqual(seriesImdbIdOf('no-match'), '');
  });
});

describe('planSeriesPropagation', () => {
  const guessItData = {
    '/s3/e08.mkv': episode(8),
    '/s3/e09.mkv': episode(9),
    '/s3/e10.mkv': episode(10),
    '/s3/e11.mkv': episode(11),
    '/s3/e12.mkv': episode(12),
    '/s3/e13.mkv': episode(13),
    '/other/lost.mkv': { title: 'Lost', season: '1', episode: '1', type: 'episode' },
  };

  test('fills unidentified and still-loading episodes of the same show', () => {
    const plan = planSeriesPropagation({
      sourcePath: '/s3/e08.mkv',
      seriesGuess: PICKED_SERIES,
      movieGuesses: {
        '/s3/e08.mkv': 'no-match',
        '/s3/e09.mkv': 'no-match',
        '/s3/e10.mkv': 'error',
        '/s3/e11.mkv': 'guessing',
        '/other/lost.mkv': 'no-match',
      },
      guessItData,
    });
    assert.deepStrictEqual(plan.apply.sort(), ['/s3/e09.mkv', '/s3/e10.mkv', '/s3/e11.mkv']);
    assert.deepStrictEqual(plan.offer, []);
  });

  test('offers automatic matches to another title, skips correct and user picks', () => {
    const plan = planSeriesPropagation({
      sourcePath: '/s3/e08.mkv',
      seriesGuess: PICKED_SERIES,
      movieGuesses: {
        '/s3/e08.mkv': 'no-match',
        // auto-matched to the 1976 movie: wrong, offer it
        '/s3/e09.mkv': { imdbid: '0075314', title: 'Taxi Driver', kind: 'movie' },
        // auto-matched to the right series (tt-prefixed): leave it
        '/s3/e10.mkv': { imdbid: 'tt13759970', kind: 'tv series' },
        // episode data pointing at the right series: leave it
        '/s3/e11.mkv': { imdbid: '555', series_imdb_id: '13759970', kind: 'episode' },
        // picked by the user for something else: never touch
        '/s3/e12.mkv': { imdbid: '0075314', kind: 'movie', reason: 'User selected' },
      },
      guessItData,
    });
    assert.deepStrictEqual(plan.apply, []);
    assert.deepStrictEqual(plan.offer, ['/s3/e09.mkv']);
  });

  test('does nothing without GuessIt data for the picked file', () => {
    const plan = planSeriesPropagation({
      sourcePath: '/s3/e08.mkv',
      seriesGuess: PICKED_SERIES,
      movieGuesses: { '/s3/e09.mkv': 'no-match' },
      guessItData: { '/s3/e09.mkv': episode(9) },
    });
    assert.deepStrictEqual(plan, { apply: [], offer: [] });
  });
});

describe('findSeriesOverride', () => {
  test('returns the remembered pick for another episode of the show', () => {
    const overrides = [{ guessit: episode(8), guess: PICKED_SERIES }];
    assert.strictEqual(findSeriesOverride(overrides, episode(16)), PICKED_SERIES);
  });

  test('ignores other shows and non-episodes', () => {
    const overrides = [{ guessit: episode(8), guess: PICKED_SERIES }];
    assert.strictEqual(findSeriesOverride(overrides, { title: 'Lost', type: 'episode' }), null);
    assert.strictEqual(findSeriesOverride(overrides, { title: 'Taxi Driver', type: 'movie' }), null);
    assert.strictEqual(findSeriesOverride([], episode(8)), null);
  });
});

describe('groupUnidentifiedVideos', () => {
  test('one group per show, one per other file, identified files left out', () => {
    const groups = groupUnidentifiedVideos(
      ['/s3/e08.mkv', '/s3/e09.mkv', '/s3/e10.mkv', '/movie.mkv', '/done.mkv'],
      {
        '/s3/e08.mkv': 'no-match',
        '/s3/e09.mkv': 'error',
        '/s3/e10.mkv': 'no-match',
        '/movie.mkv': 'no-match',
        '/done.mkv': { imdbid: '1' },
      },
      {
        '/s3/e08.mkv': episode(8),
        '/s3/e09.mkv': episode(9),
        '/s3/e10.mkv': episode(10),
        '/movie.mkv': { title: 'Some Film', type: 'movie' },
      }
    );
    assert.deepStrictEqual(groups, [
      {
        key: '/s3/e08.mkv',
        label: 'Taxi Driver (2025)',
        isSeries: true,
        paths: ['/s3/e08.mkv', '/s3/e09.mkv', '/s3/e10.mkv'],
      },
      { key: '/movie.mkv', label: 'movie.mkv', isSeries: false, paths: ['/movie.mkv'] },
    ]);
  });
});

describe('isSeriesKind', () => {
  test('series and episode kinds belong to a show', () => {
    assert.strictEqual(isSeriesKind('tv series'), true);
    assert.strictEqual(isSeriesKind('tv mini series'), true);
    assert.strictEqual(isSeriesKind('episode'), true);
  });

  test('movies and other standalone kinds do not', () => {
    for (const kind of ['movie', 'tv movie', 'video', 'short', '', undefined]) {
      assert.strictEqual(isSeriesKind(kind), false, String(kind));
    }
  });
});

describe('pickSeriesFromSuggestions with mini series', () => {
  test('accepts a tv mini series candidate', () => {
    const pick = pickSeriesFromSuggestions(
      [
        { imdbid: '1', title: 'Chernobyl', year: '2019', kind: 'movie' },
        { imdbid: '7366338', title: 'Chernobyl', year: '2019', kind: 'tv mini series' },
      ],
      { title: 'Chernobyl', season: '1', episode: '2', type: 'episode' }
    );
    assert.strictEqual(pick?.imdbid, '7366338');
  });
});
