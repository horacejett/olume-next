import { describe, expect, it } from 'vitest';

import { PluginProtocolError as DeliveryPluginProtocolError } from '../delivery.js';
import {
  PluginProtocolError as MemberUploadPluginProtocolError,
  parsePluginMemberUploadStatusResponse,
} from '../memberUpload.js';

describe('member-upload public subpath', () => {
  it('re-exports the shared PluginProtocolError class identity', () => {
    expect(MemberUploadPluginProtocolError).toBe(DeliveryPluginProtocolError);

    expect(() => parsePluginMemberUploadStatusResponse(null)).toThrow(
      MemberUploadPluginProtocolError,
    );
  });
});
