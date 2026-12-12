import {
  API_ENDPOINTS,
  CACHE_KEYS,
  DEFAULT_SETTINGS,
  getApiHeaders,
} from '../../utils/constants.js';
import { CacheService } from '../cache.js';
import { retryAsync } from '../../utils/retryUtils.js';
import { delayedFetch } from '../../utils/networkUtils.js';
import authService from '../authService.js';
import { detectSession, logSessionDetection } from '../../utils/sessionUtils.js';
import { logSensitiveData } from '../../utils/securityUtils.js';

/**
 * OpenSubtitles XML-RPC API service
 */
export class XmlRpcService {
  // Request deduplication - prevent multiple simultaneous identical requests
  static activeRequests = new Map();

  // Store anonymous token for anonymous uploads
  static anonymousToken = null;

  /**
   * Perform anonymous login to get a session token
   * @returns {Promise<string>} - Anonymous session token
   */
  static async anonymousLogin() {
    // If we already have an anonymous token, return it
    if (this.anonymousToken) {
      console.log('🔒 Using existing anonymous token');
      return this.anonymousToken;
    }

    try {
      console.log('🔒 Performing anonymous login...');

      const xmlRpcBody = `<?xml version="1.0"?>
<methodCall>
  <methodName>LogIn</methodName>
  <params>
    <param><value><string></string></value></param>
    <param><value><string></string></value></param>
    <param><value><string>en</string></value></param>
    <param><value><string>OpenSubtitles Uploader PRO</string></value></param>
  </params>
</methodCall>`;

      const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
        method: 'POST',
        headers: getApiHeaders('text/xml'),
        body: xmlRpcBody,
      });

      if (!response.ok) {
        throw new Error(`Anonymous login failed: ${response.status} ${response.statusText}`);
      }

      const xmlText = await response.text();
      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      // Extract token from response - use the existing extractStructData method
      const responseStruct = xmlDoc.querySelector('methodResponse param value struct');
      if (!responseStruct) {
        console.error('❌ Invalid anonymous login response structure');
        console.error('Raw XML:', xmlText);
        throw new Error('Invalid anonymous login response structure');
      }

      const result = this.extractStructData(responseStruct);

      // Get token from result
      const token = result.token;

      if (!token) {
        console.error('❌ Anonymous login response missing token');
        console.error('Response data:', result);
        throw new Error('Anonymous login response missing token');
      }

      // Store the anonymous token for reuse
      this.anonymousToken = token;
      console.log('✅ Anonymous login successful, token received');

      return token;
    } catch (error) {
      console.error('❌ Anonymous login failed:', error);
      throw error;
    }
  }

  /**
   * Clear stored anonymous token
   * Call this when switching from anonymous to authenticated mode
   */
  static clearAnonymousToken() {
    if (this.anonymousToken) {
      console.log('🔒 Clearing anonymous token');
      this.anonymousToken = null;
    }
  }

  /**
   * Get authentication token using unified session detection
   */
  static getAuthToken() {
    // Use unified session detection system
    const sessionDetection = logSessionDetection('XML-RPC Service');

    if (sessionDetection.sessionId) {
      logSensitiveData(
        `🔑 XML-RPC: ✅ Using session from ${sessionDetection.source}`,
        sessionDetection.sessionId,
        'session'
      );
      return sessionDetection.sessionId;
    }

    console.log('🔑 XML-RPC: No session found, using empty string');
    return '';
  }

  /**
   * Parse XML-RPC response
   */
  static parseXmlRpcResponse(xmlText) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, 'text/xml');

    const parseError = xmlDoc.querySelector('parsererror');
    if (parseError) {
      throw new Error(`XML parsing failed: ${parseError.textContent}`);
    }

    return xmlDoc;
  }

  /**
   * Extract struct data from XML (now handles nested structures)
   */
  static extractStructData(structElement) {
    const data = {};
    const members = structElement.querySelectorAll(':scope > member'); // Only direct children

    members.forEach(member => {
      const name = member.querySelector('name')?.textContent;
      const valueElement = member.querySelector('value');

      if (name && valueElement) {
        // Check for different value types
        const stringValue = valueElement.querySelector('string')?.textContent;
        const intValue = valueElement.querySelector('int')?.textContent;
        const doubleValue = valueElement.querySelector('double')?.textContent;
        const nestedStruct = valueElement.querySelector('struct');
        const nestedArray = valueElement.querySelector('array');

        if (nestedStruct) {
          // Recursively extract nested struct - check this FIRST
          data[name] = this.extractStructData(nestedStruct);
        } else if (nestedArray) {
          // Extract array data
          data[name] = this.extractArrayData(nestedArray);
        } else if (stringValue !== undefined) {
          data[name] = stringValue;
        } else if (intValue !== undefined) {
          data[name] = intValue;
        } else if (doubleValue !== undefined) {
          data[name] = doubleValue;
        } else {
          // Fallback to text content
          const textValue = valueElement.textContent?.trim();
          if (textValue) {
            data[name] = textValue;
          }
        }
      }
    });

    return data;
  }

  /**
   * Extract array data from XML
   */
  static extractArrayData(arrayElement) {
    const arrayData = [];
    const dataElement = arrayElement.querySelector('data');

    if (dataElement) {
      const values = dataElement.querySelectorAll(':scope > value'); // Only direct children

      values.forEach(valueElement => {
        const stringValue = valueElement.querySelector('string')?.textContent;
        const intValue = valueElement.querySelector('int')?.textContent;
        const nestedStruct = valueElement.querySelector('struct');
        const nestedArray = valueElement.querySelector('array');

        if (stringValue !== undefined) {
          arrayData.push(stringValue);
        } else if (intValue !== undefined) {
          arrayData.push(intValue);
        } else if (nestedStruct) {
          arrayData.push(this.extractStructData(nestedStruct));
        } else if (nestedArray) {
          arrayData.push(this.extractArrayData(nestedArray));
        } else {
          const textValue = valueElement.textContent?.trim();
          if (textValue) {
            arrayData.push(textValue);
          }
        }
      });
    }

    return arrayData;
  }

  // Note: login() method removed - all other XML-RPC methods use PHPSESSID cookie authentication

  /**
   * Get supported languages for upload
   */
  static async getSubLanguages() {
    try {
      // Check cache first
      const cached = CacheService.loadFromCache(CACHE_KEYS.XMLRPC_LANGUAGES);
      if (cached) {
        return { data: cached, fromCache: true };
      }

      const xmlRpcBody = `<?xml version="1.0"?>
<methodCall>
  <methodName>GetSubLanguages</methodName>
  <params>
    <param><value><string>en</string></value></param>
  </params>
</methodCall>`;

      const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
        method: 'POST',
        headers: getApiHeaders('text/xml'),
        body: xmlRpcBody,
      });

      if (!response.ok) {
        throw new Error(`XML-RPC request failed: ${response.status} ${response.statusText}`);
      }

      const xmlText = await response.text();
      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      const languages = [];
      const arrayData = xmlDoc.querySelector('methodResponse param value array data');

      if (arrayData) {
        const structElements = arrayData.querySelectorAll('value struct');

        structElements.forEach(struct => {
          const language = this.extractStructData(struct);
          if (Object.keys(language).length > 0) {
            languages.push(language);
          }
        });
      }

      // Save to cache
      CacheService.saveToCache(CACHE_KEYS.XMLRPC_LANGUAGES, languages);

      return { data: languages, fromCache: false };
    } catch (error) {
      console.error('XML-RPC GetSubLanguages failed:', error);
      throw error;
    }
  }

  /**
   * Generate cache key for movie guessing
   * @param {string} filename - The filename to generate key for
   * @returns {string} - Cache key
   */
  static generateMovieGuessCacheKey(filename) {
    // Create a simple hash of the filename for the cache key
    // Use encodeURIComponent to handle special characters before btoa()
    try {
      const encodedFilename = encodeURIComponent(filename);
      return `${CACHE_KEYS.MOVIE_GUESS_CACHE}_${btoa(encodedFilename).replace(/[^a-zA-Z0-9]/g, '_')}`;
    } catch (error) {
      // Fallback: use a simple hash if btoa fails
      console.warn('Cache key generation failed, using fallback:', error);
      return `${CACHE_KEYS.MOVIE_GUESS_CACHE}_${filename.replace(/[^a-zA-Z0-9]/g, '_')}`;
    }
  }

  /**
   * Load movie guess data from cache
   * @param {string} filename - The filename to check cache for
   * @returns {Object|null} - Cached data or null
   */
  static loadMovieGuessFromCache(filename) {
    const cacheKey = this.generateMovieGuessCacheKey(filename);
    return CacheService.loadFromCache(cacheKey);
  }

  /**
   * Save movie guess data to cache
   * @param {string} filename - The filename to save cache for
   * @param {Object} data - The movie guess response data
   * @returns {Object} - Cache save result
   */
  static saveMovieGuessToCache(filename, data) {
    const cacheKey = this.generateMovieGuessCacheKey(filename);
    return CacheService.saveToCacheWithDuration(
      cacheKey,
      data,
      DEFAULT_SETTINGS.MOVIE_GUESS_CACHE_DURATION
    );
  }

  /**
   * Guess movie from filename (without cache)
   */
  static async guessMovieFromStringUncached(filename) {
    try {
      const token = this.getAuthToken();
      const xmlRpcBody = `<?xml version="1.0"?>
<methodCall>
  <methodName>GuessMovieFromString</methodName>
  <params>
    <param><value><string>${this.escapeXmlContent(token)}</string></value></param>
    <param>
      <value>
        <array>
          <data>
            <value><string>${this.escapeXmlContent(filename)}</string></value>
          </data>
        </array>
      </value>
    </param>
  </params>
</methodCall>`;

      const response = await delayedFetch(
        API_ENDPOINTS.OPENSUBTITLES_XMLRPC,
        {
          method: 'POST',
          headers: getApiHeaders('text/xml'),
          body: xmlRpcBody,
        },
        DEFAULT_SETTINGS.MOVIE_GUESS_DELAY
      );

      if (!response.ok) {
        throw new Error(`XML-RPC request failed: ${response.status} ${response.statusText}`);
      }

      const xmlText = await response.text();
      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      const movieData = {};
      const responseStruct = xmlDoc.querySelector('methodResponse param value struct');

      if (responseStruct) {
        const statusMember = Array.from(responseStruct.querySelectorAll('member')).find(
          member => member.querySelector('name')?.textContent === 'status'
        );
        const status = statusMember?.querySelector('value string')?.textContent;

        if (status === '200 OK') {
          const dataMember = Array.from(responseStruct.querySelectorAll('member')).find(
            member => member.querySelector('name')?.textContent === 'data'
          );

          if (dataMember) {
            const fileDataStruct = dataMember.querySelector('value struct');
            if (fileDataStruct) {
              const filenameMember = Array.from(fileDataStruct.querySelectorAll('member')).find(
                member => member.querySelector('name')?.textContent === filename
              );

              if (filenameMember) {
                const filenameStruct = filenameMember.querySelector('value struct');
                if (filenameStruct) {
                  // Debug: Log all available members
                  const allMembers = Array.from(filenameStruct.querySelectorAll('member'));
                  const memberNames = allMembers
                    .map(m => m.querySelector('name')?.textContent)
                    .filter(Boolean);
                  const bestGuessMember = Array.from(
                    filenameStruct.querySelectorAll('member')
                  ).find(member => member.querySelector('name')?.textContent === 'BestGuess');

                  if (bestGuessMember) {
                    const bestGuessStruct = bestGuessMember.querySelector('value struct');
                    if (bestGuessStruct) {
                      const bestGuessData = this.extractStructData(bestGuessStruct);

                      // Map API field names to standard names
                      if (bestGuessData.IDMovieIMDB) movieData.imdbid = bestGuessData.IDMovieIMDB;
                      if (bestGuessData.MovieName) movieData.title = bestGuessData.MovieName;
                      if (bestGuessData.MovieYear) movieData.year = bestGuessData.MovieYear;
                      if (bestGuessData.MovieKind) movieData.kind = bestGuessData.MovieKind;
                      if (bestGuessData.Reason) movieData.reason = bestGuessData.Reason;

                      // BestGuess.IMDBEpisode is the per-episode IMDb ID resolved
                      // server-side. The .com features API only knows episodes that
                      // already have subtitles, so this is the only source that works
                      // for gap episodes. Keep it separate from imdbid (the series).
                      if (bestGuessData.IMDBEpisode) {
                        movieData.imdb_episode_id = String(bestGuessData.IMDBEpisode);
                      }
                      if (bestGuessData.Season != null) {
                        movieData.best_guess_season = parseInt(bestGuessData.Season, 10);
                      }
                      if (bestGuessData.Episode != null) {
                        movieData.best_guess_episode = parseInt(bestGuessData.Episode, 10);
                      }
                    }
                  }

                  // GetIMDBSuggest candidates, keyed by IMDb ID. Kept so the
                  // client can recover a TV series when BestGuess is missing or
                  // picked a movie (see pickSeriesFromSuggestions).
                  const suggestMember = Array.from(
                    filenameStruct.querySelectorAll(':scope > member')
                  ).find(member => member.querySelector('name')?.textContent === 'GetIMDBSuggest');
                  const suggestStruct = suggestMember?.querySelector('value struct');
                  if (suggestStruct) {
                    const suggestData = this.extractStructData(suggestStruct);
                    movieData.imdb_suggestions = Object.values(suggestData)
                      .filter(s => s && typeof s === 'object' && s.IDMovieIMDB)
                      .map(s => ({
                        imdbid: String(s.IDMovieIMDB),
                        title: s.MovieName,
                        year: s.MovieYear,
                        kind: s.MovieKind,
                      }));
                  }

                  // Extract GuessIt data if available
                  const guessItMember = Array.from(filenameStruct.querySelectorAll('member')).find(
                    member => member.querySelector('name')?.textContent === 'GuessIt'
                  );

                  if (guessItMember) {
                    const guessItStruct = guessItMember.querySelector('value struct');
                    if (guessItStruct) {
                      const guessItData = this.extractStructData(guessItStruct);
                      movieData.guessit = guessItData;
                    }
                  }
                }
              }
            }
          }
        }
      }

      return Object.keys(movieData).length > 0 ? movieData : null;
    } catch (error) {
      console.error(`GuessMovieFromString failed for ${filename}:`, error);
      throw error;
    }
  }

  /**
   * Guess movie from filename with caching and request deduplication
   * @param {string} filename - The filename to analyze
   * @param {Function} addDebugInfo - Debug callback (optional)
   * @returns {Promise<Object>} - Movie guess data
   */
  static async guessMovieFromString(filename, addDebugInfo = null) {
    const requestKey = `guessMovie_${btoa(filename).replace(/[^a-zA-Z0-9]/g, '_')}`;

    return new Promise((resolve, reject) => {
      // Check for existing request in progress
      if (this.activeRequests && this.activeRequests.has(requestKey)) {
        console.log(`Deduplicating movie guess request for: ${filename}`);
        if (addDebugInfo) {
          addDebugInfo(`🔄 Movie Guess request already in progress for ${filename}, waiting...`);
        }

        this.activeRequests.get(requestKey).then(resolve).catch(reject);
        return;
      }

      // Start new request
      const requestPromise = (async () => {
        // Check cache first
        const cachedData = this.loadMovieGuessFromCache(filename);
        if (cachedData) {
          console.log(`Movie Guess cache hit for: ${filename}`);
          if (addDebugInfo) {
            addDebugInfo(`🎯 Movie Guess cache HIT for ${filename} (no XML-RPC call needed)`);
          }
          return cachedData;
        }

        // Cache miss, make XML-RPC call
        console.log(`Movie Guess cache miss for: ${filename}, making XML-RPC call`);
        if (addDebugInfo) {
          addDebugInfo(`❗ Movie Guess cache MISS for ${filename}, making XML-RPC call`);
        }

        const data = await this.guessMovieFromStringUncached(filename);

        // Save to cache (including null results to avoid repeated failed lookups)
        this.saveMovieGuessToCache(filename, data);
        if (addDebugInfo) {
          addDebugInfo(`💾 Movie Guess result cached for ${filename} (72 hours)`);
        }

        return data;
      })();

      // Store request to prevent duplicates
      if (!this.activeRequests) {
        this.activeRequests = new Map();
      }
      this.activeRequests.set(requestKey, requestPromise);

      // Clean up when done
      requestPromise
        .then(result => {
          this.activeRequests.delete(requestKey);
          resolve(result);
        })
        .catch(error => {
          this.activeRequests.delete(requestKey);
          reject(error);
        });
    });
  }

  /**
   * Get user info using XML-RPC API
   * @returns {Promise<Object>} - User info object
   */
  static async getUserInfo() {
    try {
      const token = this.getAuthToken();

      const xmlRpcBody = `<?xml version="1.0"?>
<methodCall>
  <methodName>GetUserInfo</methodName>
  <params>
    <param><value><string>${this.escapeXmlContent(token)}</string></value></param>
    <param><value><string>1</string></value></param>
  </params>
</methodCall>`;

      const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
        method: 'POST',
        headers: getApiHeaders('text/xml'),
        body: xmlRpcBody,
      });

      if (!response.ok) {
        // Handle 401 Unauthorized gracefully - it's expected when user isn't logged in
        if (response.status === 401) {
          return null; // Return null instead of throwing error
        }
        throw new Error(`XML-RPC GetUserInfo failed: ${response.status} ${response.statusText}`);
      }

      const xmlText = await response.text();

      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      // Parse response
      const responseStruct = xmlDoc.querySelector('methodResponse param value struct');
      if (responseStruct) {
        const result = this.extractStructData(responseStruct);

        if (result.status === '200 OK' && result.data) {
          return result.data;
        } else if (result.status && result.status.includes('401')) {
          // Handle 401 Unauthorized gracefully - user isn't logged in
          return null;
        } else {
          console.log('❌ GetUserInfo: Failed with status:', result.status);
          throw new Error(`GetUserInfo failed: ${result.status || 'Unknown error'}`);
        }
      }

      throw new Error('Invalid GetUserInfo response structure');
    } catch (error) {
      console.error('GetUserInfo failed:', error);
      throw error;
    }
  }

  /**
   * Keep the current session alive via XML-RPC NoOperation.
   *
   * Every authenticated call slides the server-side expiry forward: 30 days for
   * a session opened with LogIn's `remember` option, 24 hours otherwise.
   *
   * Since 2026-12-01 the server answers `401 Unauthorized` (inside an HTTP 200
   * body) for a token that is unknown, expired, revoked, or presented by a
   * different client. Before that it answered `200 OK` to any non-empty token,
   * so only a 401 is meaningful here; `unauthorized` reports exactly that.
   *
   * @param {string} token - Session token to keep alive
   * @returns {Promise<{status: string, acknowledged: boolean, unauthorized: boolean}>}
   */
  static async noOperation(token) {
    if (!token) {
      return { status: '406 No session', acknowledged: false, unauthorized: false };
    }

    const xmlRpcBody = `<?xml version="1.0"?>
<methodCall>
  <methodName>NoOperation</methodName>
  <params>
    <param><value><string>${this.escapeXmlContent(token)}</string></value></param>
  </params>
</methodCall>`;

    const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
      method: 'POST',
      headers: getApiHeaders('text/xml'),
      body: xmlRpcBody,
    });

    if (!response.ok) {
      throw new Error(`XML-RPC NoOperation failed: ${response.status} ${response.statusText}`);
    }

    const xmlDoc = this.parseXmlRpcResponse(await response.text());
    const responseStruct = xmlDoc.querySelector('methodResponse param value struct');

    if (!responseStruct) {
      throw new Error('Invalid NoOperation response structure');
    }

    const result = this.extractStructData(responseStruct);
    const status = result.status || 'Unknown';

    return { status, acknowledged: status.includes('200'), unauthorized: status.includes('401') };
  }

  /**
   * Search for movies using XML-RPC API
   * @param {string} query - Search query
   * @returns {Promise<Array>} - Array of movie results
   */
  static async searchMovies(query) {
    try {
      const token = this.getAuthToken();

      const xmlRpcBody = `<?xml version="1.0"?>
<methodCall>
  <methodName>SearchMoviesOnIMDB</methodName>
  <params>
    <param><value><string>${this.escapeXmlContent(token)}</string></value></param>
    <param><value><string>${this.escapeXmlContent(query)}</string></value></param>
  </params>
</methodCall>`;

      const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
        method: 'POST',
        headers: getApiHeaders('text/xml'),
        body: xmlRpcBody,
      });

      if (!response.ok) {
        throw new Error(
          `XML-RPC SearchMoviesOnIMDB failed: ${response.status} ${response.statusText}`
        );
      }

      const xmlText = await response.text();
      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      // Parse response
      const responseStruct = xmlDoc.querySelector('methodResponse param value struct');
      if (responseStruct) {
        const result = this.extractStructData(responseStruct);

        // Extract movie data from response
        if (result.data && Array.isArray(result.data)) {
          return result.data;
        } else if (result.data) {
          // Sometimes data is not in array format
          return [result.data];
        }

        return [];
      }

      return [];
    } catch (error) {
      console.error('SearchMoviesOnIMDB failed:', error);
      throw error;
    }
  }

  /**
   * Guess movie from filename with retry logic
   */
  static async guessMovieFromStringWithRetry(filename, addDebugInfo = null) {
    // Check cache first
    const cachedData = this.loadMovieGuessFromCache(filename);
    if (cachedData) {
      if (addDebugInfo) {
        addDebugInfo(`🎯 Movie Guess cache HIT for ${filename} (no XML-RPC call needed)`);
      }
      return cachedData;
    }

    // Cache miss, use retry logic
    if (addDebugInfo) {
      addDebugInfo(`❗ Movie Guess cache MISS for ${filename}, making XML-RPC call with retry`);
    }

    return retryAsync(
      () => this.guessMovieFromStringUncached(filename),
      3, // max attempts
      3000, // base delay (3 seconds)
      (attempt, maxAttempts) => {
        if (addDebugInfo) {
          if (attempt > 1) {
            addDebugInfo(`Movie guess attempt ${attempt}/${maxAttempts} for ${filename}`);
          }
        }
      }
    ).then(data => {
      // Save successful result to cache
      this.saveMovieGuessToCache(filename, data);
      if (addDebugInfo) {
        addDebugInfo(`💾 Movie Guess result cached for ${filename} (72 hours)`);
      }
      return data;
    });
  }

  /**
   * Generate cache key for CheckSubHash
   * @param {Array<string>} hashes - Array of MD5 hashes to check
   * @returns {string} - Cache key
   */
  static generateCheckSubHashCacheKey(hashes) {
    // Sort hashes to ensure consistent cache key regardless of order
    const sortedHashes = [...hashes].sort();
    const hashString = sortedHashes.join('|');
    return `${CACHE_KEYS.XMLRPC_CHECKSUB}_${btoa(hashString).replace(/[^a-zA-Z0-9]/g, '_')}`;
  }

  /**
   * Load CheckSubHash data from cache
   * @param {Array<string>} hashes - Array of MD5 hashes to check
   * @returns {Object|null} - Cached data or null
   */
  static loadCheckSubHashFromCache(hashes) {
    const cacheKey = this.generateCheckSubHashCacheKey(hashes);
    return CacheService.loadFromCache(cacheKey);
  }

  /**
   * Save CheckSubHash data to cache
   * @param {Array<string>} hashes - Array of MD5 hashes
   * @param {Object} data - The CheckSubHash response data
   * @returns {Object} - Cache save result
   */
  static saveCheckSubHashToCache(hashes, data) {
    const cacheKey = this.generateCheckSubHashCacheKey(hashes);
    return CacheService.saveToCacheWithDuration(
      cacheKey,
      data,
      DEFAULT_SETTINGS.CHECKSUB_CACHE_DURATION
    );
  }

  /**
   * Check if subtitle hashes exist in database using XML-RPC API (without cache)
   */
  static async checkSubHashUncached(hashes) {
    try {
      const token = this.getAuthToken();

      // Convert hashes array to XML-RPC format
      const xmlRpcBody = this.buildCheckSubHashXml(token, hashes);

      const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
        method: 'POST',
        headers: getApiHeaders('text/xml'),
        body: xmlRpcBody,
      });

      if (!response.ok) {
        throw new Error(`XML-RPC CheckSubHash failed: ${response.status} ${response.statusText}`);
      }

      const xmlText = await response.text();
      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      // Parse response
      const responseStruct = xmlDoc.querySelector('methodResponse param value struct');
      if (responseStruct) {
        const result = this.extractStructData(responseStruct);

        // Process the data section to extract hash results
        if (result.status === '200 OK' && result.data) {
          const hashResults = {};

          // Extract each hash and its result from the data struct
          Object.entries(result.data).forEach(([hash, value]) => {
            const subtitleId = parseInt(value);
            hashResults[hash] = {
              id: subtitleId,
              exists: subtitleId > 0,
              url:
                subtitleId > 0
                  ? `https://www.opensubtitles.org/search/idsubtitlefile-${subtitleId}`
                  : null,
            };
          });

          return {
            status: result.status,
            data: hashResults,
            seconds: result.seconds,
          };
        }

        return result;
      }

      throw new Error('Invalid CheckSubHash response structure');
    } catch (error) {
      console.error('CheckSubHash failed:', error);
      throw error;
    }
  }

  /**
   * Check if subtitle hashes exist in database using XML-RPC API with caching
   * @param {Array<string>} hashes - Array of MD5 hashes to check
   * @param {Function} addDebugInfo - Debug callback (optional)
   * @returns {Promise<Object>} - Response with hash check results
   */
  static async checkSubHash(hashes, addDebugInfo = null) {
    // Check cache first
    const cachedData = this.loadCheckSubHashFromCache(hashes);
    if (cachedData) {
      console.log(`CheckSubHash cache hit for ${hashes.length} hashes`);
      if (addDebugInfo) {
        addDebugInfo(
          `🎯 CheckSubHash cache HIT for ${hashes.length} hashes (no XML-RPC call needed)`
        );
      }
      return cachedData;
    }

    // Cache miss, make XML-RPC call
    console.log(`CheckSubHash cache miss for ${hashes.length} hashes, making XML-RPC call`);
    if (addDebugInfo) {
      addDebugInfo(`❗ CheckSubHash cache MISS for ${hashes.length} hashes, making XML-RPC call`);
    }

    const data = await this.checkSubHashUncached(hashes);

    // Save to cache (including null results to avoid repeated failed lookups)
    this.saveCheckSubHashToCache(hashes, data);
    if (addDebugInfo) {
      addDebugInfo(`💾 CheckSubHash result cached for ${hashes.length} hashes (24 hours)`);
    }

    return data;
  }

  /**
   * Build XML-RPC body for CheckSubHash
   * @param {string} token - Login token
   * @param {Array<string>} hashes - Array of MD5 hashes to check
   * @returns {string} - XML-RPC body
   */
  static buildCheckSubHashXml(token, hashes) {
    const hashesXml = hashes.map(hash => `<value><string>${hash}</string></value>`).join('');

    return `<?xml version="1.0" encoding="UTF-8"?>
<methodCall>
  <methodName>CheckSubHash</methodName>
  <params>
    <param>
      <value>
        <string>${this.escapeXmlContent(token)}</string>
      </value>
    </param>
    <param>
      <value>
        <array>
          <data>
            ${hashesXml}
          </data>
        </array>
      </value>
    </param>
  </params>
</methodCall>`;
  }

  /**
   * Generate cache key for SearchSubtitles by (imdbid, sublanguageid)
   */
  static generateSearchSubtitlesCacheKey(imdbid, sublanguageid) {
    const raw = `${imdbid}|${sublanguageid}`;
    return `${CACHE_KEYS.XMLRPC_SEARCHSUB}_${btoa(raw).replace(/[^a-zA-Z0-9]/g, '_')}`;
  }

  static loadSearchSubtitlesFromCache(imdbid, sublanguageid) {
    return CacheService.loadFromCache(
      this.generateSearchSubtitlesCacheKey(imdbid, sublanguageid)
    );
  }

  static saveSearchSubtitlesToCache(imdbid, sublanguageid, data) {
    return CacheService.saveToCacheWithDuration(
      this.generateSearchSubtitlesCacheKey(imdbid, sublanguageid),
      data,
      DEFAULT_SETTINGS.SEARCHSUB_CACHE_DURATION
    );
  }

  /**
   * Build XML-RPC body for SearchSubtitles by IMDB + language
   * imdbid: numeric string, no "tt" prefix
   * sublanguageid: 3-letter language code (e.g. "eng", "ger", "spa")
   */
  static buildSearchSubtitlesByImdbXml(token, imdbid, sublanguageid) {
    const cleanImdb = String(imdbid).replace(/^tt/i, '').replace(/^0+/, '');
    return `<?xml version="1.0" encoding="UTF-8"?>
<methodCall>
  <methodName>SearchSubtitles</methodName>
  <params>
    <param><value><string>${this.escapeXmlContent(token)}</string></value></param>
    <param>
      <value>
        <array>
          <data>
            <value>
              <struct>
                <member>
                  <name>imdbid</name>
                  <value><string>${cleanImdb}</string></value>
                </member>
                <member>
                  <name>sublanguageid</name>
                  <value><string>${sublanguageid}</string></value>
                </member>
              </struct>
            </value>
          </data>
        </array>
      </value>
    </param>
  </params>
</methodCall>`;
  }

  /**
   * SearchSubtitles by (imdbid, sublanguageid) without cache.
   * Returns { count, searchUrl, items }
   */
  static async searchSubtitlesByImdbUncached(imdbid, sublanguageid) {
    const token = this.getAuthToken();
    const cleanImdb = String(imdbid).replace(/^tt/i, '').replace(/^0+/, '');
    const xmlRpcBody = this.buildSearchSubtitlesByImdbXml(token, cleanImdb, sublanguageid);

    const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
      method: 'POST',
      headers: getApiHeaders('text/xml'),
      body: xmlRpcBody,
    });

    if (!response.ok) {
      throw new Error(
        `XML-RPC SearchSubtitles failed: ${response.status} ${response.statusText}`
      );
    }

    const xmlText = await response.text();
    const xmlDoc = this.parseXmlRpcResponse(xmlText);
    const responseStruct = xmlDoc.querySelector('methodResponse param value struct');
    if (!responseStruct) {
      throw new Error('Invalid SearchSubtitles response structure');
    }

    const result = this.extractStructData(responseStruct);

    // OS returns data as array on hits, or as boolean false / empty when no matches
    let items = [];
    if (Array.isArray(result.data)) {
      items = result.data;
    } else if (result.data && typeof result.data === 'object') {
      items = Object.values(result.data);
    }

    const searchUrl = `https://www.opensubtitles.org/en/search/sublanguageid-${sublanguageid}/imdbid-${cleanImdb}`;

    return {
      imdbid: cleanImdb,
      sublanguageid,
      count: items.length,
      searchUrl,
      status: result.status,
      seconds: result.seconds,
    };
  }

  /**
   * SearchSubtitles by (imdbid, sublanguageid) with 24h cache.
   */
  static async searchSubtitlesByImdb(imdbid, sublanguageid, addDebugInfo = null) {
    const cleanImdb = String(imdbid).replace(/^tt/i, '').replace(/^0+/, '');
    const cached = this.loadSearchSubtitlesFromCache(cleanImdb, sublanguageid);
    if (cached) {
      if (addDebugInfo) {
        addDebugInfo(
          `🎯 SearchSubtitles cache HIT for imdb=${cleanImdb} lang=${sublanguageid} (count=${cached.count})`
        );
      }
      return cached;
    }
    if (addDebugInfo) {
      addDebugInfo(
        `❗ SearchSubtitles cache MISS for imdb=${cleanImdb} lang=${sublanguageid}, calling XML-RPC`
      );
    }
    const data = await this.searchSubtitlesByImdbUncached(cleanImdb, sublanguageid);
    this.saveSearchSubtitlesToCache(cleanImdb, sublanguageid, data);
    if (addDebugInfo) {
      addDebugInfo(
        `💾 SearchSubtitles cached for imdb=${cleanImdb} lang=${sublanguageid} (count=${data.count}, 24h)`
      );
    }
    return data;
  }

  /**
   * Try to upload subtitles using XML-RPC API with PHPSESSID token
   * @param {Object} uploadData - Upload data structure
   * @param {boolean} uploadAsAnonymous - Upload with anonymous token (default: false)
   * @returns {Promise<Object>} - Upload response
   */
  static async tryUploadSubtitles(uploadData, uploadAsAnonymous = false) {
    try {
      console.log('🚀 TryUploadSubtitles: Starting upload attempt...');
      let token;

      if (uploadAsAnonymous) {
        console.log('🔒 TryUploadSubtitles: Anonymous upload enabled - getting anonymous token');
        token = await this.anonymousLogin();
      } else {
        token = this.getAuthToken();
      }

      logSensitiveData('🚀 TryUploadSubtitles: Retrieved token', token, 'token');
      console.log(`🚀 TryUploadSubtitles: Is token empty? ${!token}`);
      console.log(`🚀 TryUploadSubtitles: Upload data structure:`, {
        subtitlesCount: uploadData.length,
        firstSubtitle: uploadData[0]
          ? {
              sublanguageid: uploadData[0].sublanguageid,
              moviehash: uploadData[0].moviehash,
              moviebytesize: uploadData[0].moviebytesize,
              hasImdbId: !!uploadData[0].idmovieimdb,
            }
          : 'No subtitles',
      });

      // Convert upload data to XML-RPC format
      const xmlRpcBody = this.buildTryUploadXml(token, uploadData);

      console.log(`🚀 TryUploadSubtitles: XML-RPC body length: ${xmlRpcBody.length} chars`);
      console.log(`🚀 TryUploadSubtitles: XML-RPC includes token: ${xmlRpcBody.includes(token)}`);
      if (token) {
        console.log(
          `🚀 TryUploadSubtitles: Token appears in XML at position: ${xmlRpcBody.indexOf(token)}`
        );
      }

      const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
        method: 'POST',
        headers: getApiHeaders('text/xml'),
        body: xmlRpcBody,
      });

      if (!response.ok) {
        const errorDetails = {
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers.entries()),
          url: response.url,
          type: response.type,
          redirected: response.redirected,
        };
        console.error('❌ TryUploadSubtitles: HTTP error response:', errorDetails);
        throw new Error(
          `XML-RPC TryUploadSubtitles failed: ${response.status} ${response.statusText} (${response.url})`
        );
      }

      const xmlText = await response.text();

      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      // Parse response
      const responseStruct = xmlDoc.querySelector('methodResponse param value struct');
      if (responseStruct) {
        const result = this.extractStructData(responseStruct);

        // Check for anonymous upload 401 error
        if (uploadAsAnonymous && result.status === '401 Unauthorized') {
          console.error('❌ TryUploadSubtitles: Anonymous upload not supported by API');
          throw new Error(
            'Anonymous uploads are not supported by the OpenSubtitles API. Please disable "Upload as Anonymous" in settings and try again.'
          );
        }

        return result;
      }

      console.error('❌ TryUploadSubtitles: Invalid response structure');
      console.error('❌ TryUploadSubtitles: Full XML response:', xmlText);
      throw new Error('Invalid TryUploadSubtitles response structure');
    } catch (error) {
      console.error('❌ TryUploadSubtitles: Request failed with error:', error);

      // Enhanced error details for NetworkError
      if (error.name === 'TypeError' && error.message.includes('fetch')) {
        console.error('❌ TryUploadSubtitles: This appears to be a network connectivity issue');
        console.error('❌ TryUploadSubtitles: Error details:', {
          name: error.name,
          message: error.message,
          stack: error.stack,
        });
      }

      throw error;
    }
  }

  /**
   * Build XML-RPC body for TryUploadSubtitles
   * @param {string} token - Login token
   * @param {Object} uploadData - Upload data structure
   * @returns {string} - XML-RPC body
   */
  static buildTryUploadXml(token, uploadData) {
    // Always use cd1 (multi-CD subtitles are no longer used)
    const subtitle = uploadData.subtitles[0]; // Take first subtitle

    return `<?xml version="1.0"?>
<methodCall>
  <methodName>TryUploadSubtitles</methodName>
  <params>
    <param><value><string>${this.escapeXmlContent(token)}</string></value></param>
    <param>
      <value>
        <struct>
          <member>
            <name>cd1</name>
            <value>
              <struct>
                <member>
                  <name>subhash</name>
                  <value><string>${subtitle.subhash}</string></value>
                </member>
                <member>
                  <name>subfilename</name>
                  <value><string>${this.escapeXmlContent(subtitle.subfilename)}</string></value>
                </member>
                ${
                  subtitle.moviehash
                    ? `
                <member>
                  <name>moviehash</name>
                  <value><string>${subtitle.moviehash}</string></value>
                </member>`
                    : ''
                }
                ${
                  subtitle.moviebytesize
                    ? `
                <member>
                  <name>moviebytesize</name>
                  <value><string>${subtitle.moviebytesize}</string></value>
                </member>`
                    : ''
                }
                ${
                  subtitle.moviefilename
                    ? `
                <member>
                  <name>moviefilename</name>
                  <value><string>${this.escapeXmlContent(subtitle.moviefilename)}</string></value>
                </member>`
                    : ''
                }
                ${
                  subtitle.idmovieimdb
                    ? `
                <member>
                  <name>idmovieimdb</name>
                  <value><string>${subtitle.idmovieimdb}</string></value>
                </member>`
                    : ''
                }
                ${
                  subtitle.movietimems
                    ? `
                <member>
                  <name>movietimems</name>
                  <value><string>${subtitle.movietimems}</string></value>
                </member>`
                    : ''
                }
                ${
                  subtitle.moviefps
                    ? `
                <member>
                  <name>moviefps</name>
                  <value><string>${subtitle.moviefps}</string></value>
                </member>`
                    : ''
                }
                ${
                  subtitle.movieframes
                    ? `
                <member>
                  <name>movieframes</name>
                  <value><string>${subtitle.movieframes}</string></value>
                </member>`
                    : ''
                }
              </struct>
            </value>
          </member>
        </struct>
      </value>
    </param>
  </params>
</methodCall>`;
  }

  /**
   * Upload subtitles using XML-RPC API (for new uploads when alreadyindb=0)
   * @param {Object} uploadData - Upload data structure with baseinfo and cd1
   * @param {boolean} uploadAsAnonymous - Upload with anonymous token (default: false)
   * @returns {Promise<Object>} - Upload response
   */
  static async uploadSubtitles(uploadData, uploadAsAnonymous = false) {
    try {
      let token;

      if (uploadAsAnonymous) {
        console.log('🔒 UploadSubtitles: Anonymous upload enabled - getting anonymous token');
        token = await this.anonymousLogin();
      } else {
        token = this.getAuthToken();
      }

      // Convert upload data to XML-RPC format
      const xmlRpcBody = this.buildUploadSubtitlesXml(token, uploadData);

      const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
        method: 'POST',
        headers: getApiHeaders('text/xml'),
        body: xmlRpcBody,
      });

      if (!response.ok) {
        const errorDetails = {
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers.entries()),
          url: response.url,
          type: response.type,
          redirected: response.redirected,
        };
        console.error('❌ UploadSubtitles: HTTP error response:', errorDetails);
        throw new Error(
          `XML-RPC UploadSubtitles failed: ${response.status} ${response.statusText} (${response.url})`
        );
      }

      const xmlText = await response.text();

      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      // Parse response
      const responseStruct = xmlDoc.querySelector('methodResponse param value struct');
      if (responseStruct) {
        const result = this.extractStructData(responseStruct);

        // Check for anonymous upload 401 error
        if (uploadAsAnonymous && result.status === '401 Unauthorized') {
          console.error('❌ UploadSubtitles: Anonymous upload not supported by API');
          throw new Error(
            'Anonymous uploads are not supported by the OpenSubtitles API. Please disable "Upload as Anonymous" in settings and try again.'
          );
        }

        return result;
      }

      console.error('❌ UploadSubtitles: Invalid response structure');
      console.error('❌ UploadSubtitles: Full XML response:', xmlText);
      throw new Error('Invalid UploadSubtitles response structure');
    } catch (error) {
      console.error('❌ UploadSubtitles: Request failed with error:', error);

      // Enhanced error details for NetworkError
      if (error.name === 'TypeError' && error.message.includes('fetch')) {
        console.error('❌ UploadSubtitles: This appears to be a network connectivity issue');
        console.error('❌ UploadSubtitles: Error details:', {
          name: error.name,
          message: error.message,
          stack: error.stack,
        });
      }

      throw error;
    }
  }

  /**
   * Build XML-RPC body for UploadSubtitles
   * @param {string} token - Login token
   * @param {Object} uploadData - Upload data structure
   * @returns {string} - XML-RPC body
   */
  static buildUploadSubtitlesXml(token, uploadData) {
    const baseinfo = uploadData.baseinfo;
    const cd1 = uploadData.cd1;

    return `<?xml version="1.0"?>
<methodCall>
  <methodName>UploadSubtitles</methodName>
  <params>
    <param><value><string>${this.escapeXmlContent(token)}</string></value></param>
    <param>
      <value>
        <struct>
          <member>
            <name>baseinfo</name>
            <value>
              <struct>
                <member>
                  <name>idmovieimdb</name>
                  <value><string>${baseinfo.idmovieimdb}</string></value>
                </member>
                ${
                  baseinfo.moviereleasename
                    ? `
                <member>
                  <name>moviereleasename</name>
                  <value><string>${this.escapeXmlContent(baseinfo.moviereleasename)}</string></value>
                </member>`
                    : ''
                }
                ${
                  baseinfo.sublanguageid
                    ? `
                <member>
                  <name>sublanguageid</name>
                  <value><string>${baseinfo.sublanguageid}</string></value>
                </member>`
                    : ''
                }
                ${
                  baseinfo.movieaka
                    ? `
                <member>
                  <name>movieaka</name>
                  <value><string>${this.escapeXmlContent(baseinfo.movieaka)}</string></value>
                </member>`
                    : ''
                }
                ${
                  baseinfo.subauthorcomment
                    ? `
                <member>
                  <name>subauthorcomment</name>
                  <value><string>${this.escapeXmlContent(baseinfo.subauthorcomment)}</string></value>
                </member>`
                    : ''
                }
                <member>
                  <name>hearingimpaired</name>
                  <value><string>${baseinfo.hearingimpaired || '0'}</string></value>
                </member>
                ${
                  baseinfo.highdefinition !== undefined
                    ? `
                <member>
                  <name>highdefinition</name>
                  <value><string>${baseinfo.highdefinition}</string></value>
                </member>`
                    : ''
                }
                <member>
                  <name>automatictranslation</name>
                  <value><string>${baseinfo.automatictranslation || '0'}</string></value>
                </member>
                ${
                  baseinfo.subtranslator
                    ? `
                <member>
                  <name>subtranslator</name>
                  <value><string>${this.escapeXmlContent(baseinfo.subtranslator)}</string></value>
                </member>`
                    : ''
                }
                <member>
                  <name>foreignpartsonly</name>
                  <value><string>${baseinfo.foreignpartsonly || '0'}</string></value>
                </member>
              </struct>
            </value>
          </member>
          <member>
            <name>cd1</name>
            <value>
              <struct>
                <member>
                  <name>subhash</name>
                  <value><string>${cd1.subhash}</string></value>
                </member>
                <member>
                  <name>subfilename</name>
                  <value><string>${this.escapeXmlContent(cd1.subfilename)}</string></value>
                </member>
                ${
                  cd1.moviehash
                    ? `
                <member>
                  <name>moviehash</name>
                  <value><string>${cd1.moviehash}</string></value>
                </member>`
                    : ''
                }
                ${
                  cd1.moviebytesize
                    ? `
                <member>
                  <name>moviebytesize</name>
                  <value><string>${cd1.moviebytesize}</string></value>
                </member>`
                    : ''
                }
                ${
                  cd1.moviefilename
                    ? `
                <member>
                  <name>moviefilename</name>
                  <value><string>${this.escapeXmlContent(cd1.moviefilename)}</string></value>
                </member>`
                    : ''
                }
                <member>
                  <name>subcontent</name>
                  <value><string>${this.escapeXmlContent(cd1.subcontent)}</string></value>
                </member>
                ${
                  cd1.movietimems
                    ? `
                <member>
                  <name>movietimems</name>
                  <value><string>${cd1.movietimems}</string></value>
                </member>`
                    : ''
                }
                ${
                  cd1.moviefps
                    ? `
                <member>
                  <name>moviefps</name>
                  <value><string>${cd1.moviefps}</string></value>
                </member>`
                    : ''
                }
                ${
                  cd1.movieframes
                    ? `
                <member>
                  <name>movieframes</name>
                  <value><string>${cd1.movieframes}</string></value>
                </member>`
                    : ''
                }
              </struct>
            </value>
          </member>
        </struct>
      </value>
    </param>
  </params>
</methodCall>`;
  }

  /**
   * Escape XML content for safe embedding
   * @param {string} content - Content to escape
   * @returns {string} - Escaped content
   */
  static escapeXmlContent(content) {
    // Coerce: callers pass tokens and API fields that are not always strings,
    // and a raw .replace on null throws mid-request-build.
    return String(content ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Generic XML-RPC call function
   * @param {string} methodName - The XML-RPC method name
   * @param {Array} params - Array of parameters
   * @returns {Promise<Object>} - Parsed XML-RPC response
   */
  /**
   * Encode one XML-RPC value. Strings and integers as before; a plain object
   * becomes a <struct> (LogIn's optional 5th "options" parameter).
   * @param {*} value
   * @returns {string}
   */
  static serializeXmlRpcValue(value) {
    if (typeof value === 'number' && Number.isInteger(value)) {
      return `<value><int>${value}</int></value>`;
    }
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const members = Object.entries(value)
        .map(
          ([name, member]) =>
            `<member><name>${this.escapeXmlContent(name)}</name>${this.serializeXmlRpcValue(member)}</member>`
        )
        .join('');
      return `<value><struct>${members}</struct></value>`;
    }
    return `<value><string>${this.escapeXmlContent(String(value))}</string></value>`;
  }

  static async xmlrpcCall(methodName, params) {
    try {
      // Build XML-RPC body
      const paramsXml = params
        .map(param => `<param>${this.serializeXmlRpcValue(param)}</param>`)
        .join('');

      const xmlRpcBody = `<?xml version="1.0"?>
<methodCall>
  <methodName>${methodName}</methodName>
  <params>
    ${paramsXml}
  </params>
</methodCall>`;

      const headers = getApiHeaders('text/xml');

      const response = await delayedFetch(API_ENDPOINTS.OPENSUBTITLES_XMLRPC, {
        method: 'POST',
        headers,
        body: xmlRpcBody,
      });

      if (!response.ok) {
        console.error(
          `❌ ${methodName}: Request failed with status: ${response.status} ${response.statusText}`
        );
        throw new Error(`XML-RPC ${methodName} failed: ${response.status} ${response.statusText}`);
      }

      const xmlText = await response.text();

      const xmlDoc = this.parseXmlRpcResponse(xmlText);

      // Parse response
      const responseStruct = xmlDoc.querySelector('methodResponse param value struct');
      if (responseStruct) {
        const result = this.extractStructData(responseStruct);
        return result;
      }

      // Handle simple responses (like strings)
      const simpleValue = xmlDoc.querySelector('methodResponse param value string');
      if (simpleValue) {
        return { data: simpleValue.textContent };
      }

      console.error(`❌ ${methodName}: Invalid response structure`);
      throw new Error(`Invalid ${methodName} response structure`);
    } catch (error) {
      console.error(`❌ ${methodName}: Request failed with error:`, error);

      // Enhanced error details for NetworkError
      if (error.name === 'TypeError' && error.message.includes('fetch')) {
        console.error(`❌ ${methodName}: This appears to be a network connectivity issue`);
        console.error(`❌ ${methodName}: Error details:`, {
          name: error.name,
          message: error.message,
          stack: error.stack,
        });
      }

      throw error;
    }
  }
}

/**
 * Export the xmlrpcCall function for compatibility
 * @param {string} methodName - The XML-RPC method name
 * @param {Array} params - Array of parameters
 * @returns {Promise<Object>} - Parsed XML-RPC response
 */
export const xmlrpcCall = (methodName, params) => {
  return XmlRpcService.xmlrpcCall(methodName, params);
};
