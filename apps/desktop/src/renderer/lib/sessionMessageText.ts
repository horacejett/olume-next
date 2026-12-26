/**
 * Resolve the user-facing text behind a message-anchored session deep link.
 *
 * Only conversational rows are eligible. Tool payloads and other structured
 * metadata deliberately have no fallback stringify path: showing raw JSON in
 * a compact reference chip would both leak implementation detail and make the
 * chip look like it references a whole transcript fragment.
 */
import { isControllableDevice } from '@cindy/maker-shared/device-list';
import { validDeviceSession } from '../../shared/sessionLinkTarget';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import type { Message } from '@/lib/ccAgent.types';
import { stripChatQuoteMarkerLines } from '@/lib/chatQuotes';
import { parseUserContent } from '@/lib/imageRef';
import { aroundClientId } from '@/lib/messageService';
import { aroundMessagesByClientIdFor, aroundMessagesByClientIdForDevice } from '@/lib/makerTransport';

function trimmedText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Extract readable message text without serializing tool or SDK metadata. */
export function sessionMessageDisplayText(message: Message): string | null {
  if (message.role === 'user') {
    const parsed = parseUserContent(message.content);
    const text = parsed.quotesEncoded
      ? stripChatQuoteMarkerLines(parsed.text).trim()
      : parsed.text.trim();
    if (text) return text;

    const attachmentNames = [
      ...parsed.images.map((image) => image.originalName),
      ...parsed.files.map((file) => file.name),
    ].filter(Boolean);
    return attachmentNames.length > 0 ? attachmentNames.join(' · ') : null;
  }

  if (message.role === 'assistant') {
    const direct = trimmedText(message.content);
    if (direct) return direct;

    // Defensive compatibility for text-block arrays. Do not stringify any
    // other object shape: those are SDK/tool metadata rather than prose.
    if (Array.isArray(message.content)) {
      const text = message.content
        .flatMap((block) => {
          if (!block || typeof block !== 'object') return [];
          const candidate = block as { type?: unknown; text?: unknown };
          return candidate.type === 'text' && typeof candidate.text === 'string'
            ? [candidate.text]
            : [];
        })
        .join('')
        .trim();
      return text || null;
    }
  }

  return null;
}

// A transcript can have many anchors. Share only an in-flight directory read for the
// current owner. A new preview after a revocation must never use a cached grant.
type Directory = { devices: DeviceLinkDeviceView[]; stale?: boolean; partial?: boolean };
let pendingDirectory: { owner: ReturnType<typeof getDataOwnerGeneration>; request: Promise<Directory> } | undefined;
function previewDirectory(): Promise<Directory> {
  if (pendingDirectory && isDataOwnerGenerationCurrent(pendingDirectory.owner)) return pendingDirectory.request;
  const owner = getDataOwnerGeneration();
  const request = window.electronAPI.deviceLink.listDevices().finally(() => {
    if (pendingDirectory?.request === request) pendingDirectory = undefined;
  });
  pendingDirectory = { owner, request };
  return request;
}

/** Fetch exactly one anchored row. An explicit origin never changes the active task's routing. */
export async function resolveSessionMessageText(
  sessionId: string,
  clientId: string,
  deviceId?: string | null,
): Promise<string | null> {
  const owner = getDataOwnerGeneration();
  const current = () => isDataOwnerGenerationCurrent(owner);
  let rows: Message[];
  if (deviceId == null) {
    rows = await aroundMessagesByClientIdFor(sessionId, clientId, { radius: 0 });
  } else {
    if (!owner.dataOwnerId || !validDeviceSession(sessionId, deviceId)) return null;
    const self = await window.electronAPI.getDeviceId();
    if (!self || !current()) return null;
    if (self === deviceId) {
      rows = await aroundClientId(sessionId, clientId, { radius: 0 });
    } else {
      const directory = await previewDirectory();
      if (!current() || directory.stale || directory.partial) return null;
      const matches = directory.devices.filter(device => device.deviceId === deviceId);
      if (matches.length !== 1 || !matches[0].controlEnabled || !isControllableDevice(matches[0])) return null;
      rows = await aroundMessagesByClientIdForDevice(deviceId, sessionId, clientId, { radius: 0 });
    }
  }
  if (!current()) return null;
  const target = rows.find(message => message.sessionId === sessionId && message.clientId === clientId);
  return target ? sessionMessageDisplayText(target) : null;
}
