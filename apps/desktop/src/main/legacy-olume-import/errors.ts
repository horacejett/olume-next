import type { LegacyImportError } from '../../shared/legacyOlumeImport.js';

export class ImportFailure extends Error {
  constructor(readonly code: LegacyImportError) {
    super(code);
  }
}
