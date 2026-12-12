import React, { useState } from 'react';

/**
 * Lists videos that detection could not identify, grouped by show, with one
 * IMDb ID field per group. Entering the ID once identifies every file in the
 * group, instead of searching on each video card.
 */
export const BulkIdentifyPanel = ({ groups, onApply, colors, isDark }) => {
  const [inputs, setInputs] = useState({});
  const [busy, setBusy] = useState({});
  const [errors, setErrors] = useState({});

  if (!groups || groups.length === 0) return null;

  const scrollToVideo = path => {
    const element = document.getElementById(`movie-${path.replace(/[^a-zA-Z0-9]/g, '-')}`);
    element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleApply = async group => {
    const value = (inputs[group.key] || '').trim();
    if (!value) return;

    setBusy(prev => ({ ...prev, [group.key]: true }));
    setErrors(prev => ({ ...prev, [group.key]: null }));
    try {
      await onApply(group, value);
      setInputs(prev => ({ ...prev, [group.key]: '' }));
    } catch (error) {
      setErrors(prev => ({ ...prev, [group.key]: error.message }));
    } finally {
      setBusy(prev => ({ ...prev, [group.key]: false }));
    }
  };

  return (
    <div
      className="rounded-lg p-4 mt-6"
      style={{
        backgroundColor: isDark ? '#3a3a3a' : '#f8f9fa',
        border: `1px solid ${colors.border}`,
      }}
    >
      <h4 className="font-semibold mb-1" style={{ color: colors.text }}>
        🔎 Identify unmatched files
      </h4>
      <p className="text-sm mb-3" style={{ color: colors.textSecondary }}>
        Enter an IMDb ID or IMDb URL once for each show. For a TV show, use the series ID; every
        episode gets its own episode from its filename.
      </p>

      <ul className="space-y-3">
        {groups.map(group => (
          <li key={group.key}>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => scrollToVideo(group.paths[0])}
                className="text-left text-sm font-medium hover:underline flex-1 min-w-[12rem]"
                style={{ color: colors.link }}
                title={group.paths.map(path => path.split('/').pop()).join('\n')}
              >
                {group.label}
                <span style={{ color: colors.textMuted }}>
                  {' '}
                  · {group.paths.length} {group.isSeries ? 'episode' : 'file'}
                  {group.paths.length === 1 ? '' : 's'}
                </span>
              </button>
              <input
                type="text"
                value={inputs[group.key] || ''}
                onChange={event =>
                  setInputs(prev => ({ ...prev, [group.key]: event.target.value }))
                }
                onKeyDown={event => {
                  if (event.key === 'Enter') handleApply(group);
                }}
                placeholder="tt13759970 or IMDb URL"
                aria-label={`IMDb ID for ${group.label}`}
                className="px-3 py-1.5 rounded text-sm w-56"
                style={{
                  backgroundColor: colors.cardBackground,
                  color: colors.text,
                  border: `1px solid ${colors.border}`,
                }}
                disabled={busy[group.key]}
              />
              <button
                type="button"
                onClick={() => handleApply(group)}
                disabled={busy[group.key] || !(inputs[group.key] || '').trim()}
                className="px-3 py-1.5 rounded text-sm font-medium disabled:opacity-50"
                style={{ backgroundColor: colors.link, color: '#fff' }}
              >
                {busy[group.key] ? 'Looking up…' : `Apply to ${group.paths.length}`}
              </button>
            </div>
            {errors[group.key] && (
              <p className="text-sm mt-1" style={{ color: colors.error }}>
                {errors[group.key]}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};
