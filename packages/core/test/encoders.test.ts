/** Extra data for browsers whose video encoder starves parts of a clip (D-75). */
import { describe, expect, it } from 'vitest';
import { encoderTuning } from '../src/media/encoders.ts';

describe('video encoder tuning (D-75)', () => {
  it('gives Firefox on computers and Android twice the bitrate, constant', () => {
    for (const ua of [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:161.0) Gecko/20100101 Firefox/161.0',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 15.7; rv:161.0) Gecko/20100101 Firefox/161.0',
      'Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0',
      'Mozilla/5.0 (Android 16; Mobile; rv:161.0) Gecko/161.0 Firefox/161.0',
    ]) {
      expect(encoderTuning(ua), ua).toEqual({ bitrateFactor: 2, bitrateMode: 'constant' });
    }
  });

  it('leaves Edge, Chrome, Safari and Firefox on iPhone (Safari engine) as they are', () => {
    for (const ua of [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/161.0 Mobile/15E148 Safari/605.1.15',
    ]) {
      expect(encoderTuning(ua), ua).toEqual({ bitrateFactor: 1, bitrateMode: 'variable' });
    }
  });
});
