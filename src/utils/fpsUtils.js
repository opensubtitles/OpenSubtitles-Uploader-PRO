/**
 * Frame-rate helpers shared by the FPS pickers and the upload service.
 */

export const FPS_OPTIONS = [
  { value: '23.976', label: '23.976 FPS - NTSC Film' },
  { value: '24', label: '24 FPS - Cinema' },
  { value: '25', label: '25 FPS - PAL' },
  { value: '29.97', label: '29.97 FPS - NTSC' },
  { value: '30', label: '30 FPS - True NTSC' },
  { value: '47.952', label: '47.952 FPS - Double NTSC' },
  { value: '48', label: '48 FPS - HFR' },
  { value: '50', label: '50 FPS - PAL HFR' },
  { value: '59.94', label: '59.94 FPS - NTSC HFR' },
  { value: '60', label: '60 FPS - True HFR' },
  { value: '100', label: '100 FPS - Double PAL' },
  { value: '119.88', label: '119.88 FPS - Double NTSC' },
  { value: '120', label: '120 FPS - UHFR' },
];

const isUsableFps = fps => {
  const number = Number(fps);
  return fps !== '' && fps !== null && fps !== undefined && Number.isFinite(number) && number > 0;
};

/**
 * Metadata for a video with a frame rate the user picked by hand. The frame
 * count follows the new rate, since the server reads both. Without an
 * override the extracted metadata is returned unchanged.
 */
export const applyFpsOverride = (metadata, fps) => {
  if (!isUsableFps(fps)) return metadata;

  const base = metadata || {};
  const movietimems = Number(base.movietimems);
  const movieframes =
    Number.isFinite(movietimems) && movietimems > 0
      ? Math.round((movietimems / 1000) * Number(fps))
      : undefined;

  return {
    ...base,
    fps: String(fps),
    moviefps: String(fps),
    movieframes,
  };
};

/**
 * The movietimems / moviefps / movieframes fields for an upload request,
 * leaving out any the video does not have. XML-RPC would otherwise send an
 * absent value as the string "undefined".
 */
export const videoMetadataParams = metadata => {
  if (!metadata) return {};
  const params = {};
  ['movietimems', 'moviefps', 'movieframes'].forEach(key => {
    const value = metadata[key];
    if (value !== undefined && value !== null && value !== '') params[key] = String(value);
  });
  return params;
};
