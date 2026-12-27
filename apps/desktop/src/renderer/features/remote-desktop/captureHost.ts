import { dragFeedback, WINDOWS_AUTO_MIN_KBPS } from './dragFeedback';
import { keyframeRequests, macVideoPressure } from './macVideoPressure';
import {
  isDesktopInput,
  isRemoteDesktopChannelId,
  parseDesktopIceCandidates,
  parseRemoteDesktopChannelRequest,
  REMOTE_DESKTOP_CHANNEL_MAX_BYTES,
  REMOTE_DESKTOP_ICE_SERVERS,
  REMOTE_DESKTOP_NETWORK,
  type RemoteDesktopIceCandidate,
  type DesktopInput,
  type RemoteDesktopCursor,
  type RemoteDesktopChannelReply,
  type RemoteDesktopChannelRequestMessage,
} from '@cindy/device-link';

/** The id of a well-formed channel request envelope, whatever its payload. */
function channelRequestId(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null;
  const value = message as { type?: unknown; id?: unknown };
  return value.type === 'request' && isRemoteDesktopChannelId(value.id) ? value.id : null;
}
import { DESKTOP_AUDIO_RETRY_MS, type DesktopCaptureApi } from '../../../shared/remoteDesktop';
import {
  desktopEncoderLimits,
  desktopScaleResolutionDownBy,
  desktopVideoFramerate,
  desktopVideoProfile,
  withDesktopBitrateHints,
  withOpusStereoHints,
} from '../../../shared/remoteDesktopQuality';
import { nativeCaptureStream } from './nativeCaptureStream';
import { PortalCaptureStream } from './portalCaptureStream';
import { nativeAudioStream } from './nativeAudioStream';

import { gpuCaptureStream, type GpuCaptureStream } from './gpuCaptureStream';

const DESKTOP_INTERACTIVE_BOOST_MS = 2_000;

function isUnorderedMoveInput(event: DesktopInput): boolean {
  return (
    event.kind === 'move' ||
    (event.kind === 'touch' &&
      event.touches.every((touch) => touch.phase === 'moved' || touch.phase === 'stationary'))
  );
}

function hardwareCodecRank(codec: RTCRtpCodec): number {
  const mime = codec.mimeType.toLowerCase();
  if (mime === 'video/h265') return 0;
  if (mime === 'video/h264') {
    return codec.sdpFmtpLine?.split(';').includes('packetization-mode=1') ? 1 : 2;
  }
  return 3;
}

async function preferHardwareVideoCodecs(
  rtc: RTCPeerConnection,
  track: MediaStreamTrack,
  framerate: number,
  bitrate: number,
) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!navigator.mediaCapabilities?.encodingInfo) return;
    const transceiver = rtc.getTransceivers().find((item) => item.sender.track === track);
    if (!transceiver?.setCodecPreferences) return;
    const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? [];
    const { width = 1920, height = 1080 } = track.getSettings();
    const probes = codecs
      .filter((codec) => {
        const mime = codec.mimeType.toLowerCase();
        return mime === 'video/h265' || mime === 'video/h264';
      })
      .map(async (codec) => {
        const contentType = [codec.mimeType, codec.sdpFmtpLine].filter(Boolean).join(';');
        const info = await navigator.mediaCapabilities
          .encodingInfo({
            type: 'webrtc',
            video: { contentType, width, height, framerate, bitrate },
          })
          .catch(() => null);
        return info?.supported && info.powerEfficient ? codec : null;
      });
    const results = await Promise.race([
      Promise.all(probes),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), 500);
      }),
    ]);
    const preferred = results
      ?.filter((codec): codec is RTCRtpCodec => codec !== null)
      .sort((a, b) => hardwareCodecRank(a) - hardwareCodecRank(b));
    if (preferred?.length && rtc.signalingState === 'have-remote-offer') {
      transceiver.setCodecPreferences([
        ...preferred,
        ...codecs.filter((codec) => !preferred.includes(codec)),
      ]);
      return preferred;
    }
  } catch {
  } finally {
    clearTimeout(timeout);
  }
}

export function startDesktopCaptureHost(api: DesktopCaptureApi): () => void {
  const portal = new PortalCaptureStream(() => {
    stop();
    void api.stop().catch(() => {});
  });
  let peer: RTCPeerConnection | null = null;
  let stream: MediaStream | null = null;
  let generation = 0;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let latestCursor: RemoteDesktopCursor | null | undefined;
  let pushCursor: (() => void) | null = null;
  let cursorTimer: ReturnType<typeof setInterval> | null = null;
  let inputChannel: RTCDataChannel | null = null;
  let native: Awaited<ReturnType<typeof nativeCaptureStream>> | null = null;
  let gpu: GpuCaptureStream | null = null;
  let releaseGpu: (() => void) | undefined;
  let fallbackFromGpu: (() => void) | null = null;
  let firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
  let audio: Awaited<ReturnType<typeof nativeAudioStream>> | null = null;
  let recoverCapture: ((reset?: boolean) => void) | null = null;
  let restoreDisplayCapture: (() => void) | null = null;
  let swapDisplayTrack: ((sourceId: string) => Promise<boolean>) | null = null;
  let displayRestore: { sourceId?: string } | undefined;
  let captureResetPending = false;
  let resetAudio: ((resume: boolean) => void) | null = null;
  let activeLease: string | null = null;
  let attemptId: string | undefined;
  let localCandidates: RemoteDesktopIceCandidate[] = [];
  let remoteCandidates = new Set<string>();
  let disconnectedTimer: ReturnType<typeof setTimeout> | undefined;
  let gatheringTimer: ReturnType<typeof setTimeout> | undefined;
  let finishGathering: (() => void) | undefined;
  let exchanging = false;
  let audioRetryTimer: ReturnType<typeof setTimeout> | undefined;
  // A hidden viewer pauses the video encoder in place; audio, input and the
  // data channel keep running, and showing the viewer resumes the same stream.
  let viewerHidden = false;
  // A background viewer (phone picture-in-picture) gets the saver ceilings on
  // the same stream; returning to fullscreen restores the negotiated tier.
  let background = false;
  let interactiveBoost = false;
  let pressure: ReturnType<typeof dragFeedback> | undefined;
  let macPressure: ReturnType<typeof macVideoPressure> | undefined;
  let pressureTimer: ReturnType<typeof setInterval> | undefined;
  let dragBitrateActive = false;
  let primaryDown = false;
  let cancelDeferredMove: (() => void) | undefined;
  let interactiveBoostTimer: ReturnType<typeof setTimeout> | undefined;
  let applyEncoder: (() => Promise<boolean>) | null = null;
  let boostForDisplaySwitch: (() => void) | null = null;
  const clearInteractiveBoost = (resetInput = true) => {
    if (resetInput) {
      primaryDown = false;
      cancelDeferredMove?.();
    }
    clearTimeout(interactiveBoostTimer);
    interactiveBoostTimer = undefined;
    interactiveBoost = false;
    dragBitrateActive = false;
    pressure?.release();
  };
  let senderUpdates = Promise.resolve();
  /** Resolves false when an encoder update was rejected. */
  const updateVideoSenders = (
    update: (parameters: RTCRtpSendParameters, track: MediaStreamTrack) => boolean,
  ): Promise<boolean> => {
    const rtc = peer,
      current = generation;
    const run = senderUpdates.then(async () => {
      for (const sender of rtc?.getSenders() ?? []) {
        if (current !== generation || sender.track?.kind !== 'video') continue;
        const parameters = sender.getParameters();
        if (parameters.encodings?.length && update(parameters, sender.track))
          await sender.setParameters(parameters);
      }
    });
    senderUpdates = run.catch(() => {});
    return run.then(
      () => true,
      () => false,
    );
  };
  const applyViewerHidden = () =>
    updateVideoSenders((parameters) => {
      if (parameters.encodings.every((encoding) => encoding.active === !viewerHidden)) return false;
      for (const encoding of parameters.encodings) encoding.active = !viewerHidden;
      return true;
    });
  const stop = () => {
    generation++;
    viewerHidden = false;
    background = false;
    clearInteractiveBoost();
    clearInterval(pressureTimer);
    pressure?.reset();
    pressure = undefined;
    macPressure?.reset();
    macPressure = undefined;
    cancelDeferredMove = undefined;
    applyEncoder = null;
    boostForDisplaySwitch = null;
    exchanging = false;
    clearTimeout(disconnectedTimer);
    clearTimeout(gatheringTimer);
    clearTimeout(audioRetryTimer);
    audioRetryTimer = undefined;
    finishGathering?.();
    finishGathering = undefined;
    disconnectedTimer = gatheringTimer = undefined;
    attemptId = undefined;
    localCandidates = [];
    remoteCandidates = new Set();
    latestCursor = undefined;
    pushCursor = null;
    if (cursorTimer) clearInterval(cursorTimer);
    cursorTimer = null;
    native?.stop();
    native = null;
    inputChannel = null;
    gpu?.stop();
    gpu = null;
    releaseGpu?.();
    releaseGpu = undefined;
    fallbackFromGpu = null;
    clearTimeout(firstFrameTimer);
    audio?.stop();
    audio = null;
    recoverCapture = null;
    restoreDisplayCapture = null;
    swapDisplayTrack = null;
    displayRestore = undefined;
    captureResetPending = false;
    resetAudio = null;
    activeLease = null;
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    peer?.close();
    peer = null;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
  };
  const unsubscribe = api.onCommand((command) => {
    if (command.op === 'prepare') {
      if (command.portalCapture && command.lease) portal.prepare(command.lease);
      return;
    }
    if (command.op === 'frame') {
      try {
        void api
          .reply(command.id, command.lease ? portal.frame(command.lease) : null)
          .catch(() => {});
      } catch {
        void api.reply(command.id, { error: 'DESKTOP_VIDEO_UNAVAILABLE' }).catch(() => {});
      }
      return;
    }
    if (command.op === 'ice') {
      if (command.retire) {
        if (!command.attemptId || (activeLease !== null &&
            (command.lease !== activeLease || command.attemptId !== attemptId))) {
          void api.reply(command.id, { error: 'DESKTOP_VIDEO_STOPPED' }).catch(() => {});
          return;
        }
        stop();
        void api.reply(command.id, { attemptId: command.attemptId, candidates: [], next: 0, complete: true }).catch(() => {});
        return;
      }
      const rtc = peer,
        current = generation;
      if (exchanging) {
        void api.reply(command.id, { error: 'DESKTOP_VIDEO_STOPPED' }).catch(() => {});
        return;
      }
      exchanging = true;
      const seen = remoteCandidates;
      void (async () => {
        if (
          !rtc ||
          command.lease !== activeLease ||
          !attemptId ||
          command.attemptId !== attemptId ||
          !Number.isSafeInteger(command.after) ||
          command.after! < 0 ||
          command.after! > localCandidates.length
        )
          throw new Error('DESKTOP_VIDEO_STOPPED');
        for (const candidate of parseDesktopIceCandidates(command.candidates)) {
          if (current !== generation) throw new Error('DESKTOP_VIDEO_STOPPED');
          const key = JSON.stringify(candidate);
          if (seen.has(key)) continue;
          if (seen.size >= REMOTE_DESKTOP_NETWORK.maxCandidates)
            throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
          await rtc.addIceCandidate(candidate);
          seen.add(key);
        }
        if (current !== generation) throw new Error('DESKTOP_VIDEO_STOPPED');
        const candidates = localCandidates.slice(
          command.after,
          command.after! + REMOTE_DESKTOP_NETWORK.batchSize,
        );
        await api.reply(command.id, {
          attemptId,
          candidates,
          next: command.after! + candidates.length,
          complete:
            rtc.iceGatheringState === 'complete' &&
            command.after! + candidates.length === localCandidates.length,
        });
      })()
        .catch(() => api.reply(command.id, { error: 'DESKTOP_VIDEO_STOPPED' }).catch(() => {}))
        .finally(() => {
          if (current === generation) exchanging = false;
        });
      return;
    }
    if (command.op === 'capture-reset') {
      if (command.lease === activeLease && command.gpuFallback) {
        fallbackFromGpu?.();
        return;
      }
      if (command.lease === activeLease) {
        displayRestore = command.restoreDisplayCapture ? { sourceId: command.sourceId } : undefined;
        if (displayRestore) {
          restoreDisplayCapture?.();
        } else if (native) native.clear();
        else if (recoverCapture) recoverCapture(true);
        else captureResetPending = true;
        resetAudio?.(command.nativeAudio === true);
      }
      return;
    }
    if (command.op === 'window-display') {
      if (command.lease === activeLease && command.windowDisplay &&
          inputChannel?.readyState === 'open' && inputChannel.bufferedAmount < 65536) {
        try {
          inputChannel.send(JSON.stringify({ type: 'windowDisplay', ...command.windowDisplay }));
        } catch {
          // 切换显示器时数据通道可能已经关闭，后续心跳可携带同一提示。
        }
      }
      return;
    }
    if (command.op === 'display-hold') {
      if (command.lease === activeLease) {
        native?.hold();
        gpu?.hold();
      }
      return;
    }
    if (command.op === 'display-swap') {
      if (command.lease !== activeLease) {
        void api.reply(command.id, false).catch(() => {});
        return;
      }
      if (command.gpuCapture && gpu) {
        const current = generation;
        const owner = gpu;
        void owner
          .resume(120)
          .then((kept) => {
            if (current !== generation || owner !== gpu) return false;
            if (kept) {
              owner.refresh();
              if (boostForDisplaySwitch) boostForDisplaySwitch();
              else void applyEncoder?.();
            }
            return kept;
          })
          .catch(() => false)
          .then((kept) => api.reply(command.id, kept).catch(() => {}));
        return;
      }
      if (!native && command.sourceId && swapDisplayTrack) {
        void swapDisplayTrack(command.sourceId)
          .catch(() => false)
          .then((kept) => api.reply(command.id, kept).catch(() => {}));
        return;
      }
      const kept = native?.resume() === true;
      void api.reply(command.id, kept).catch(() => {});
      return;
    }
    if (command.op === 'viewer-hidden') {
      if (command.lease !== activeLease || typeof command.hidden !== 'boolean') {
        void api.reply(command.id, false).catch(() => {});
        return;
      }
      viewerHidden = command.hidden;
      if (viewerHidden) {
        const macLimited = macPressure?.reset();
        const retune = macLimited || interactiveBoost || dragBitrateActive || Number.isFinite(pressure?.ceiling(false));
        pressure?.reset();
        clearInteractiveBoost();
        if (retune) void applyEncoder?.();
      }
      native?.setPaused(viewerHidden);
      void applyViewerHidden().then((applied) => api.reply(command.id, applied).catch(() => {}));
      return;
    }
    if (command.op === 'background-viewing') {
      if (command.lease !== activeLease) return;
      background = command.background === true;
      if (background) {
        pressure?.reset();
        macPressure?.reset();
        clearInteractiveBoost();
      }
      void applyEncoder?.();
      return;
    }
    stop();
    if (
      command.op !== 'offer' ||
      !command.lease ||
      !command.sdp ||
      (!command.sourceId && !command.gpuCapture && !command.nativeCapture && !command.portalCapture)
    )
      return;
    if (!command.portalCapture) portal.stop();
    const current = generation;
    const lease = command.lease;
    activeLease = lease;
    background = command.background === true;
    attemptId = command.attemptId;
    void (async () => {
      try {
        let captureSettled: Promise<void> = Promise.resolve();
        const profile = desktopVideoProfile(command.settings);
        const fps = desktopVideoFramerate(command.settings);
        const dragBitrate =
          (command.gpuCapture || navigator.userAgent?.includes('Windows')) &&
          (command.settings?.quality ?? 'auto') === 'auto'
            ? profile.windowsBitrate
            : 0;
        pressure = dragBitrate ? dragFeedback(dragBitrate, () => void tune(), () => dragBitrateActive) : undefined;
        let moving = true;
        const tune = () =>
          updateVideoSenders((parameters, track) => {
            const limits = desktopEncoderLimits(command.settings!, background);
            const activeProfile = desktopVideoProfile(
              background ? { ...command.settings!, quality: 'saver' } : command.settings!,
            );
            const degradation =
              moving || !limits.sharpWhenStill ? limits.degradation : 'maintain-resolution';
            let changed = parameters.degradationPreference !== degradation;
            parameters.degradationPreference = degradation;
            const trackSettings = native?.size ??
              (typeof track.getSettings === 'function' ? track.getSettings() : undefined);
            const targetScale = desktopScaleResolutionDownBy(
              trackSettings?.width ?? 0,
              trackSettings?.height ?? 0,
              activeProfile.captureMaxEdge,
            );
            const ceiling = native ? macPressure?.ceiling() : pressure?.ceiling(dragBitrateActive);
            const targetBitrate = !background && !viewerHidden && ceiling !== undefined
              ? Math.min(limits.maxBitrate, ceiling)
              : limits.maxBitrate;
            const targetFramerate =
              interactiveBoost && !native && !background && !viewerHidden
                ? Math.max(limits.maxFramerate, 60)
                : limits.maxFramerate;
            for (const encoding of parameters.encodings) {
              changed ||=
                encoding.maxBitrate !== targetBitrate ||
                encoding.maxFramerate !== targetFramerate;
              encoding.maxBitrate = targetBitrate;
              encoding.maxFramerate = targetFramerate;
              if (targetScale !== undefined) {
                if (encoding.scaleResolutionDownBy !== targetScale) {
                  encoding.scaleResolutionDownBy = targetScale;
                  changed = true;
                }
              } else if (
                encoding.scaleResolutionDownBy !== undefined &&
                encoding.scaleResolutionDownBy !== 1
              ) {
                encoding.scaleResolutionDownBy = 1;
                changed = true;
              }
            }
            return changed;
          });
        const onMotion = (next: boolean) => {
          moving = next;
          if (current === generation) void applyEncoder?.();
        };
        const captureFps = Math.max(60, fps);
        const displayAudio: MediaTrackConstraints = {
          channelCount: { ideal: 2 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        };
        const capture = (withAudio = command.settings?.audio === true && !command.nativeAudio) =>
          navigator.mediaDevices.getDisplayMedia({
            audio: withAudio ? displayAudio : false,
            video: {
              frameRate: { ideal: captureFps, max: captureFps },
            },
          });
        let currentSourceId = command.sourceId;
        const boundedCapture = async (
          sourceId = currentSourceId,
          audioOnly = false,
          withAudio = command.settings?.audio === true && !command.nativeAudio,
        ) => {
          if (!sourceId && !(audioOnly && command.gpuCapture && command.settings?.audio)) throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
          let abandoned = false;
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            const request = capture(withAudio).then((value) => {
              if (abandoned || current !== generation) {
                value.getTracks().forEach((track) => track.stop());
                throw new Error('DESKTOP_VIDEO_STOPPED');
              }
              return value;
            });
            captureSettled = request.then(
              () => {},
              () => {},
            );
            return await Promise.race([
              request,
              new Promise<never>((_, reject) => {
                timeout = setTimeout(
                  () => {
                    abandoned = true;
                    reject(new Error('DESKTOP_VIDEO_TIMEOUT'));
                  },
                  command.nativeCapture ? 2000 : 10000,
                );
              }),
            ]);
          } finally {
            if (timeout) clearTimeout(timeout);
          }
        };
        let recovering = false;
        const nativeStream = async () => {
          captureResetPending = false;
          const active = () => current === generation && !(recovering && captureResetPending);
          const result = await nativeCaptureStream(
            (keyframe) => api.nativeFrame(lease, keyframe),
            active,
            () => stop(),
            (value) => {
              if (current !== generation) return;
              latestCursor = value;
              pushCursor?.();
            },
            command.cursorOverlay ||
              command.continuousNativeCapture ||
              command.preferNativeVideo ||
              command.settings !== undefined
              ? fps
              : 15,
            command.settings ? onMotion : undefined,
            async (track) => {
              const rtc = peer;
              if (current !== generation || rtc?.connectionState !== 'connected' || viewerHidden)
                return undefined;
              const sender = rtc.getSenders().find((item) => item.track === track);
              if (!sender?.getStats) return undefined;
              const stats = await sender.getStats();
              if (current !== generation || rtc !== peer || sender.track !== track || viewerHidden ||
                  rtc.connectionState !== 'connected') return undefined;
              for (const stat of stats.values()) {
                if (stat.type === 'outbound-rtp' && stat.kind === 'video' &&
                    Number.isFinite(stat.framesEncoded)) return stat.framesEncoded as number;
              }
              return undefined;
            },
            api.drawNativeTexture,
            () => {
              if (current === generation) void applyEncoder?.();
            },
          );
          if (!active()) {
            result.stop();
            throw new Error('DESKTOP_VIDEO_STOPPED');
          }
          native = result;
          if (captureResetPending) {
            captureResetPending = false;
            result.clear();
          }
          if (viewerHidden) result.setPaused(true);
          return result.stream;
        };
        const gpuStream = async () => {
          releaseGpu = () => {
            void api.stopGpuCapture?.(lease, command.id).catch(() => {});
          };
          const result = await gpuCaptureStream(
            () => api.gpuCapture!(lease),
            () => current === generation,
          );
          if (current !== generation) {
            result.stop();
            throw new Error('DESKTOP_VIDEO_STOPPED');
          }
          gpu = result;
          return result.stream;
        };
        const fallbackStream = async () => {
          if (current !== generation) throw new Error('DESKTOP_VIDEO_STOPPED');
          if (api.gpuFallback) {
            const id = await api.gpuFallback(lease);
            if (current !== generation) throw new Error('DESKTOP_VIDEO_STOPPED');
            releaseGpu = undefined;
            if (!id) throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
            currentSourceId = id;
          }
          return boundedCapture(currentSourceId);
        };
        let startLoopbackAfterAnswer = false;
        const gpuWithAudio = async () => {
          const wantsAudio = command.settings?.audio === true && !command.nativeAudio;
          if (wantsAudio && command.attemptId && /^m=audio [1-9]\d* /m.test(command.sdp ?? '')) {
            const video = await gpuStream();
            startLoopbackAfterAnswer = true;
            return video;
          }
          const audioSource = wantsAudio ? await boundedCapture(currentSourceId, true) : null;
          try {
            const video = await gpuStream();
            for (const track of audioSource?.getAudioTracks() ?? []) video.addTrack(track);
            audioSource?.getVideoTracks().forEach((track) => track.stop());
            return video;
          } catch (error) {
            audioSource?.getTracks().forEach((track) => track.stop());
            throw error;
          }
        };
        let captured: MediaStream;
        if (command.portalCapture) captured = await portal.capture(lease);
        else if (command.cursorOverlay || command.preferNativeVideo) {
          // Chromium in our runtime exposes no cursor constraint. Use the
          // cursor-free native video while retaining the normal audio track.
          let audioSource: MediaStream | null = null;
          try {
            if (command.settings?.audio && command.sourceId && !command.nativeAudio) {
              try {
                audioSource = await boundedCapture();
              } catch (error) {
                if (current !== generation) throw error;
                // Validate the final track set below, including native video.
              }
            }
            captured = await nativeStream();
            if (current !== generation) throw new Error('DESKTOP_VIDEO_STOPPED');
            for (const track of audioSource?.getAudioTracks() ?? []) captured.addTrack(track);
            audioSource?.getVideoTracks().forEach((track) => track.stop());
          } catch (error) {
            audioSource?.getTracks().forEach((track) => track.stop());
            throw error;
          }
        } else {
          try {
            captured =
              command.gpuCapture && api.gpuCapture
                ? await gpuWithAudio().catch(fallbackStream)
                : await boundedCapture();
          } catch (error) {
            if (!command.nativeCapture || current !== generation) throw error;
            captureResetPending = false;
            captured = await nativeStream();
          }
          if (captureResetPending && !native && command.nativeCapture && current === generation) {
            captureResetPending = false;
            const audioTracks = captured.getAudioTracks();
            captured.getVideoTracks().forEach((track) => track.stop());
            try {
              captured = await nativeStream();
              if (current !== generation) {
                captured.getTracks().forEach((track) => track.stop());
                throw new Error('DESKTOP_VIDEO_STOPPED');
              }
              for (const track of audioTracks) captured.addTrack(track);
            } catch (error) {
              audioTracks.forEach((track) => track.stop());
              throw error;
            }
          }
        }
        if (current !== generation) {
          captured.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = captured;
        if (command.nativeAudio && command.settings?.audio && api.nativeAudio) {
          try {
            const value = await nativeAudioStream(
              () => api.nativeAudio!(lease),
              () => current === generation,
            );
            if (current !== generation) {
              value.stop();
              return;
            }
            audio = value;
            captured.addTrack(value.track);
          } catch {
            // Optional audio owns only its resources; video and the lease stay alive.
            if (current !== generation) return;
          }
        }
        stream = captured;
        const rtc = new RTCPeerConnection({
          iceServers: command.iceServers ?? REMOTE_DESKTOP_ICE_SERVERS,
          ...(command.iceTransportPolicy
            ? { iceTransportPolicy: command.iceTransportPolicy }
            : {}),
        });
        peer = rtc;
        let lastKeyframeRequests = 0;
        let readingFeedback = false;
        if (native && fps === 60 && (command.settings?.quality ?? 'auto') === 'auto') {
          const owner = native;
          macPressure = macVideoPressure(profile.maxBitrate, () => void tune(), (requests) => {
            if (current !== generation || owner !== native || background || viewerHidden ||
                readingFeedback || requests <= lastKeyframeRequests || !owner.recentMacTexture ||
                rtc.connectionState !== 'connected') return;
            lastKeyframeRequests = requests;
            owner.refresh();
          });
        }
        const samplePressure = () => {
          if (current !== generation || background || viewerHidden) return;
          if (macPressure) {
            if (native?.recentMacTexture && rtc.connectionState === 'connected')
              void macPressure.sample(rtc);
            else if (macPressure.reset()) void tune();
            return;
          }
          if (!pressure || native) return;
          void pressure.sample(typeof rtc.getStats === 'function' ? rtc :
            rtc.getSenders().find((sender) => sender.track?.kind === 'video'));
        };
        rtc.onicecandidate = ({ candidate }) => {
          if (!command.attemptId || current !== generation || !candidate?.candidate) return;
          if (localCandidates.length >= REMOTE_DESKTOP_NETWORK.maxCandidates) {
            stop();
            return;
          }
          localCandidates.push({
            candidate: candidate.candidate,
            sdpMid: candidate.sdpMid,
            sdpMLineIndex: candidate.sdpMLineIndex,
            ...(candidate.usernameFragment ? { usernameFragment: candidate.usernameFragment } : {}),
          });
        };
        let restoringDisplay = false;
        let recoverAfterGpu = false;
        const releaseUnused = (replacement?: MediaStream) => {
          if (!replacement) return;
          const retained = captured.getTracks();
          for (const track of replacement.getTracks()) {
            if (!retained.includes(track)) track.stop();
          }
        };
        recoverCapture = (reset = false) => {
          if (recovering && reset) captureResetPending = true;
          if (gpu && restoringDisplay) {
            recoverAfterGpu = true;
            return;
          }
          if (
            !command.nativeCapture ||
            native ||
            recovering ||
            restoringDisplay ||
            current !== generation
          )
            return;
          captureResetPending = false;
          recovering = true;
          void (async () => {
            const replacement = await nativeStream().catch((error) => {
              if (
                current !== generation ||
                !captureResetPending ||
                !(error instanceof Error) ||
                (error.message !== 'DESKTOP_VIDEO_UNAVAILABLE' && error.message !== 'DESKTOP_VIDEO_STOPPED')
              ) throw error;
              return nativeStream();
            });
            const sender = rtc.getSenders().find((item) => item.track?.kind === 'video');
            if (!sender || current !== generation) throw new Error('DESKTOP_VIDEO_STOPPED');
            const video = replacement.getVideoTracks()[0];
            if (video) video.contentHint = profile.contentHint;
            const previousTracks = captured.getVideoTracks();
            await sender.replaceTrack(video);
            if (current !== generation) {
              replacement.getTracks().forEach((track) => track.stop());
              return;
            }
            previousTracks.forEach((track) => {
              track.onended = null;
              track.onmute = null;
              captured.removeTrack?.(track);
              track.stop();
            });
            gpu?.stop();
            gpu = null;
            if (video) captured.addTrack?.(video);
            void applyEncoder?.();
          })()
            .catch(() => {
              if (current === generation) stop();
            })
            .finally(() => {
              if (current !== generation) return;
              recovering = false;
              restoreDisplayCapture?.();
            });
        };
        restoreDisplayCapture = () => {
          const request = displayRestore;
          if (!request || restoringDisplay || recovering || current !== generation) return;
          if (request.sourceId) currentSourceId = request.sourceId;
          if (!native || !currentSourceId || command.cursorOverlay) {
            displayRestore = undefined;
            return;
          }
          restoringDisplay = true;
          void (async () => {
            let replacement: MediaStream | undefined;
            let videoReplaced = false;
            try {
              replacement = await boundedCapture(currentSourceId);
              if (current !== generation || !native || request !== displayRestore) return;
              const video = replacement.getVideoTracks()[0];
              const videoSender = rtc.getSenders().find((item) => item.track?.kind === 'video');
              if (!video || !videoSender) return;
              const originalVideo = videoSender.track;
              video.contentHint = profile.contentHint;
              await videoSender.replaceTrack(video);
              videoReplaced = true;
              if (current !== generation) return;
              if (request !== displayRestore) {
                await videoSender.replaceTrack(originalVideo);
                return;
              }
              const replacementAudio = replacement.getAudioTracks()[0];
              const activeAudioSender =
                rtc.getSenders().find((sender) => sender.track?.kind === 'audio') ??
                rtc.getTransceivers().find((item) => item.receiver.track.kind === 'audio')?.sender;
              if (replacementAudio && activeAudioSender && !command.nativeAudio) {
                const originalAudio = activeAudioSender.track;
                let audioReplaced = false;
                try {
                  await activeAudioSender.replaceTrack(replacementAudio);
                  audioReplaced = true;
                } catch {}
                if (current !== generation) return;
                if (request !== displayRestore) {
                  await Promise.all([
                    videoSender.replaceTrack(originalVideo),
                    audioReplaced && activeAudioSender.replaceTrack(originalAudio),
                  ]);
                  return;
                }
                if (audioReplaced) {
                  captured.getAudioTracks().forEach((track) => {
                    captured.removeTrack?.(track);
                    track.stop();
                  });
                  captured.addTrack?.(replacementAudio);
                }
              }
              const oldNative = native;
              native = null;
              oldNative?.stop();
              captured.getVideoTracks().forEach((track) => {
                track.onended = null;
                track.onmute = null;
                captured.removeTrack?.(track);
                track.stop();
              });
              captured.addTrack?.(video);
              video.onended = () => recoverCapture?.();
              video.onmute = () => recoverCapture?.();
              moving = true;
              if (viewerHidden) void applyViewerHidden();
              void applyEncoder?.();
            } catch {
              if (videoReplaced && current === generation) stop();
            } finally {
              releaseUnused(replacement);
              if (current === generation) {
                restoringDisplay = false;
                if (request === displayRestore) displayRestore = undefined;
                else restoreDisplayCapture?.();
              }
            }
          })();
        };
        fallbackFromGpu = () => {
          if (!gpu || restoringDisplay || recovering || current !== generation) return;
          restoringDisplay = true;
          void (async () => {
            let replacement: MediaStream | undefined;
            try {
              replacement = await fallbackStream();
              const video = replacement.getVideoTracks()[0];
              const videoSender = rtc.getSenders().find((item) => item.track?.kind === 'video');
              if (current !== generation || !gpu || !video || !videoSender) return;
              video.contentHint = profile.contentHint;
              await videoSender.replaceTrack(video);
              if (current !== generation) return;
              const previous = gpu;
              gpu = null;
              captured.getVideoTracks().forEach((track) => captured.removeTrack?.(track));
              previous.stop();
              captured.addTrack?.(video);
              video.onended = () => recoverCapture?.();
              video.onmute = () => recoverCapture?.();
              moving = true;
              if (viewerHidden) void applyViewerHidden();
              void applyEncoder?.();
            } catch {
              if (current === generation) {
                if (command.nativeCapture) recoverAfterGpu = true;
                else stop();
              }
            } finally {
              releaseUnused(replacement);
              if (current === generation) {
                restoringDisplay = false;
                if (recoverAfterGpu) {
                  recoverAfterGpu = false;
                  recoverCapture?.();
                }
              }
            }
          })();
        };
        swapDisplayTrack = async (nextSourceId: string) => {
          if (current !== generation || restoringDisplay || recovering || native || gpu) return false;
          restoringDisplay = true;
          let replacement: MediaStream | undefined;
          try {
            replacement = await boundedCapture(nextSourceId, false, false);
            if (current !== generation || native || gpu) return false;
            const video = replacement.getVideoTracks()[0];
            const videoSender = rtc.getSenders().find((item) => item.track?.kind === 'video');
            if (!video || !videoSender) return false;
            video.contentHint = profile.contentHint;
            await videoSender.replaceTrack(video);
            if (current !== generation) return false;
            currentSourceId = nextSourceId;
            captured.getVideoTracks().forEach((track) => {
              track.onended = null;
              track.onmute = null;
              captured.removeTrack?.(track);
              track.stop();
            });
            captured.addTrack?.(video);
            video.onended = () => recoverCapture?.();
            video.onmute = () => recoverCapture?.();
            moving = true;
            if (viewerHidden) void applyViewerHidden();
            void applyEncoder?.();
            return true;
          } catch {
            return false;
          } finally {
            releaseUnused(replacement);
            if (current === generation) {
              restoringDisplay = false;
              if (displayRestore) restoreDisplayCapture?.();
              else if (captureResetPending) recoverCapture?.();
            }
          }
        };
        if (!gpu)
          captured.getVideoTracks().forEach((track) => {
            track.onended = () => recoverCapture?.();
            track.onmute = () => recoverCapture?.();
          });
        rtc.onconnectionstatechange = () => {
          if (current !== generation) return;
          if (['failed', 'closed'].includes(rtc.connectionState)) {
            stop();
            return;
          }
          clearTimeout(firstFrameTimer);
          if (rtc.connectionState === 'connected') {
            if (native || gpu)
              firstFrameTimer = setTimeout(() => {
                initialFeedbackDue = true;
                void refreshForReceiver();
              }, 250);
            native?.refresh();
          }
          if (rtc.connectionState === 'disconnected') {
            if (!disconnectedTimer)
              disconnectedTimer = setTimeout(() => {
                if (current === generation && rtc.connectionState === 'disconnected') stop();
              }, REMOTE_DESKTOP_NETWORK.disconnectedMs);
          } else {
            clearTimeout(disconnectedTimer);
            disconnectedTimer = undefined;
          }
        };
        let initialFeedbackDue = false;
        let checkedOpeningPicture = false;
        const checkOpeningPicture = (
          sender: RTCRtpSender,
          channel: RTCDataChannel | null,
          owner: NonNullable<typeof native> | GpuCaptureStream,
          encoded: number,
        ) => {
          const track = sender.track;
          let remaining = 6;
          let startupChecks = 4;
          const active = () =>
            current === generation && (native === owner || gpu === owner) && !viewerHidden &&
            rtc.connectionState === 'connected' &&
            (!channel || (inputChannel === channel && channel.readyState === 'open' && channel.protocol === '')) &&
            sender.track === track && track?.readyState !== 'ended';
          const check = (frames: number) => {
            if (!active()) return;
            if (frames === 1 && remaining > 0) {
              remaining--;
              owner.refresh();
            } else if (frames === 0 && startupChecks > 0) {
              startupChecks--;
            } else return;
            if (!remaining) return;
            firstFrameTimer = setTimeout(async () => {
              if (!active()) return;
              try {
                const stats = await sender.getStats();
                for (const stat of stats.values()) {
                  if (stat.type !== 'outbound-rtp' || stat.kind !== 'video') continue;
                  check(stat.framesEncoded);
                  return;
                }
              } catch {}
            }, frames === 1 ? 40 : 60);
          };
          check(encoded);
        };
        const refreshForReceiver = async () => {
          const owner = native ?? gpu;
          if (!owner || viewerHidden || readingFeedback || rtc.connectionState !== 'connected')
            return;
          const sender = rtc.getSenders().find((item) => item.track?.kind === 'video');
          if (!sender?.getStats) return;
          const track = sender.track;
          readingFeedback = true;
          try {
            const stats = await sender.getStats();
            if (current !== generation || (native !== owner && gpu !== owner) || viewerHidden ||
                rtc.connectionState !== 'connected' || sender.track !== track) return;
            for (const stat of stats.values()) {
              if (stat.type !== 'outbound-rtp' || stat.kind !== 'video') continue;
              const requests = keyframeRequests(stat);
              const requested = requests > lastKeyframeRequests;
              lastKeyframeRequests = requests;
              const legacy = inputChannel?.readyState === 'open' && inputChannel.protocol === '';
              const missingGpuKeyframe = owner === gpu && requested && stat.framesEncoded === 1;
              if (initialFeedbackDue && !checkedOpeningPicture && (legacy || missingGpuKeyframe)) {
                checkedOpeningPicture = true;
                checkOpeningPicture(sender, legacy ? inputChannel : null, owner, stat.framesEncoded);
                if (stat.framesEncoded === 1) continue;
              }
              if (!stat.framesEncoded || requested) owner.refresh();
            }
          } catch {
          } finally {
            readingFeedback = false;
          }
        };
        const noteInteractiveInput = (events: DesktopInput[]) => {
          if (current !== generation || !command.settings) return;
          const wasDragging = dragBitrateActive;
          if (dragBitrate) {
            for (const event of events) {
              if (event.kind === 'release' || (event.kind === 'button' && event.button === 0)) {
                primaryDown = event.kind === 'button' && event.down && !viewerHidden && !background;
                if (!primaryDown) dragBitrateActive = false;
              } else if (event.kind === 'move' && primaryDown && !native && !background && !viewerHidden) {
                dragBitrateActive = true;
              }
            }
          }
          const boost =
            !native && !background && !viewerHidden &&
            desktopVideoFramerate(command.settings) < 60 &&
            events.some((event) => event.kind !== 'release');
          if (dragBitrateActive) samplePressure();
          else if (wasDragging) pressure?.release();
          const changed = wasDragging !== dragBitrateActive || (boost && !interactiveBoost);
          if (boost) interactiveBoost = true;
          if (changed) void tune();
          if (!boost && !dragBitrateActive) return;
          clearTimeout(interactiveBoostTimer);
          interactiveBoostTimer = setTimeout(() => {
            if (current !== generation) return;
            const active = interactiveBoost || dragBitrateActive;
            clearInteractiveBoost(false);
            if (active) void tune();
          }, DESKTOP_INTERACTIVE_BOOST_MS);
        };
        boostForDisplaySwitch = () => {
          if (current !== generation) return;
          pressure?.release();
          if (command.settings && !native && !background && !viewerHidden) {
            interactiveBoost = true;
            clearTimeout(interactiveBoostTimer);
            interactiveBoostTimer = setTimeout(() => {
              if (current !== generation) return;
              const active = interactiveBoost || dragBitrateActive;
              clearInteractiveBoost(false);
              if (active) void applyEncoder?.();
            }, DESKTOP_INTERACTIVE_BOOST_MS);
          }
          void applyEncoder?.();
        };
        let lastReliableSequence = -1;
        let lastMoveSequence = -1;
        let pendingMove = 0;
        let releasing = false;
        type MoveBatch = { sequence: number; after?: number; events: DesktopInput[] };
        let deferredMove: MoveBatch | undefined;
        let moveDeadline: ReturnType<typeof setTimeout> | undefined;
        const discardMove = () => {
          clearTimeout(moveDeadline);
          moveDeadline = undefined;
          deferredMove = undefined;
        };
        cancelDeferredMove = discardMove;
        const submitMove = (message: MoveBatch) => {
          if (current !== generation || releasing) return;
          if (pendingMove >= 8) {
            deferredMove = message.after === undefined ? { ...message, after: lastReliableSequence } : message;
            return;
          }
          noteInteractiveInput(message.events);
          pendingMove++;
          void api.input(lease, message.sequence, message.events, true)
            .catch(() => {})
            .finally(() => {
              pendingMove--;
              if (deferredMove && moveDeadline === undefined) flushMove();
            });
        };
        const flushMove = () => {
          const move = deferredMove;
          discardMove();
          if (move && (move.after ?? 0) >= lastReliableSequence) submitMove(move);
        };
        rtc.ondatachannel = ({ channel }) => {
          if (channel.label === 'input-move-v1') {
            channel.onclose = discardMove;
            channel.onmessage = ({ data }) => {
              if (current !== generation || channel.readyState !== 'open') return;
              if (typeof data !== 'string' || data.length > 32_768) {
                channel.close();
                return;
              }
              try {
                const message = JSON.parse(data) as MoveBatch;
                if (
                  !Number.isSafeInteger(message.sequence) ||
                  message.sequence < 0 ||
                  (message.after !== undefined &&
                    (!Number.isSafeInteger(message.after) || message.after < 0)) ||
                  !Array.isArray(message.events) ||
                  !message.events.length ||
                  message.events.length > 64 ||
                  !message.events.every(isDesktopInput) ||
                  !message.events.every(isUnorderedMoveInput)
                ) {
                  channel.close();
                  return;
                }
                if (message.after !== undefined && message.after < lastReliableSequence) return;
                if (message.sequence <= lastMoveSequence) return;
                lastMoveSequence = message.sequence;
                if (releasing) return;
                if ((message.after ?? 0) > Math.max(0, lastReliableSequence)) {
                  deferredMove = message;
                  moveDeadline ??= setTimeout(discardMove, 100);
                  return;
                }
                discardMove();
                submitMove(message);
              } catch {
                channel.close();
              }
            };
            return;
          }
          if (channel.label !== 'input-v1') {
            channel.close();
            return;
          }
          inputChannel = channel;
          channel.onclose = discardMove;
          const inputOpened = () => {
            if (current !== generation || inputChannel !== channel || channel.readyState !== 'open') return;
            if (initialFeedbackDue && !checkedOpeningPicture && native && channel.protocol === '')
              void refreshForReceiver();
          };
          channel.onopen = inputOpened;
          inputOpened();
          if (command.cursorOverlay) {
            let lastCursor = '';
            const sendCursor = () => {
              if (
                latestCursor === undefined ||
                channel.readyState !== 'open' ||
                current !== generation ||
                channel.bufferedAmount > 65536
              )
                return;
              const data = JSON.stringify({ type: 'cursor', cursor: latestCursor });
              if (data !== lastCursor) {
                channel.send(data);
                lastCursor = data;
              }
            };
            pushCursor = sendCursor;
            channel.onopen = () => {
              inputOpened();
              sendCursor();
            };
            sendCursor();
            cursorTimer = setInterval(sendCursor, 50);
          }
          let pending = 0;
          let requests = 0;
          let challenge = '';
          heartbeat = setInterval(() => {
            // Encoder ceilings follow state, not events: an update the encoder
            // rejected converges here, and a matching encoder is left untouched.
            if (current === generation) {
              void applyEncoder?.();
              void refreshForReceiver();
            }
            // Keep one outstanding challenge until its reply arrives. The host
            // lease bounds silence; replacing it here rejects valid slow pongs.
            if (channel.readyState !== 'open' || current !== generation || challenge) return;
            challenge = crypto.randomUUID();
            channel.send(JSON.stringify({ type: 'viewPing', challenge }));
          }, 2000);
          channel.onmessage = ({ data }) => {
            if (current !== generation || channel.readyState !== 'open') return;
            if (typeof data === 'string' && challenge && data === challenge) {
              challenge = '';
              void api.viewHeartbeat(lease).catch(() => {});
              return;
            }
            if (typeof data !== 'string' || data.length > 32_768) {
              stop();
              void api.stop().catch(() => {});
              return;
            }
            try {
              const message = JSON.parse(data) as { sequence: number; events: DesktopInput[] };
              // Control requests share the channel so they keep their order with input.
              const id = channelRequestId(message);
              if (id) {
                const send = (reply: RemoteDesktopChannelReply) => {
                  if (current !== generation || channel.readyState !== 'open') return;
                  let data = JSON.stringify(reply);
                  if (data.length > REMOTE_DESKTOP_CHANNEL_MAX_BYTES)
                    data = JSON.stringify({
                      type: 'reply',
                      id,
                      ok: false,
                      error: 'DESKTOP_REPLY_TOO_LARGE',
                    } satisfies RemoteDesktopChannelReply);
                  channel.send(data);
                };
                let request: RemoteDesktopChannelRequestMessage | null = null;
                try {
                  request = parseRemoteDesktopChannelRequest(message);
                } catch {}
                // A newer viewer may move more operations here; refusing one
                // lets it fall back to the relay instead of losing the session.
                if (!request || !api.request) {
                  send({ type: 'reply', id, ok: false, error: 'DESKTOP_CHANNEL_UNSUPPORTED' });
                  return;
                }
                // Requests have their own bound so they never end the input session.
                if (requests >= 8) {
                  send({ type: 'reply', id, ok: false, error: 'DESKTOP_CHANNEL_BUSY' });
                  return;
                }
                requests++;
                void api
                  .request(lease, request.request)
                  .then(
                    (result): RemoteDesktopChannelReply =>
                      result.ok
                        ? { type: 'reply', id: request.id, ok: true, result: result.result }
                        : { type: 'reply', id: request.id, ok: false, error: result.error },
                    (): RemoteDesktopChannelReply => ({
                      type: 'reply',
                      id: request.id,
                      ok: false,
                      error: 'DESKTOP_REQUEST_FAILED',
                    }),
                  )
                  .then((reply) => {
                    send(reply);
                    if (
                      request.request.op === 'switchDisplay' &&
                      reply.ok &&
                      reply.result &&
                      typeof reply.result === 'object' &&
                      (reply.result as { videoKept?: unknown }).videoKept === false
                    ) {
                      setTimeout(() => {
                        if (current === generation && activeLease === lease) stop();
                      }, 250);
                    }
                  })
                  .finally(() => {
                    requests--;
                  });
                return;
              }
              if (
                !Number.isSafeInteger(message.sequence) ||
                !Array.isArray(message.events) ||
                message.events.length > 64 ||
                !message.events.every(isDesktopInput)
              ) {
                stop();
                void api.stop().catch(() => {});
                return;
              }
              if (message.sequence <= lastReliableSequence) return;
              lastReliableSequence = message.sequence;
              if (releasing) return;
              if (pending >= 8) {
                // A valid burst is congestion, not a reason to end the lease.
                // Drop stale input until held keys/buttons are released, but
                // keep requests and PiP heartbeats on this channel working.
                releasing = true;
                discardMove();
                noteInteractiveInput([{ kind: 'release' }]);
                void api
                  .input(lease, message.sequence, [{ kind: 'release' }])
                  .catch(() => channel.close())
                  .finally(() => {
                    releasing = false;
                  });
                return;
              }
              noteInteractiveInput(message.events);
              pending++;
              void api
                .input(lease, message.sequence, message.events)
                .catch(() => channel.close())
                .finally(() => {
                  pending--;
                });
              if (deferredMove && (deferredMove.after ?? 0) <= message.sequence) flushMove();
            } catch {
              stop();
              void api.stop().catch(() => {});
            }
          };
        };
        stream.getTracks().forEach((track) => {
          if (track.kind === 'video') track.contentHint = profile.contentHint;
          rtc.addTrack(track, captured);
        });
        if (captureResetPending && !native && current === generation) recoverCapture?.();
        if (displayRestore && current === generation) restoreDisplayCapture();
        await rtc.setRemoteDescription({
          type: 'offer',
          sdp:
            command.settings && command.sdp
              ? withDesktopBitrateHints(command.sdp, dragBitrate && !native
                  ? { ...profile, minBitrateKbps: WINDOWS_AUTO_MIN_KBPS }
                  : profile)
              : command.sdp,
        });
        const preferred = command.settings
          ? await preferHardwareVideoCodecs(
              rtc,
              captured.getVideoTracks()[0],
              fps,
              desktopEncoderLimits(command.settings, background).maxBitrate,
            )
          : undefined;
        if (current !== generation) throw new Error('DESKTOP_VIDEO_STOPPED');
        // Negotiate audio now even when permission is not ready. replaceTrack
        // can fill this sender later without interrupting video or the data channel.
        const audioTransceiver =
          command.settings?.audio && !captured.getAudioTracks().length
            ? rtc.getTransceivers().find((item) => item.receiver.track.kind === 'audio')
            : undefined;
        const audioSender =
          audioTransceiver?.sender ??
          rtc.getSenders().find((sender) => sender.track?.kind === 'audio');
        if (audioTransceiver && audioSender) {
          audioTransceiver.direction = 'sendonly';
          // Both receivers must belong to the same stream, including when
          // the viewer observes the initially silent audio track before video.
          audioSender.setStreams(captured);
        }
        if (command.nativeAudio && command.settings?.audio && api.nativeAudio && audioSender) {
          let reset = 0;
          resetAudio = (resume) => {
            const revision = ++reset;
            audio?.stop();
            audio = null;
            const valid = () => current === generation && revision === reset;
            if (!resume) return;
            void (async () => {
              let replacement: Awaited<ReturnType<typeof nativeAudioStream>> | undefined;
              try {
                replacement = await nativeAudioStream(() => api.nativeAudio!(lease), valid);
                if (!valid()) return;
                await audioSender.replaceTrack(replacement.track);
                if (!valid()) return;
                captured.getAudioTracks().forEach((track) => captured.removeTrack(track));
                captured.addTrack(replacement.track);
                audio = replacement;
                replacement = undefined;
              } catch {
                // Optional audio must not interrupt the live video connection.
              } finally {
                replacement?.stop();
              }
            })();
          };
        }
        const answer = await rtc.createAnswer();
        const answerSdp = typeof answer.sdp === 'string' ? withOpusStereoHints(answer.sdp) : undefined;
        await rtc.setLocalDescription(answerSdp !== undefined && answerSdp !== answer.sdp ? { type: answer.type, sdp: answerSdp } : answer);
        if (current !== generation) throw new Error('DESKTOP_VIDEO_STOPPED');
        if (preferred) {
          await updateVideoSenders((parameters) => {
            let codec: RTCRtpCodec | undefined;
            for (const p of preferred) {
              codec = parameters.codecs.find((candidate) => {
                const fmtp = candidate.sdpFmtpLine?.split(';') ?? [];
                return (
                  candidate.mimeType === p.mimeType &&
                  (p.sdpFmtpLine?.split(';') ?? []).every((part) => fmtp.includes(part))
                );
              });
              if (codec) break;
            }
            if (!codec) return false;
            for (const encoding of parameters.encodings) Object.assign(encoding, { codec });
            return true;
          });
        }
        if (command.settings) {
          // Published before the first update, so a change arriving meanwhile queues after it.
          applyEncoder = tune;
          if (!(await tune())) throw new Error('DESKTOP_VIDEO_UNAVAILABLE');
        }
        if ((pressure || macPressure) && current === generation)
          pressureTimer = setInterval(samplePressure, 250);
        if (viewerHidden) void applyViewerHidden();
        if (!command.attemptId)
          await new Promise<void>((resolve) => {
            finishGathering = resolve;
            if (rtc.iceGatheringState === 'complete') {
              resolve();
              return;
            }
            gatheringTimer = setTimeout(resolve, REMOTE_DESKTOP_NETWORK.legacyGatherMs);
            rtc.onicegatheringstatechange = () => {
              if (rtc.iceGatheringState === 'complete') {
                clearTimeout(gatheringTimer);
                resolve();
              }
            };
          });
        if (current === generation) await api.reply(command.id, rtc.localDescription?.sdp ?? null);
        const retryAudio = async (retry: number, initial = false): Promise<void> => {
          await captureSettled;
          if (!audioSender || current !== generation || retry >= DESKTOP_AUDIO_RETRY_MS.length)
            return;
          audioRetryTimer = setTimeout(() => {
            audioRetryTimer = undefined;
            void (async () => {
              let replacement: MediaStream | undefined;
              let retained: MediaStreamTrack | undefined;
              try {
                if (current !== generation) return;
                replacement = await boundedCapture(currentSourceId, true);
                const track = replacement.getAudioTracks()[0];
                if (!track || current !== generation) return;
                await audioSender.replaceTrack(track);
                if (current !== generation) return;
                captured.addTrack(track);
                retained = track;
              } catch {
              } finally {
                replacement?.getTracks().forEach((track) => {
                  if (track !== retained) track.stop();
                });
                if (!retained) void retryAudio(initial ? retry : retry + 1);
              }
            })();
          }, initial ? 0 : DESKTOP_AUDIO_RETRY_MS[retry]);
        };
        if (audioTransceiver && !command.nativeAudio) void retryAudio(0, startLoopbackAfterAnswer);
      } catch (error) {
        if (current === generation) {
          stop();
          const code = error instanceof Error ? error.message : '';
          await api
            .reply(command.id, {
              error:
                code === 'DESKTOP_AUDIO_UNAVAILABLE'
                  ? code
                  : code === 'DESKTOP_VIDEO_TIMEOUT'
                    ? code
                    : 'DESKTOP_VIDEO_UNAVAILABLE',
            })
            .catch(() => {});
        }
      }
    })();
  });
  void api.registerHost().catch(() => stop());

  return () => {
    unsubscribe();
    stop();
    portal.stop();
  };
}
