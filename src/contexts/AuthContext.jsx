import React, { createContext, useContext, useEffect, useState } from 'react';
import authService from '../services/authService.js';
import { SessionManager } from '../services/sessionManager.js';
import { startSessionKeepAlive, stopSessionKeepAlive } from '../services/sessionKeepAlive.js';
import { detectSession, logSessionDetection, SessionSource } from '../utils/sessionUtils.js';
import {
  persistAuthData,
  persistKeepLoggedInPreference,
  persistRememberedUsername,
} from '../utils/authStorage.js';
import { initSecureTokenStore } from '../utils/secureTokenStore.js';

/**
 * Authentication context for managing login state across the application
 */
const AuthContext = createContext();

/**
 * Minimum idle gap before a refocus triggers a fresh GetUserInfo. Short enough
 * to catch a dead session soon after wake, long enough that ordinary tab
 * switching costs nothing.
 */
const REVALIDATE_AFTER_IDLE_MS = 5 * 60 * 1000;

/**
 * Hook to use authentication context
 * @returns {Object} Authentication context value
 */
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

/**
 * Authentication provider component
 * @param {Object} props - Component props
 * @param {React.ReactNode} props.children - Child components
 */
export const AuthProvider = ({ children }) => {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // Set when a session could not be verified because the server was
  // unreachable. Distinct from being logged out: the credentials are still on
  // disk and deserve another attempt once connectivity returns.
  const [needsRecheck, setNeedsRecheck] = useState(false);
  // Set when the server rejected a session the app had believed in (at launch,
  // after idle, or on a keep-alive ping). The UI answers it by opening the
  // login form once; it is not set for a first-time user who never logged in.
  const [sessionExpired, setSessionExpired] = useState(false);

  // Initialize authentication on component mount
  useEffect(() => {
    const initAuth = async () => {
      try {
        // The token lives in the system keychain on desktop; load it before
        // anything below reads it synchronously.
        await initSecureTokenStore();

        // Use unified session detection system
        const sessionDetection = logSessionDetection('AuthContext Initialization');

        if (sessionDetection.sessionId) {
          const sessionId = sessionDetection.sessionId;

          // Check if the session ID is valid by calling GetUserInfo
          const { userData: userInfo, unreachable } = await authService.checkAuthStatus(sessionId);

          if (userInfo) {
            // Valid session - user is already logged in on OpenSubtitles.org
            setIsAuthenticated(true);
            setUser(userInfo);
            setToken(sessionId);
            console.log('✅ Valid session authenticated');
            console.log('✅ User data:', userInfo);
            console.log('✅ User:', userInfo.UserNickName);
            console.log('✅ Rank:', userInfo.UserRank);

            // Store for future use, including the nickname for the login form.
            // Storage failure must not undo the state set above - the session
            // is already verified and valid for this run.
            persistAuthData(sessionId, userInfo);

            // If session came from URL, ensure it's stored by SessionManager
            if (sessionDetection.source === SessionSource.URL_PARAMETER) {
              SessionManager.storeSessionId(sessionId);
            }
          } else if (unreachable) {
            // The server never gave a verdict (offline, 5xx, bot challenge).
            // Leave the stored session in place so it can be retried.
            console.warn('⚠️ Could not verify session - keeping it for the next attempt');
            setIsAuthenticated(false);
            setUser(null);
            setToken(null);
            setNeedsRecheck(true);
          } else {
            // Invalid session ID
            console.log('❌ Invalid session ID');
            setIsAuthenticated(false);
            setUser(null);
            setToken(null);
            // Clear invalid stored session
            SessionManager.clearStoredSession();
            if (sessionDetection.source === SessionSource.STORED_TOKEN) {
              setSessionExpired(true);
            }
          }
        } else {
          // No URL parameter, try to restore from localStorage
          const restored = await authService.restoreAuthFromStorage();
          if (restored) {
            // Check if the restored session is still valid
            const { userData: userInfo, unreachable } = await authService.checkAuthStatus();

            if (userInfo) {
              // Valid session restored
              setIsAuthenticated(true);
              setUser(userInfo);
              setToken(authService.getToken());
              console.log('✅ Valid session restored');
            } else if (unreachable) {
              // Same as above: no verdict, so keep the stored session and retry.
              console.warn('⚠️ Could not verify stored session - keeping it for the next attempt');
              setIsAuthenticated(false);
              setUser(null);
              setToken(null);
              setNeedsRecheck(true);
            } else {
              // Invalid session, user needs to login
              console.log('❌ Stored session is invalid, user needs to login');
              setIsAuthenticated(false);
              setUser(null);
              setToken(null);
              setSessionExpired(true);
            }
          } else {
            // No stored session, user needs to login
            setIsAuthenticated(false);
            setUser(null);
            setToken(null);
          }
        }
      } catch (error) {
        console.error('❌ Failed to initialize authentication:', error);
        console.error('❌ Error stack:', error.stack);
        setError(`Auth initialization failed: ${error.message}`);
        setIsAuthenticated(false);
        setUser(null);
        setToken(null);
      } finally {
        setLoading(false);
      }
    };

    initAuth();
  }, []);

  // Retry a session check that failed because the server was unreachable.
  // Without this, one bad moment at launch would leave the app logged out - and
  // keep-alive disabled - until the user restarts it.
  useEffect(() => {
    if (!needsRecheck) {
      return undefined;
    }

    const retry = async () => {
      // Re-detect rather than trusting service state: the failed attempt may
      // have come from a URL `sid` that was never promoted to this.token.
      const detected = detectSession();
      const { userData, unreachable } = await authService.checkAuthStatus(
        detected.sessionId || null
      );

      if (userData) {
        setIsAuthenticated(true);
        setUser(userData);
        setToken(authService.getToken());
        setNeedsRecheck(false);
        console.log('✅ Session verified on retry');
      } else if (!unreachable) {
        // Server answered this time and rejected it - stop retrying.
        setNeedsRecheck(false);
      }
    };

    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [needsRecheck]);

  // Revalidate after the app has been idle or hidden. Keep-alive cannot cover
  // this: a suspended machine stops firing timers, and on wake NoOperation
  // answers 200 OK even for a token the server has already dropped. Only a
  // fresh GetUserInfo can tell, and it must skip the one-hour cache.
  useEffect(() => {
    if (!isAuthenticated) {
      return undefined;
    }

    let lastCheckedAt = Date.now();

    const revalidate = async () => {
      if (document.visibilityState !== 'visible') {
        return;
      }

      // Don't re-hit the API on every tab switch - only after a gap long enough
      // for the session to plausibly have died.
      if (Date.now() - lastCheckedAt < REVALIDATE_AFTER_IDLE_MS) {
        return;
      }
      lastCheckedAt = Date.now();

      const { userData, unreachable } = await authService.checkAuthStatus(null, {
        forceFresh: true,
      });

      if (userData) {
        setUser(userData);
        setToken(authService.getToken());
      } else if (unreachable) {
        setNeedsRecheck(true);
      } else {
        console.log('❌ Session expired while the app was idle');
        setIsAuthenticated(false);
        setUser(null);
        setToken(null);
        setSessionExpired(true);
      }
    };

    document.addEventListener('visibilitychange', revalidate);
    window.addEventListener('focus', revalidate);

    return () => {
      document.removeEventListener('visibilitychange', revalidate);
      window.removeEventListener('focus', revalidate);
    };
  }, [isAuthenticated]);

  // Keep the OpenSubtitles session from expiring while the app is open.
  // The server drops an idle session after 24 hours (30 days with "Keep me
  // logged in"); NoOperation resets that window. Only runs while
  // authenticated, and stops on logout or unmount. A 401 from the ping means
  // the session was ended elsewhere (password change, "log out all devices"):
  // drop the token and ask for a login.
  useEffect(() => {
    if (!isAuthenticated || !token) {
      stopSessionKeepAlive();
      return undefined;
    }

    const handleRejected = async rejectedToken => {
      // A newer login may have replaced the token while the ping was in flight.
      if (authService.getToken() && authService.getToken() !== rejectedToken) {
        return;
      }
      console.log('❌ Server ended the session - please log in again');
      await authService.clearAuthData();
      setIsAuthenticated(false);
      setUser(null);
      setToken(null);
      setSessionExpired(true);
    };

    // Read the token at ping time rather than closing over it, so a token
    // refreshed mid-session is picked up without restarting the timer.
    return startSessionKeepAlive(() => authService.getToken() || token, undefined, {
      onUnauthorized: handleRejected,
    });
  }, [isAuthenticated, token]);

  /**
   * Login with username and password
   * @param {string} username - Username
   * @param {string} password - Password
   * @param {string} language - Language code (default: 'en')
   * @param {object} [options]
   * @param {boolean} [options.remember=false] - "Keep me logged in"
   * @returns {Promise<Object>} Login result
   */
  const login = async (username, password, language = 'en', { remember = false } = {}) => {
    try {
      setLoading(true);
      setError(null);

      persistKeepLoggedInPreference(remember);
      const result = await authService.loginWithHash(username, password, language, { remember });

      if (result.success) {
        setSessionExpired(false);
        setIsAuthenticated(true);
        setUser(result.userData);
        setToken(result.token);
        console.log('✅ Login successful:', result.userData.UserNickName);

        // Remember username for future logins
        persistRememberedUsername(result.userData.UserNickName);

        return result;
      } else {
        setError(result.message || 'Login failed');
        console.error('❌ Login failed:', result.error);
        return result;
      }
    } catch (error) {
      const errorMessage = error.message || 'Login failed';
      setError(errorMessage);
      console.error('❌ Login error:', error);
      return { success: false, error: errorMessage };
    } finally {
      setLoading(false);
    }
  };

  /**
   * Logout current user
   * @returns {Promise<Object>} Logout result
   */
  const logout = async () => {
    try {
      setLoading(true);
      setError(null);

      const result = await authService.logout();

      // Clear state regardless of API response
      setIsAuthenticated(false);
      setUser(null);
      setToken(null);

      console.log('✅ Logout completed');

      return result;
    } catch (error) {
      const errorMessage = error.message || 'Logout failed';
      setError(errorMessage);
      console.error('❌ Logout error:', error);
      return { success: false, error: errorMessage };
    } finally {
      setLoading(false);
    }
  };

  /**
   * Check if current user is anonymous
   * @returns {boolean} True if anonymous user
   */
  const isAnonymous = () => {
    return authService.isAnonymous();
  };

  /**
   * Get user's preferred languages
   * @returns {string[]} Array of language codes
   */
  const getUserPreferredLanguages = () => {
    return authService.getUserPreferredLanguages();
  };

  /**
   * Clear authentication error
   */
  const clearError = () => {
    setError(null);
  };

  /**
   * Refresh authentication token
   * @returns {Promise<Object>} Refresh result
   */
  const refreshAuth = async () => {
    try {
      setLoading(true);
      setError(null);

      // If we have a user, try to re-login with same credentials
      if (user && !isAnonymous()) {
        // Note: We can't re-login with original credentials since we don't store them
        // This would require the user to login again
        setError('Please login again to refresh your session');
        return { success: false, error: 'Session expired' };
      } else {
        // For anonymous users, clear auth state - can't refresh without credentials
        setIsAuthenticated(false);
        setUser(null);
        setToken(null);
        return { success: false, error: 'Session expired, please login again' };
      }
    } catch (error) {
      const errorMessage = error.message || 'Failed to refresh authentication';
      setError(errorMessage);
      console.error('❌ Auth refresh error:', error);
      return { success: false, error: errorMessage };
    } finally {
      setLoading(false);
    }
  };

  // Context value
  const value = {
    // State
    isAuthenticated,
    user,
    token,
    loading,
    error,
    sessionExpired,

    // Methods
    login,
    logout,
    isAnonymous,
    getUserPreferredLanguages,
    clearError,
    refreshAuth,
    acknowledgeSessionExpired: () => setSessionExpired(false),

    // Utility
    authService,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
