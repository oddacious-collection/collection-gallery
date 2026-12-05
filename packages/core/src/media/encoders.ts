/**
 * How much more data the admin gives a browser's H.264 encoder (D-75).
 *
 * Firefox (tested: Firefox 161 on Windows, 2026-11-29) puts most of a clip's
 * data into its first one or two seconds and then starves the next several,
 * whatever the settings (variable or constant bitrate, real-time mode,
 * quantizer, keyframe interval, software or hardware). At the normal bitrate the
 * starved seconds are blocky. At twice the bitrate, in constant mode, they get
 * about as much as the source has, and the owner judged the result fine by eye.
 * Edge 158 encoded the same clip evenly at the normal bitrate. Playing videos in
 * Firefox is fine; only making them is affected.
 *
 * Firefox on iPhone and iPad ("FxiOS") uses Safari's engine and isn't affected.
 */
export interface EncoderTuning {
  /** Multiplies the target bitrate (the file size cap still applies). */
  bitrateFactor: number;
  bitrateMode: 'constant' | 'variable';
}

export function encoderTuning(userAgent: string): EncoderTuning {
  return /\bFirefox\/\d/.test(userAgent)
    ? { bitrateFactor: 2, bitrateMode: 'constant' }
    : { bitrateFactor: 1, bitrateMode: 'variable' };
}
