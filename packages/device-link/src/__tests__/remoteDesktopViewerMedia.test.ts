import { expect, it, vi } from "vitest";
import { RemoteDesktopViewerMedia } from "../remoteDesktopViewerMedia";
import type { DesktopViewerRequest } from "../remoteDesktopViewerSession";

function viewer(lease: string, request: DesktopViewerRequest) {
  const send = vi.fn();
  const onOfferFailure = vi.fn();
  const state = {
    lease: {
      lease,
      controlling: false,
      display: { id: "screen", name: "Screen", width: 800, height: 600 },
    },
    caps: {
      version: 1 as const,
      enabled: true,
      platform: "linux" as const,
      canControl: false,
      displays: [],
    },
    settings: { fps: 30 as const, quality: "auto" as const, audio: false },
  };
  const media = new RemoteDesktopViewerMedia({
    request,
    send,
    onOfferFailure,
    current: () => state,
    loadIce: async () => [],
  });
  return {
    media,
    send,
    onOfferFailure,
    config: (attemptId: string) =>
      media.handle({ type: "iceConfig", epoch: state.lease.lease, attemptId }),
    offer: () =>
      media.handle({
        type: "offer",
        epoch: lease,
        attemptId: "attempt",
        sdp: "offer",
      }),
  };
}

it("binds display readiness to the current attempt or screenshot and clears it with the lease", async () => {
  const { media, config } = viewer("lease", vi.fn());
  await config("original");
  expect(media.streaming("original")).toBe(true);
  media.displayChanged(false);
  const first = media.displayRevision;
  await config("original");
  expect(media.streaming("original")).toBe(false);
  expect(media.streaming(undefined)).toBe(false);
  expect(media.screenshotPresented(undefined)).toBe(false);
  expect(media.waitingForDisplay).toBe(true);
  expect(media.screenshotPresented(first)).toBe(true);
  expect(media.waitingForDisplay).toBe(false);
  media.displayChanged(false);
  expect(media.screenshotPresented(first)).toBe(false);
  await config("replacement");
  expect(media.waitingForDisplay).toBe(true);
  expect(media.streaming("replacement")).toBe(true);
  expect(media.waitingForDisplay).toBe(false);
  media.displayChanged(true);
  expect(media.matches("replacement")).toBe(true);
  expect(media.waitingForDisplay).toBe(false);
  media.displayChanged(false);
  media.reset();
  expect(media.waitingForDisplay).toBe(false);
  expect(media.screenshotPresented(first)).toBe(false);
  expect(media.screenshotPresented(undefined)).toBe(true);
});

it("keeps consent pending local to one viewer and leaves other signaling untouched", async () => {
  const transport = vi.fn(async (request: { lease?: string }) => {
    if (request.lease === "waiting") throw new Error("DESKTOP_CAPTURE_PENDING");
    return { sdp: "answer" };
  });
  const waiting = viewer("waiting", transport as DesktopViewerRequest);
  const other = viewer("other", transport as DesktopViewerRequest);
  await Promise.all([waiting.offer(), other.offer()]);
  expect(waiting.send).toHaveBeenCalledWith({
    type: "fallback",
    epoch: "waiting",
    attemptId: "attempt",
    retry: true,
    capturePending: true,
  });
  expect(waiting.onOfferFailure).not.toHaveBeenCalled();
  expect(other.send).toHaveBeenCalledWith({
    type: "answer",
    epoch: "other",
    attemptId: "attempt",
    sdp: "answer",
  });
  expect(transport).toHaveBeenCalledTimes(2);
});

it("does not classify an ordinary video failure as consent and discards a retired result", async () => {
  const request = vi.fn(async () => {
    throw new Error("DESKTOP_VIDEO_UNAVAILABLE");
  });
  const h = viewer("lease", request);
  await h.offer();
  expect(h.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ capturePending: false }),
  );
  expect(h.onOfferFailure).toHaveBeenCalledOnce();
  h.send.mockClear();
  let reject!: (error: Error) => void;
  request.mockImplementationOnce(
    () =>
      new Promise<never>((_, no) => {
        reject = no;
      }),
  );
  const pending = h.offer();
  h.media.reset();
  reject(new Error("DESKTOP_CAPTURE_PENDING"));
  await pending;
  expect(h.send).not.toHaveBeenCalled();
  expect(h.onOfferFailure).toHaveBeenCalledOnce();
});

it("sends the tier with a legacy bitrate only to hosts that accept video settings", async () => {
  const request = vi.fn(async () => ({ sdp: "answer" }));
  const h = viewer("lease", request as unknown as DesktopViewerRequest);
  await h.offer();
  expect(request).toHaveBeenLastCalledWith(
    expect.not.objectContaining({ settings: expect.anything() }),
    expect.any(Function),
  );
  const caps = { videoSettings: true };
  const settings = {
    fps: 60 as const,
    quality: "saver" as const,
    audio: false,
  };
  const media = new RemoteDesktopViewerMedia({
    request: request as unknown as DesktopViewerRequest,
    send: vi.fn(),
    current: () => ({
      lease: {
        lease: "lease",
        controlling: false,
        display: { id: "s", name: "S", width: 1, height: 1 },
      },
      caps: {
        version: 1,
        enabled: true,
        platform: "darwin",
        canControl: true,
        displays: [],
        ...caps,
      },
      settings,
    }),
    loadIce: async () => [],
  });
  await media.handle({
    type: "offer",
    epoch: "lease",
    attemptId: "attempt",
    sdp: "offer",
  });
  expect(request).toHaveBeenLastCalledWith(
    expect.objectContaining({
      settings: { ...settings, bitrate: 2_000_000 },
    }),
    expect.any(Function),
  );
});
