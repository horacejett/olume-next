import { describe, expect, it } from 'vitest';

import { isClaudeInvalidImageError, PI_IMAGE_INPUT_UNSUPPORTED_MARKER, isPiImageInputUnsupportedError } from '../inputError';

describe('isPiImageInputUnsupportedError', () => {
  it('recognizes both the structured code and the wire-safe marker', () => {
    expect(
      isPiImageInputUnsupportedError(
        Object.assign(new Error('disabled'), { code: 'PI_IMAGE_INPUT_UNSUPPORTED' }),
      ),
    ).toBe(true);
    expect(isPiImageInputUnsupportedError(`${PI_IMAGE_INPUT_UNSUPPORTED_MARKER} disabled`)).toBe(
      true,
    );
  });

  it('does not classify unrelated image errors', () => {
    expect(isPiImageInputUnsupportedError('image omitted: model does not support images')).toBe(
      false,
    );
  });
});

describe('isClaudeInvalidImageError', () => {
  const message = 'The image data you provided does not represent a valid image. Please check your input and try again.';
  it('requires a concrete invalid-image rejection and HTTP 400', () => {
    expect(isClaudeInvalidImageError({ message: `API Error: 400 ${message}` })).toBe(true);
    expect(isClaudeInvalidImageError({ sdkError: message, errorStatus: 400 })).toBe(true);
    for (const data of [null, { message }, { message: `quoted API Error: 400 ${message}` },
      { message: `API Error: 500 ${message}` }, { message: 'API Error: 400 temporary failure' }]) {
      expect(isClaudeInvalidImageError(data)).toBe(false);
    }
  });
});
