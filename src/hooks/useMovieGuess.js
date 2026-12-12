import { useState, useCallback, useRef, useEffect } from 'react';
import { XmlRpcService } from '../services/api/xmlrpc.js';
import { OpenSubtitlesApiService } from '../services/api/openSubtitlesApi.js';
import { MovieHashService } from '../services/movieHash.js';
import { OfflineGuessItService } from '../services/offlineGuessItService.js';
import {
  detectVideoFileInfo,
  findSeriesOverride,
  getBestMovieDetectionName,
  isSeriesKind,
  pickSeriesFromSuggestions,
  stripYearFromFilename,
} from '../utils/fileUtils.js';

const isUserPick = state =>
  Boolean(state && typeof state === 'object' && state.reason === 'User selected');

/**
 * Custom hook for movie guessing and hash calculation
 */
export const useMovieGuess = (addDebugInfo, setGuessItDataForFile) => {
  const [movieGuesses, setMovieGuesses] = useState({});
  const [featuresByImdbId, setFeaturesByImdbId] = useState({});
  const [featuresLoading, setFeaturesLoading] = useState({});

  // Track which files are currently being processed to prevent duplicates
  const processingFiles = useRef(new Set());
  const failedFiles = useRef(new Set());

  // Series the user picked by hand, keyed by the GuessIt result of the file
  // they picked it for. A video of the same show that is detected later
  // (still loading at pick time, or dropped in afterwards) takes the pick
  // instead of asking the server again.
  const seriesOverrides = useRef([]);

  const rememberSeriesPick = useCallback((guessit, guess) => {
    if (!guessit || typeof guessit !== "object" || !guess?.imdbid) return;
    seriesOverrides.current = [
      ...seriesOverrides.current.filter(entry => entry.guess.imdbid !== guess.imdbid),
      { guessit, guess },
    ];
  }, []);

  const forgetSeriesPick = useCallback(imdbid => {
    seriesOverrides.current = seriesOverrides.current.filter(
      entry => entry.guess.imdbid !== imdbid
    );
  }, []);

  // Manually set a movie guess (for user selections)
  const setMovieGuess = useCallback((videoPath, movieGuess) => {
    setMovieGuesses(prev => ({
      ...prev,
      [videoPath]: movieGuess,
    }));
  }, []);

  // Mirror of movieGuesses for async code that must see the latest value
  const movieGuessesRef = useRef(movieGuesses);
  useEffect(() => {
    movieGuessesRef.current = movieGuesses;
  }, [movieGuesses]);

  // Calculate movie hash for a file
  const calculateHash = useCallback(
    async videoFile => {
      try {
        addDebugInfo(`Calculating movie hash for ${videoFile.name}`);
        const hash = await MovieHashService.calculateMovieHashWithRetry(
          videoFile.file,
          addDebugInfo
        );
        addDebugInfo(`Movie hash calculated: ${hash}`);
        return hash;
      } catch (error) {
        addDebugInfo(`Movie hash calculation failed for ${videoFile.name}: ${error.message}`);
        return 'error';
      }
    },
    [addDebugInfo]
  );

  // Use refs to track current state without causing dependency issues
  const featuresByImdbIdRef = useRef(featuresByImdbId);
  const featuresLoadingRef = useRef(featuresLoading);

  // Update refs when state changes
  useEffect(() => {
    featuresByImdbIdRef.current = featuresByImdbId;
  }, [featuresByImdbId]);

  useEffect(() => {
    featuresLoadingRef.current = featuresLoading;
  }, [featuresLoading]);

  // BASIC: Fetch features by IMDb ID (without episode detection)
  const fetchFeaturesByImdbId = useCallback(
    async imdbId => {
      if (!imdbId) return;

      try {
        // Check if we already have this data using refs
        if (featuresByImdbIdRef.current[imdbId]) {
          addDebugInfo(`Features already cached for IMDb ID: ${imdbId}`);
          return featuresByImdbIdRef.current[imdbId];
        }

        // Check if already loading using refs
        if (featuresLoadingRef.current[imdbId]) {
          addDebugInfo(`Features already loading for IMDb ID: ${imdbId}`);
          return;
        }

        addDebugInfo(`Fetching features for IMDb ID: ${imdbId}`);

        // Set loading state
        setFeaturesLoading(prev => ({
          ...prev,
          [imdbId]: true,
        }));

        const features = await OpenSubtitlesApiService.getFeaturesByImdbId(imdbId);

        setFeaturesByImdbId(prev => ({
          ...prev,
          [imdbId]: features,
        }));

        return features;
      } catch (error) {
        addDebugInfo(`Features fetch failed for IMDb ID ${imdbId}: ${error.message}`);
        setFeaturesByImdbId(prev => ({
          ...prev,
          [imdbId]: { error: error.message },
        }));
        return null;
      } finally {
        // Clear loading state
        setFeaturesLoading(prev => ({
          ...prev,
          [imdbId]: false,
        }));
      }
    },
    [addDebugInfo]
  );

  // Extract directory name from file path for fallback movie guessing
  const extractDirectoryName = useCallback(fullPath => {
    if (!fullPath) return null;

    // Split path and get directory parts (remove filename)
    const pathParts = fullPath.split('/').filter(Boolean);
    if (pathParts.length < 2) return null;

    // Get the immediate parent directory name
    const directoryName = pathParts[pathParts.length - 2];

    // Clean up the directory name for better matching
    // Remove common patterns but keep years in parentheses
    const cleanedName = directoryName
      .replace(/\[.*?\]/g, '') // Remove content in brackets like [1080p] [WEBRip] [5.1] [YTS.MX]
      .replace(/\((?!\d{4})[^)]*\)/g, '') // Remove content in parentheses EXCEPT years (4 digits)
      .replace(/\s+/g, ' ') // Normalize whitespace
      .trim();

    // If the cleaned name is too short, use original
    if (cleanedName.length < 3) {
      return directoryName;
    }

    return cleanedName;
  }, []);

  // Helper function to generate a movie key for deduplication
  const getMovieKey = useCallback(file => {
    // For files in the same directory with similar names, use the base movie name
    const pathParts = file.fullPath.split('/');
    const directory = pathParts.slice(0, -1).join('/');
    const fileName = file.name;

    // Remove common subtitle/audio/quality indicators and extensions
    const baseName = fileName
      .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|srt|sub|ass|ssa|vtt)$/i, '') // Remove extensions
      .replace(
        /\.(en|eng|spanish|french|german|italian|czech|cz|sk|slovak|chinese|japanese|korean|russian|ru|pl|polish|de|fr|es|it|pt|nl|sv|no|da|fi|hu|hr|sr|bg|ro|el|tr|ar|he|hi|th|vi|id|ms|tl|uk|ca|eu|gl|cy|ga|mt|is|lv|lt|et|sl|mk|sq|bs|hr|sr|me|cs|sk)$/i,
        ''
      ) // Remove language codes
      .replace(
        /\.(720p|1080p|2160p|4k|hd|fhd|uhd|bluray|brrip|dvdrip|webrip|hdtv|web-dl|webdl|ac3|dts|aac|mp3|5\.1|7\.1|x264|x265|hevc|h264|h265|xvid|divx)$/i,
        ''
      ) // Remove quality/codec indicators
      .replace(/\.(cd1|cd2|disc1|disc2|part1|part2|pt1|pt2)$/i, '') // Remove disc/part indicators
      .trim();

    return `${directory}/${baseName}`;
  }, []);

  // SAFE: Create episode-specific movie data from GuessIt results (with proper async handling)
  const createEpisodeMovieData = useCallback(
    async (movieGuess, filePath, fileName) => {
      try {
        addDebugInfo(`🔍 Starting GuessIt episode detection for: ${fileName}`);

        // Use WASM GuessIt to extract episode information from filename
        const guessItData = await OfflineGuessItService.enhancedGuess(fileName);

        // Debug: Show raw GuessIt output
        addDebugInfo(`📊 GuessIt raw output for ${fileName}:`);
        addDebugInfo(JSON.stringify(guessItData, null, 2));

        // Debug: Show episode info specifically
        if (guessItData?.episode_info) {
          addDebugInfo(`📺 Episode info for ${fileName}:`);
          addDebugInfo(`   Season: ${guessItData.episode_info.season || 'not found'}`);
          addDebugInfo(`   Episode: ${guessItData.episode_info.episode || 'not found'}`);
          addDebugInfo(
            `   Episode Title: ${guessItData.episode_info.episode_title || 'not found'}`
          );
        } else {
          addDebugInfo(`⚠️ No episode_info found in GuessIt data for ${fileName}`);
          return; // Exit early if no episode info
        }

        if (!guessItData?.episode_info?.season || !guessItData?.episode_info?.episode) {
          addDebugInfo(`⚠️ No episode information found in filename: ${fileName}`);
          return; // Exit early if no episode info
        }

        const { season, episode } = guessItData.episode_info;
        const seriesTitle = movieGuess.title;
        const episodeTitle = guessItData.episode_info.episode_title || `Episode ${episode}`;

        addDebugInfo(
          `🔍 Creating episode data: ${seriesTitle} S${season}E${episode} - ${episodeTitle}`
        );

        // Create episode-specific movie data
        const episodeMovieData = {
          ...movieGuess,
          kind: 'episode',
          season: season,
          episode: episode,
          episode_title: episodeTitle,
          title: seriesTitle,
          show_title: seriesTitle,
          formatted_title:
            guessItData.formatted_title ||
            `${seriesTitle} - S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')} - ${episodeTitle}`,
          series_imdb_id: movieGuess.imdbid,
          source: 'xmlrpc-enhanced-with-guessit-episode-data',
          guessit_data: guessItData,
          guessit_enhanced: true,
        };

        // SAFE: Update state asynchronously to avoid setState during render
        setTimeout(() => {
          setMovieGuesses(prev => ({
            ...prev,
            [filePath]: episodeMovieData,
          }));

          // Also update GuessIt data so tags display correctly
          if (setGuessItDataForFile) {
            setGuessItDataForFile(filePath, guessItData);
            addDebugInfo(`📋 Updated GuessIt data for tags display: ${fileName}`);
          }

          addDebugInfo(
            `✅ Created episode data for ${seriesTitle} S${season}E${episode} - ${episodeTitle}`
          );
        }, 100);
      } catch (error) {
        addDebugInfo(`❌ Episode data creation failed: ${error.message}`);
        addDebugInfo(`❌ Stack trace: ${error.stack}`);
      }
    },
    [addDebugInfo, setGuessItDataForFile]
  );

  // Recover the TV series for an episode filename that got no BestGuess.
  // 1) Look in the first response's IMDb suggestions.
  // 2) Retry with the year stripped (the year filter is what emptied them),
  //    ignoring a movie BestGuess and taking the matching series instead.
  const resolveSeriesFallback = useCallback(
    async (fileName, firstGuess) => {
      const guessit = firstGuess?.guessit;
      if (!guessit || guessit.type !== 'episode') return null;

      let pick = pickSeriesFromSuggestions(firstGuess.imdb_suggestions, guessit);

      if (!pick) {
        const stripped = stripYearFromFilename(fileName, guessit.year);
        if (stripped) {
          addDebugInfo(`Episode guess empty, retrying without year: "${stripped}"`);
          try {
            const retry = await XmlRpcService.guessMovieFromStringWithRetry(stripped, addDebugInfo);
            const candidates = [
              ...(retry?.imdbid
                ? [{ imdbid: retry.imdbid, title: retry.title, year: retry.year, kind: retry.kind }]
                : []),
              ...(retry?.imdb_suggestions || []),
            ];
            pick = pickSeriesFromSuggestions(candidates, guessit);
          } catch (error) {
            addDebugInfo(`Year-stripped retry failed for ${fileName}: ${error.message}`);
          }
        }
      }

      if (!pick) return null;

      addDebugInfo(`📺 Series recovered from IMDb suggestions: ${pick.title} (${pick.year})`);
      return {
        imdbid: pick.imdbid,
        title: pick.title,
        year: pick.year,
        kind: 'tv series',
        reason: 'Series matched from IMDb suggestions',
        guessit,
      };
    },
    [addDebugInfo]
  );

  // Give a video the series the user picked earlier for the same show.
  // Returns true when a remembered pick applied.
  const applySeriesOverride = useCallback(
    (filePath, fileName, guessit) => {
      const override = findSeriesOverride(seriesOverrides.current, guessit);
      if (!override) return false;
      addDebugInfo(`📺 Using series picked earlier for ${fileName}: ${override.title}`);
      setMovieGuesses(prev => ({ ...prev, [filePath]: { ...override } }));
      if (override.imdbid) setTimeout(() => fetchFeaturesByImdbId(override.imdbid), 0);
      return true;
    },
    [addDebugInfo, fetchFeaturesByImdbId]
  );

  // Guess movie from filename with state tracking and deduplication
  const guessMovie = useCallback(
    async videoFile => {
      const filePath = videoFile.fullPath;
      const movieKey = getMovieKey(videoFile);

      // Check if already processing or failed
      if (processingFiles.current.has(filePath)) {
        addDebugInfo(`Movie guess already in progress for ${videoFile.name}, skipping`);
        return;
      }

      if (failedFiles.current.has(filePath)) {
        addDebugInfo(`Movie guess previously failed for ${videoFile.name}, skipping`);
        return;
      }

      // Check if already completed for this specific file
      if (movieGuesses[filePath] && typeof movieGuesses[filePath] === 'object') {
        addDebugInfo(`Movie already identified for ${videoFile.name}, skipping`);
        return;
      }

      // Check if we already have movie data for the same movie (deduplication)
      const existingMovieData = Object.entries(movieGuesses).find(([path, data]) => {
        if (typeof data === 'object' && data !== null && data.imdbid) {
          const existingKey = getMovieKey({ fullPath: path, name: path.split('/').pop() });
          return existingKey === movieKey;
        }
        return false;
      });

      if (existingMovieData) {
        const [existingPath, existingData] = existingMovieData;
        addDebugInfo(
          `Reusing movie identification from similar file: ${videoFile.name} -> ${existingData.title} (${existingData.year})`
        );
        setMovieGuesses(prev => ({
          ...prev,
          [filePath]: {
            ...existingData,
            reason: `Reused from: ${existingPath.split('/').pop()}`,
          },
        }));

        // BASIC: Fetch features for reused data (without episode detection)
        if (existingData.imdbid) {
          setTimeout(() => fetchFeaturesByImdbId(existingData.imdbid), 0);
          addDebugInfo(`Basic features fetching enabled for reused data: ${videoFile.name}`);
        }
        return;
      }

      // A show the user already identified by hand: reuse that pick.
      // Offline GuessIt answers without a server call when WASM is loaded;
      // otherwise the GuessIt data in the XML-RPC response is checked below.
      if (seriesOverrides.current.length > 0) {
        try {
          const guessit = await OfflineGuessItService.enhancedGuess(videoFile.name);
          if (applySeriesOverride(filePath, videoFile.name, guessit)) return;
        } catch {
          // WASM not ready yet; checked again after the XML-RPC call
        }
      }

      processingFiles.current.add(filePath);

      try {
        setMovieGuesses(prev =>
          isUserPick(prev[filePath]) ? prev : { ...prev, [filePath]: 'guessing' }
        );

        // First attempt: try with the actual filename
        let movieGuess = await XmlRpcService.guessMovieFromStringWithRetry(
          videoFile.name,
          addDebugInfo
        );

        if (applySeriesOverride(filePath, videoFile.name, movieGuess?.guessit)) return;

        // Check if we got a valid movie guess (not just an empty response)
        let isValidMovieGuess =
          movieGuess &&
          movieGuess.title &&
          movieGuess.title !== 'undefined' &&
          movieGuess.title.trim() !== '';

        // A filename GuessIt reads as an episode cannot be a movie. BestGuess
        // still returns one when a movie shares the show title ("Taxi
        // Driver" 1976 vs the 2021 series); treat that as no match so the
        // series is looked up in the suggestions instead.
        const isEpisodeFile = movieGuess?.guessit?.type === 'episode';
        if (isValidMovieGuess && isEpisodeFile && !isSeriesKind(movieGuess.kind)) {
          addDebugInfo(
            `Episode filename matched ${movieGuess.kind || 'a title'} "${movieGuess.title}" (${movieGuess.year}); looking for the series instead`
          );
          isValidMovieGuess = false;
        }

        // Episode fallback: no BestGuess for an episode filename usually means
        // a season-air year in the name filtered out the series. Recover the
        // series from the IMDb suggestions before trying the directory name.
        if (!isValidMovieGuess) {
          const seriesGuess = await resolveSeriesFallback(videoFile.name, movieGuess);
          if (seriesGuess) {
            movieGuess = seriesGuess;
            isValidMovieGuess = true;
          }
        }

        // Fallback attempt: if no match found OR invalid response, try with directory name
        if (!isValidMovieGuess) {
          const directoryName = extractDirectoryName(videoFile.fullPath);
          if (directoryName && directoryName !== videoFile.name) {
            addDebugInfo(
              `Primary guess failed, trying directory name fallback: "${directoryName}"`
            );
            movieGuess = await XmlRpcService.guessMovieFromStringWithRetry(
              directoryName,
              addDebugInfo
            );

            if (movieGuess) {
              // Mark that this was identified from directory
              movieGuess.reason = `Directory match: ${directoryName}`;
              addDebugInfo(
                `Movie identified from directory name: ${movieGuess.title} (${movieGuess.year})`
              );
            }
          }
        }

        // Final validation - check if we have a valid result
        let finalValidMovieGuess =
          movieGuess &&
          movieGuess.title &&
          movieGuess.title !== 'undefined' &&
          movieGuess.title.trim() !== '';

        // Same rule for the directory-name fallback: never a movie for an episode
        if (finalValidMovieGuess && isEpisodeFile && !isSeriesKind(movieGuess.kind)) {
          addDebugInfo(
            `Rejected ${movieGuess.kind || 'title'} "${movieGuess.title}" for episode file ${videoFile.name}`
          );
          finalValidMovieGuess = false;
        }

        // Add subtitle detection reason if this file has one
        if (finalValidMovieGuess && videoFile.detectionReason === 'parent-directory') {
          movieGuess.reason = `Subtitle parent directory: ${videoFile.name.replace(/\.[^/.]+$/, '')}`;
        }

        // The user may have picked a movie for this file (directly, or via a
        // sibling episode) while the server lookup was running; keep it.
        const pickedWhileGuessing = isUserPick(movieGuessesRef.current[filePath]);
        setMovieGuesses(prev =>
          isUserPick(prev[filePath])
            ? prev
            : { ...prev, [filePath]: finalValidMovieGuess ? movieGuess : 'no-match' }
        );
        if (pickedWhileGuessing) {
          addDebugInfo(`Keeping the user pick for ${videoFile.name}; discarding server guess`);
          return;
        }

        if (finalValidMovieGuess) {
          addDebugInfo(`🎬 ${movieGuess.title} (${movieGuess.year})`);

          // SAFE: Fetch features if we have an IMDb ID and start episode detection for TV series
          if (movieGuess.imdbid) {
            setTimeout(() => fetchFeaturesByImdbId(movieGuess.imdbid), 0);

            // For TV series, schedule episode detection after a delay
            if (movieGuess.kind === 'tv series') {
              setTimeout(() => {
                createEpisodeMovieData(movieGuess, filePath, videoFile.name).catch(error => {
                  addDebugInfo(`Episode detection failed for ${videoFile.name}: ${error.message}`);
                });
              }, 1500); // Longer delay to ensure initial state is settled
            }
          }
        } else {
          addDebugInfo(`No valid movie match found for ${videoFile.name} or its directory`);
        }
      } catch (error) {
        addDebugInfo(`Movie guess failed for ${videoFile.name}: ${error.message}`);
        failedFiles.current.add(filePath);
        setMovieGuesses(prev =>
          isUserPick(prev[filePath]) ? prev : { ...prev, [filePath]: 'error' }
        );
      } finally {
        processingFiles.current.delete(filePath);
      }
    },
    [
      addDebugInfo,
      fetchFeaturesByImdbId,
      movieGuesses,
      extractDirectoryName,
      getMovieKey,
      createEpisodeMovieData,
      resolveSeriesFallback,
      applySeriesOverride,
    ]
  );

  // Process complete movie analysis (hash + guess + file info)
  const processMovieGuess = useCallback(
    async videoFile => {
      const filePath = videoFile.fullPath;

      // Prevent duplicate processing
      if (processingFiles.current.has(filePath + '_processing')) {
        addDebugInfo(`Movie processing already in progress for ${videoFile.name}, skipping`);
        return;
      }

      processingFiles.current.add(filePath + '_processing');

      try {
        addDebugInfo(`Processing video file: ${videoFile.name}`);

        // Only start movie guess, don't wait for it
        setTimeout(() => {
          guessMovie(videoFile).catch(error => {
            addDebugInfo(`Delayed movie guess failed for ${videoFile.name}: ${error.message}`);
          });
        }, 100);

        addDebugInfo(`Initiated movie guess for ${videoFile.name}`);
      } catch (error) {
        addDebugInfo(`Error initiating movie processing for ${videoFile.name}: ${error.message}`);
        throw error;
      } finally {
        processingFiles.current.delete(filePath + '_processing');
      }
    },
    [addDebugInfo, guessMovie]
  );

  // Process movie guess for subtitle files (orphaned subtitles)
  const processSubtitleMovieGuess = useCallback(
    async subtitleFile => {
      const filePath = subtitleFile.fullPath;

      // Prevent duplicate processing
      if (processingFiles.current.has(filePath + '_processing')) {
        addDebugInfo(
          `Subtitle movie processing already in progress for ${subtitleFile.name}, skipping`
        );
        return;
      }

      processingFiles.current.add(filePath + '_processing');

      try {
        // Get the best name for movie detection (use parent directory for generic names)
        const detectionName = getBestMovieDetectionName(subtitleFile);
        const originalName = subtitleFile.name.replace(/\.[^/.]+$/, ''); // Remove extension

        // Log what name we're using for detection
        if (detectionName !== originalName) {
          addDebugInfo(
            `Using parent directory "${detectionName}" for generic subtitle "${originalName}"`
          );
        }

        // Use the same approach as video files - just call guessMovie directly
        // This will use XML-RPC which already handles episodes correctly
        const modifiedSubtitleFile = {
          ...subtitleFile,
          name: detectionName + '.srt', // Add .srt extension for processing
          detectionReason: detectionName !== originalName ? 'parent-directory' : 'filename',
        };

        // Start movie guess for subtitle - same as video file processing
        setTimeout(() => {
          guessMovie(modifiedSubtitleFile).catch(error => {
            addDebugInfo(`Subtitle movie guess failed for ${subtitleFile.name}: ${error.message}`);
          });
        }, 100);

        addDebugInfo(
          `🎬 ${subtitleFile.name}${detectionName !== originalName ? ` -> ${detectionName}` : ''}`
        );
      } catch (error) {
        addDebugInfo(
          `Error initiating movie processing for subtitle ${subtitleFile.name}: ${error.message}`
        );
        throw error;
      } finally {
        processingFiles.current.delete(filePath + '_processing');
      }
    },
    [addDebugInfo, guessMovie]
  );

  // Clear processing state for a file
  const clearProcessingState = useCallback(filePath => {
    processingFiles.current.delete(filePath);
    processingFiles.current.delete(filePath + '_processing');
    failedFiles.current.delete(filePath);
  }, []);

  // Clear all state (for fresh file drops)
  const clearAllState = useCallback(() => {
    setMovieGuesses({});
    setFeaturesByImdbId({});
    setFeaturesLoading({});
    processingFiles.current.clear();
    failedFiles.current.clear();
    seriesOverrides.current = [];
  }, []);

  // Get processing status
  const getProcessingStatus = useCallback(
    filePath => {
      return {
        isProcessing: processingFiles.current.has(filePath),
        hasFailed: failedFiles.current.has(filePath),
        isComplete: movieGuesses[filePath] && typeof movieGuesses[filePath] === 'object',
      };
    },
    [movieGuesses]
  );

  return {
    movieGuesses,
    featuresByImdbId,
    featuresLoading,
    processMovieGuess,
    processSubtitleMovieGuess, // New function for subtitle movie guessing
    calculateHash,
    guessMovie,
    fetchFeaturesByImdbId,
    clearProcessingState,
    clearAllState,
    getProcessingStatus,
    setMovieGuess, // New function for manual movie setting
    rememberSeriesPick,
    forgetSeriesPick,
  };
};
