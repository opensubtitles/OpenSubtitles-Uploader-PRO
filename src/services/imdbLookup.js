import { OpenSubtitlesApiService } from './api/openSubtitlesApi.js';

/**
 * IMDb ID parsing and lookups shared by the per-video movie search and the
 * bulk "identify unmatched files" panel.
 *
 * Results use the suggest_imdb.php shape: { id, name, year, kind, pic? }.
 */

/**
 * Extract an IMDb ID from a URL, "tt" ID or bare number.
 *
 * @param {string} input
 * @returns {string|null} - "tt"-prefixed ID, or null when input is not an ID
 */
export const extractImdbId = input => {
  if (!input) return null;

  const trimmed = String(input).trim();

  // Full IMDb URL: https://www.imdb.com/title/tt1133589/
  const urlMatch = trimmed.match(/imdb\.com\/title\/(tt\d+)/i);
  if (urlMatch) return urlMatch[1];

  // tt + number: tt1133589
  const ttMatch = trimmed.match(/^(tt\d+)$/i);
  if (ttMatch) return ttMatch[1];

  // Bare number: 1133589 or 749451
  const numberMatch = trimmed.match(/^\d+$/);
  if (numberMatch) {
    const number = parseInt(numberMatch[0], 10);
    // Numbers >= 3000 are padded to 7 digits (749451 -> tt0749451)
    if (number >= 3000) return `tt${number.toString().padStart(7, '0')}`;
    // Smaller numbers are used as-is (legacy behavior)
    return `tt${numberMatch[0]}`;
  }

  return null;
};

/**
 * Map a /features entry to the suggest_imdb result shape.
 *
 * @param {object} attrs - features API attributes
 * @param {string} [imdbHint] - IMDb ID to fall back on
 * @returns {object|null}
 */
export const featuresAttrToResult = (attrs, imdbHint) => {
  if (!attrs) return null;
  const ft = (attrs.feature_type || '').toLowerCase();
  const kind =
    ft === 'tvshow' || ft === 'tv_series' ? 'tv series' : ft === 'episode' ? 'episode' : 'movie';
  const rawImdb = attrs.imdb_id || attrs.parent_imdb_id || imdbHint || '';
  const imdb = String(rawImdb).toLowerCase().startsWith('tt')
    ? rawImdb
    : rawImdb
      ? `tt${String(rawImdb).replace(/^0+/, '').padStart(7, '0')}`
      : '';
  return {
    id: imdb,
    name: attrs.title || attrs.parent_title || attrs.original_title || imdb || '(no title)',
    year: attrs.year || '',
    kind,
    source: 'features-api-fallback',
    pic: attrs.img_url || undefined,
  };
};

/**
 * Query suggest_imdb.php. Returns null (not []) when the endpoint is
 * unreachable or answers with something other than JSON — it sits behind
 * the Anubis bot challenge, which redirects every client (forum #55008) —
 * so callers can fall back to the features API.
 *
 * @param {string} key - IMDb ID or URL-encoded text query
 * @returns {Promise<Array<object>|null>}
 */
export const fetchImdbSuggest = async key => {
  try {
    const response = await fetch(`https://www.opensubtitles.org/libs/suggest_imdb.php?m=${key}`);
    const ct = (response.headers.get('content-type') || '').toLowerCase();
    if (!response.ok || !ct.includes('json')) return null;
    const json = await response.json();
    return Array.isArray(json) ? json : null;
  } catch (err) {
    console.warn('suggest_imdb.php unavailable:', err?.message || err);
    return null;
  }
};

/**
 * Look up one IMDb ID in the features API, as a single-element result list.
 *
 * @param {string} imdbId
 * @returns {Promise<Array<object>>}
 */
export const searchFeaturesByImdb = async imdbId => {
  try {
    const cleanImdb = String(imdbId).toLowerCase().replace(/^tt/, '').replace(/^0+/, '');
    if (!cleanImdb) return [];
    const features = await OpenSubtitlesApiService.getFeaturesByImdbId(cleanImdb);
    const result = featuresAttrToResult(features?.data?.[0]?.attributes, imdbId);
    return result ? [result] : [];
  } catch (err) {
    console.warn('Features fallback for IMDB id failed:', err?.message || err);
    return [];
  }
};

/**
 * Text search in the features API, used when suggest_imdb.php is unavailable.
 *
 * @param {string} query
 * @returns {Promise<Array<object>>}
 */
export const searchFeaturesByQuery = async query => {
  try {
    if (!query || query.length < 2) return [];
    const features = await OpenSubtitlesApiService.searchFeatures(query);
    const rows = Array.isArray(features?.data) ? features.data : [];
    return rows
      .map(row => featuresAttrToResult(row?.attributes, null))
      .filter(Boolean)
      .slice(0, 20);
  } catch (err) {
    console.warn('Features text fallback failed:', err?.message || err);
    return [];
  }
};

/**
 * Resolve one IMDb ID to a title: suggest_imdb.php first, features API next.
 *
 * @param {string} imdbId - "tt"-prefixed ID
 * @returns {Promise<object|null>} - result in suggest shape, or null
 */
export const lookupImdbId = async imdbId => {
  const suggest = await fetchImdbSuggest(imdbId);
  if (suggest && suggest.length > 0) return suggest[0];
  const fallback = await searchFeaturesByImdb(imdbId);
  return fallback[0] || null;
};

/**
 * The TV series an episode IMDb ID belongs to, via the features API.
 * Used when the user picks a single episode: the other episodes of the show
 * need the series, not that episode.
 *
 * @param {string} episodeImdbId
 * @returns {Promise<{imdbid: string, title: string, year: string, kind: string}|null>}
 */
export const resolveEpisodeSeries = async episodeImdbId => {
  try {
    const cleanImdb = String(episodeImdbId).replace(/^tt/i, '').replace(/^0+/, '');
    if (!cleanImdb) return null;

    const episode = await OpenSubtitlesApiService.getFeaturesByImdbId(cleanImdb);
    const attrs = episode?.data?.[0]?.attributes;
    if (!attrs?.parent_imdb_id) return null;

    const parentId = String(attrs.parent_imdb_id);
    let title = attrs.parent_title || '';
    let year = '';

    try {
      const parent = await OpenSubtitlesApiService.getFeaturesByImdbId(
        parentId.replace(/^tt/i, '').replace(/^0+/, '')
      );
      const parentAttrs = parent?.data?.[0]?.attributes;
      title = title || parentAttrs?.title || parentAttrs?.original_title || '';
      year = parentAttrs?.year ? String(parentAttrs.year) : '';
    } catch {
      // Title from the episode row is enough to proceed
    }

    if (!title) return null;
    return { imdbid: parentId, title, year, kind: 'tv series' };
  } catch (err) {
    console.warn('Episode parent lookup failed:', err?.message || err);
    return null;
  }
};
