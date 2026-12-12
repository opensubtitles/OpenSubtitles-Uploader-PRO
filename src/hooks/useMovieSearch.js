import React from 'react';
import {
  extractImdbId,
  fetchImdbSuggest,
  searchFeaturesByImdb,
  searchFeaturesByQuery,
} from '../services/imdbLookup.js';

/**
 * Shared movie search hook for both MatchedPairs and OrphanedSubtitles
 * Provides consistent movie search functionality across components
 */
export const useMovieSearch = onMovieChange => {
  const [openMovieSearch, setOpenMovieSearch] = React.useState(null);
  const [movieSearchQuery, setMovieSearchQuery] = React.useState('');
  const [movieSearchResults, setMovieSearchResults] = React.useState([]);
  const [movieSearchLoading, setMovieSearchLoading] = React.useState(false);
  const [movieUpdateLoading, setMovieUpdateLoading] = React.useState({});

  // Clear search state when closing
  const closeMovieSearch = () => {
    setOpenMovieSearch(null);
    setMovieSearchQuery('');
    setMovieSearchResults([]);
  };

  // Check if input looks like an IMDB ID
  const isImdbInput = input => extractImdbId(input) !== null;

  // Debounced movie search
  React.useEffect(() => {
    if (!movieSearchQuery.trim()) {
      setMovieSearchResults([]);
      return;
    }

    const timeoutId = setTimeout(async () => {
      setMovieSearchLoading(true);
      try {
        const query = movieSearchQuery.trim();
        const imdbId = extractImdbId(query);

        // Best-effort suggest_imdb.php call. Wrapped in its own try so that
        // a network error or non-JSON body (the endpoint now sits behind
        // the Anubis bot challenge — returns HTTP 307 to /.within.website/
        // for any User-Agent, including real browsers, so JSON.parse throws)
        // does not skip the .com features fallback (forum #55008).
        const fetchSuggest = fetchImdbSuggest;

        if (imdbId) {
          const suggest = await fetchSuggest(imdbId);
          if (suggest && suggest.length > 0) {
            setMovieSearchResults(suggest);
          } else {
            // suggest is blocked / empty — try .com /features by imdb id.
            const fallback = await searchFeaturesByImdb(imdbId);
            setMovieSearchResults(fallback);
          }
        } else {
          // Regular text search.
          const suggest = await fetchSuggest(encodeURIComponent(query));
          if (suggest && suggest.length > 0) {
            setMovieSearchResults(suggest);
          } else {
            // Text-mode fallback to .com /features?query=...
            const fallback = await searchFeaturesByQuery(query);
            setMovieSearchResults(fallback);
          }
        }
      } catch (error) {
        console.error('Movie search error:', error);
        setMovieSearchResults([]);
      } finally {
        setMovieSearchLoading(false);
      }
    }, 300); // 300ms debounce

    return () => clearTimeout(timeoutId);
  }, [movieSearchQuery]);

  // Click outside to close movie search
  React.useEffect(() => {
    const handleClickOutside = event => {
      if (openMovieSearch && !event.target.closest('[data-movie-search]')) {
        closeMovieSearch();
      }
    };

    if (openMovieSearch) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [openMovieSearch]);

  // Handle opening movie search
  const handleOpenMovieSearch = React.useCallback(
    itemPath => {
      setOpenMovieSearch(openMovieSearch === itemPath ? null : itemPath);
    },
    [openMovieSearch]
  );

  // Handle movie search input
  const handleMovieSearch = query => {
    setMovieSearchQuery(query);
  };

  // Handle movie selection from search results
  const handleMovieSelect = async (itemPath, movie) => {
    // Close search interface
    closeMovieSearch();

    // Set loading state
    setMovieUpdateLoading(prev => ({ ...prev, [itemPath]: true }));

    try {
      // Create new movie guess object
      const newMovieGuess = {
        imdbid: movie.id,
        title: movie.name,
        year: movie.year,
        kind: movie.kind,
        reason: 'User selected',
      };

      // Call the parent component's movie change handler
      if (onMovieChange) {
        await onMovieChange(itemPath, newMovieGuess);
      }

      console.log('Movie updated successfully:', newMovieGuess);
    } catch (error) {
      console.error('Error updating movie:', error);
    } finally {
      // Clear loading state
      setMovieUpdateLoading(prev => ({ ...prev, [itemPath]: false }));
    }
  };

  return {
    // State
    openMovieSearch,
    movieSearchQuery,
    movieSearchResults,
    movieSearchLoading,
    movieUpdateLoading,

    // Actions
    handleOpenMovieSearch,
    handleMovieSearch,
    handleMovieSelect,
    closeMovieSearch,

    // Utilities
    extractImdbId,
    isImdbInput,
  };
};
