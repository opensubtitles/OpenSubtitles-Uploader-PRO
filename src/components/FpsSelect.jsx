import React from 'react';
import { FPS_OPTIONS } from '../utils/fpsUtils.js';

/**
 * Inline frame-rate picker, styled like the other metadata chips. An empty
 * value means "no manual choice": the upload then uses the rate read from the
 * video, or sends none when it could not be read.
 */
export const FpsSelect = ({ value = '', onChange, detectedFps, colors, isDark, label }) => {
  const detected = detectedFps ? String(detectedFps) : '';
  const isOverride = value !== '' && value !== detected;
  const knownValues = FPS_OPTIONS.map(option => option.value);
  const accent = colors.warning || '#ffc107';

  const title = isOverride
    ? `Frame rate set by hand${detected ? ` (detected: ${detected})` : ''}. Choose "${detected || 'not set'}" to undo.`
    : detected
      ? 'Frame rate read from the video. Change it if the subtitle was timed for another rate.'
      : 'Frame rate could not be read. Pick the rate the subtitle was timed for.';

  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap" title={title}>
      📽️
      {label && <span>{label}</span>}
      <select
        value={value}
        onChange={event => onChange(event.target.value)}
        aria-label="Frame rate"
        className="cursor-pointer rounded px-1 text-sm focus:outline-none focus:ring-1"
        style={{
          appearance: 'none',
          WebkitAppearance: 'none',
          backgroundColor: isOverride ? `${accent}22` : 'transparent',
          color: isOverride ? accent : 'inherit',
          fontWeight: isOverride ? 600 : 'inherit',
          border: 'none',
          borderBottom: `1px dashed ${isOverride ? accent : colors.textMuted || colors.border}`,
          borderRadius: 0,
          padding: '0 2px',
        }}
      >
        <option value="" style={{ color: colors.text, backgroundColor: isDark ? '#2a2a2a' : '#fff' }}>
          {detected || 'not set'}
        </option>
        {value && !knownValues.includes(value) && <option value={value}>{value}</option>}
        {FPS_OPTIONS.filter(option => option.value !== detected).map(option => (
          <option
            key={option.value}
            value={option.value}
            title={option.label}
            style={{ color: colors.text, backgroundColor: isDark ? '#2a2a2a' : '#fff' }}
          >
            {option.value}
          </option>
        ))}
      </select>
      FPS
    </span>
  );
};
