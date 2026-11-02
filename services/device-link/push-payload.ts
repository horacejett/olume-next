import { createHash } from "node:crypto";
import {
  NOTIFY_TITLE_MAX_LENGTH,
  NOTIFY_BODY_MAX_LENGTH,
  NOTIFY_DEEP_LINK_MAX_LENGTH,
  NOTIFY_COLLAPSE_ID_MAX_LENGTH,
  NOTIFY_AVATAR_JPEG_MAX_LENGTH,
  type NotifyPayload,
  type NotifySender,
} from "../../packages/device-link-protocol/src/index.ts";
import { parseNotificationDeepLink } from "./upstream/pushRegistrationModel.ts";
import { record, text } from "./protocol.ts";
import { ownerKey } from "./directory.ts";
import { PushError } from "./apns.ts";
import type { PushIdentity } from "./push-store.ts";

function deepLink(value: string, deviceId: string): string {
  if (!parseNotificationDeepLink({ deepLink: value }))
    throw new PushError("BAD_REQUEST");
  const url = new URL(value, "https://app.invalid");
  const match = /^\/(sessions|companions\/groups)\/([^/]+)$/.exec(url.pathname);
  if (
    !match ||
    url.hash ||
    !text(decodeURIComponent(match[2]!), 256) ||
    encodeURIComponent(decodeURIComponent(match[2]!)) !== match[2]
  )
    throw new PushError("BAD_REQUEST");
  const keys = [...url.searchParams.keys()];
  const allowed =
    match[1] === "sessions"
      ? ["deviceId", "resourceCollectionId", "resourceId", "resourceKind"]
      : ["deviceId"];
  if (
    new Set(keys).size !== keys.length ||
    keys.some((key) => !allowed.includes(key)) ||
    url.searchParams.get("deviceId") !== deviceId
  )
    throw new PushError("BAD_REQUEST");
  if (
    keys.length > 1 &&
    (url.searchParams.get("resourceCollectionId") !== "teammates" ||
      url.searchParams.get("resourceKind") !== "bot" ||
      !text(url.searchParams.get("resourceId"), 256))
  )
    throw new PushError("BAD_REQUEST");
  return value;
}
function sender(value: unknown): NotifySender | undefined {
  if (value === undefined) return undefined;
  if (
    !record(value) ||
    !text(value.id, 128) ||
    Buffer.byteLength(value.id) > 128
  )
    throw new PushError("BAD_REQUEST");
  if (value.avatar === undefined) return { id: value.id };
  const avatar = value.avatar;
  if (!record(avatar) || !text(avatar.value, NOTIFY_AVATAR_JPEG_MAX_LENGTH))
    throw new PushError("BAD_REQUEST");
  if (
    (avatar.kind === "jpeg" &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(avatar.value) &&
      Buffer.byteLength(avatar.value) <= NOTIFY_AVATAR_JPEG_MAX_LENGTH) ||
    (avatar.kind === "preset" &&
      ["cindy", "dash", "lizi"].includes(avatar.value)) ||
    (avatar.kind === "symbol" &&
      [...avatar.value].length <= 8 &&
      avatar.value.length <= 32)
  ) {
    return { id: value.id, avatar: { kind: avatar.kind, value: avatar.value } };
  }
  throw new PushError("BAD_REQUEST");
}
export function parseNotifyPayload(
  value: unknown,
  identity: PushIdentity,
): NotifyPayload {
  if (
    !record(value) ||
    typeof value.category !== "string" ||
    !["session-done", "session-error", "session-needs-reply"].includes(
      value.category,
    ) ||
    !text(value.title, NOTIFY_TITLE_MAX_LENGTH) ||
    (value.body !== undefined &&
      (typeof value.body !== "string" ||
        value.body.length > NOTIFY_BODY_MAX_LENGTH)) ||
    !text(value.deepLink, NOTIFY_DEEP_LINK_MAX_LENGTH) ||
    !text(value.collapseId, NOTIFY_COLLAPSE_ID_MAX_LENGTH) ||
    (value.targetDeviceId !== undefined && !text(value.targetDeviceId))
  )
    throw new PushError("BAD_REQUEST");
  try {
    const parsed: NotifyPayload = {
      category: value.category as NotifyPayload["category"],
      title: value.title,
      deepLink: deepLink(value.deepLink, identity.deviceId),
      collapseId: value.collapseId,
      ...(value.body !== undefined ? { body: value.body as string } : {}),
      ...(value.targetDeviceId !== undefined
        ? { targetDeviceId: value.targetDeviceId as string }
        : {}),
      ...(value.sender !== undefined ? { sender: sender(value.sender) } : {}),
    };
    notificationBody(parsed, identity, true);
    return parsed;
  } catch {
    throw new PushError("BAD_REQUEST");
  }
}
export function notificationBody(
  payload: NotifyPayload,
  identity: PushIdentity,
  preview: boolean,
): { body: string; collapseId: string } {
  const collapseId = createHash("sha256")
    .update(
      JSON.stringify([
        ownerKey(identity),
        identity.deviceId,
        payload.collapseId,
      ]),
    )
    .digest("hex");
  const body = JSON.stringify({
    aps: {
      alert: {
        title: preview ? payload.title : "OLume",
        body: preview ? (payload.body ?? "") : "",
      },
      sound: "default",
      "thread-id": collapseId,
      ...(preview && payload.sender ? { "mutable-content": 1 } : {}),
    },
    category: payload.category,
    deepLink: payload.deepLink,
    ...(preview && payload.sender ? { sender: payload.sender } : {}),
  });
  if (Buffer.byteLength(body) > 4096) throw new PushError("BAD_REQUEST");
  return { body, collapseId };
}
