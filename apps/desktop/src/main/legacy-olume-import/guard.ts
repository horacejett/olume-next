import { isLegacyOlumeHistorySession } from '../../shared/legacyOlumeImport.js';
import { throwIpcError } from '../utils/ipcValidate.js';

export function assertLegacyHistoryWritable(id: string): void {
  if (isLegacyOlumeHistorySession(id))
    throwIpcError('UNSUPPORTED_CAPABILITY', 'Imported OLume history is read-only');
}
