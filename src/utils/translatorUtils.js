/**
 * Rules for the "translator" upload field, shared by the upload options and
 * the default set in Config.
 */

// Letters, digits, underscore, dot, hyphen, space and round brackets, so a
// name can carry its studio: "Michiel Nijenhuis (Iyuno)".
export const TRANSLATOR_REGEX = /^[\w.\-() ]{3,32}$/;

export const TRANSLATOR_RULE_TEXT =
  'Translator must be 3-32 characters: letters, numbers, hyphen, underscore, dot, space and ( ) only';

export const TRANSLATOR_PLACEHOLDER = 'Who translated the subtitles (3-32 chars, a-Z 0-9 -_.() )';

/**
 * @param {string} value
 * @returns {string} An error message, or '' when the value is valid (empty is valid).
 */
export const validateTranslator = value => {
  if (!value) return '';
  return TRANSLATOR_REGEX.test(value) ? '' : TRANSLATOR_RULE_TEXT;
};
