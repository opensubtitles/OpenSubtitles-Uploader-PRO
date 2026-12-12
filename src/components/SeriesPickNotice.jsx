import React, { useEffect } from 'react';

/**
 * Floating notice shown after one pick was applied to several videos.
 *
 * - Says how many other videos got the pick, with Undo.
 * - When other episodes of the same show were matched automatically to
 *   something else, offers to apply the pick to them too (never silently).
 *
 * Hides itself after 20 seconds unless it is still asking a question.
 */
export const SeriesPickNotice = ({ notice, onUndo, onApplyOffer, onDismiss, colors }) => {
  const hasOffer = Boolean(notice?.offer?.length);

  useEffect(() => {
    if (!notice || hasOffer) return undefined;
    const timer = setTimeout(onDismiss, 20000);
    return () => clearTimeout(timer);
  }, [notice, hasOffer, onDismiss]);

  if (!notice) return null;

  const { guess, applied = [], offer = [], bulk } = notice;
  const name = `${guess.title}${guess.year ? ` (${guess.year})` : ''}`;
  const noun = bulk ? 'file' : 'other episode';
  const plural = count => (count === 1 ? '' : 's');

  const buttonStyle = filled => ({
    backgroundColor: filled ? colors.link : 'transparent',
    color: filled ? '#fff' : colors.link,
    border: `1px solid ${colors.link}`,
  });

  return (
    <div
      role="status"
      className="fixed bottom-6 right-6 z-50 max-w-md rounded-lg p-4 shadow-lg text-sm"
      style={{
        backgroundColor: colors.cardBackground,
        border: `1px solid ${colors.border}`,
        color: colors.text,
      }}
    >
      <div className="flex items-start gap-3">
        <span aria-hidden="true">📺</span>
        <div className="flex-1 space-y-2">
          {applied.length > 0 && (
            <p>
              Applied <strong>{name}</strong> to {applied.length} {noun}
              {plural(applied.length)}.
            </p>
          )}
          {hasOffer && (
            <p style={{ color: colors.textSecondary }}>
              {offer.length} more episode{plural(offer.length)} of this show{' '}
              {offer.length === 1 ? 'was' : 'were'} matched automatically to a different title.
              Use <strong>{name}</strong> for {offer.length === 1 ? 'it' : 'them'} too?
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {hasOffer && (
              <button
                type="button"
                onClick={onApplyOffer}
                className="px-3 py-1 rounded font-medium"
                style={buttonStyle(true)}
              >
                Apply to {offer.length} more
              </button>
            )}
            {applied.length > 0 && (
              <button
                type="button"
                onClick={onUndo}
                className="px-3 py-1 rounded font-medium"
                style={buttonStyle(false)}
              >
                Undo
              </button>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="leading-none"
          style={{ color: colors.textMuted }}
        >
          ✕
        </button>
      </div>
    </div>
  );
};
