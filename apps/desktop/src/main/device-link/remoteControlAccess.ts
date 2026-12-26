import { readDeviceLinkSettings } from './settings-store.js';
import { createRemoteControlAccess } from './remoteControlAccessCore.js';
export type * from './remoteControlAccessCore.js';
export const {
  invalidateRemoteControlAccess,
  remoteControlAccessGeneration,
  syncRemoteControlAccessGeneration,
  deviceAccessGeneration,
  isControllerAccessAllowed,
  bumpDeviceAccessGeneration,
  notifyDeviceAccessChanged,
  noteControllerAccessDenied,
  noteControllerAccessAllowed,
  onRemoteControlAccessChanged,
} = createRemoteControlAccess({
  readDeviceLinkSettings: (...args) => readDeviceLinkSettings(...args),
});
