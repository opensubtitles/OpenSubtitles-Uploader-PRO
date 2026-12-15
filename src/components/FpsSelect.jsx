import React from 'react';
import { FPS_OPTIONS } from '../utils/fpsUtils.js';

/**
 * Frame-rate picker. An empty value means "no manual choice": the upload then
 * uses the rate read from the video, if there is one.
 */
export const FpsSelect = ({ value = '', onChange, detectedFps, colors, isDark, label = 'FPS' }) => {
  const detected = detectedFps ? String(detectedFps) : '';
  const isOverride = value !== '' && value !== detected;
  const knownValues = FPS_OPTIONS.map(option => option.value);

  return (
    <label className="inline-flex items-center gap-1 text-xs" title="Frame rate sent with the upload">
      <span style={{ color: colors.textSecondary }}>📽️ {label}:</span>
      <select
        value={value}
        onChange={event => onChange(event.target.value)}
        className="rounded px-1 py-0.5 text-xs focus:outline-none focus:ring-1"
        style={{
          backgroundColor: isDark ? '#3a3a3a' : '#f8f9fa',
          color: colors.text,
          border: `1px solid ${isOverride ? colors.warning || '#ffc107' : colors.border}`,
        }}
      >
        <option value="">{detected ? `Detected (${detected})` : 'Not set'}</option>
        {value && !knownValues.includes(value) && <option value={value}>{value} FPS</option>}
        {FPS_OPTIONS.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
};
