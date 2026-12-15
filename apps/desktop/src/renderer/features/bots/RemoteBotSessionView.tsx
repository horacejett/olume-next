import { hasLoadedBotProfiles, useBotProfiles } from './botStore';
import { CANONICAL_COMPANION_ROUTE_PARAM } from './botSessionOwners';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { Button } from '@/components/ui/button';
import { REMOTE_RESOURCE_GET_CHANNEL, type RemoteResourceGetRequest } from '@cindy/device-link';
import { Suspense, lazy, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CCAgentSessionView } from '@/features/cc-agent/CCAgentSessionView';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import type { Session } from '@/lib/ccAgent.types';
import { Spinner } from '@/components/ui/spinner';
import { BotAvatar } from './BotAvatar';
import { parseRemoteBots, type RemoteBot } from './remoteBotRoster';
import { markRemoteBotRead, readRemoteBots, useRemoteBots } from './useRemoteBots';
import { useBotIslandVisibleSession } from './useBotIslandVisibleSession';
import { companionCloudApi, useCompanionCloud } from './companionCloudStore';
import { cloudCompanionAt } from './companionCloudPresentation';
import { useDelayedFlag } from '@/features/cc-agent/workdir-browse/hooks/useDelayedFlag';
// Loaded only when a main computer is offline; keeps the live remote path light.
const CloudCompanionOfflineView = lazy(() => import('./CloudCompanionOfflineView')
  .then((module) => ({ default: module.CloudCompanionOfflineView })));

/** How long an open chat stays in place while its main computer cannot be reached. */
export const CLOUD_HOME_GRACE_MS = 15_000;

/** The session id comes from the host's collection, never from an arbitrary URL. */
export function RemoteBotSessionView() {
  const { deviceId, botId, sessionId: requestedSessionId } = useParams();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const cloud = useCompanionCloud();
  const bots = useRemoteBots();
  const profiles = useBotProfiles();
  const location = useLocation();
  const actor = cloud.enabled ? cloud.actors.find(row => row.externalId === botId) : undefined;
  const home = actor?.homeDeviceId;
  if (!requestedSessionId && deviceId && botId) {
    if (home && home !== deviceId && home !== cloud.selfDeviceId) {
      return <Navigate to={`/bots/remote/${encodeURIComponent(home)}/${encodeURIComponent(botId)}${location.search}`} state={location.state} replace />;
    }
    if (
      home && home === cloud.selfDeviceId && deviceId !== cloud.selfDeviceId
      && !cloud.demotedBotIds.includes(botId)
      && hasLoadedBotProfiles() && profiles.some(profile => profile.id === botId)
    ) {
      return <Navigate to={`/bots/${encodeURIComponent(botId)}`} replace />;
    }
    if (!home) {
      const current = bots.find(row => row.id === botId && row.deviceId === deviceId);
      if (current && !current.online && current.connectionKnown !== false && current.sessionId) {
        const migrated = bots.filter(row =>
          row.id === botId && row.deviceId !== deviceId && row.online && row.sessionId === current.sessionId);
        if (migrated.length === 1) {
          return <Navigate to={`/bots/remote/${encodeURIComponent(migrated[0]!.deviceId)}/${encodeURIComponent(botId)}${location.search}`} state={location.state} replace />;
        }
      }
    }
  }
  return <RemoteBotSessionGate key={JSON.stringify([owner.dataOwnerId, owner.generation, deviceId, botId, requestedSessionId, actor?.id, home, cloud.humanActorId, cloud.selfDeviceId, location.search])} />;
}

function RemoteBotSessionGate() {
  const { deviceId, botId, sessionId: requestedSessionId } = useParams();
  const location = useLocation();
  const canonicalEntry = new URLSearchParams(location.search).get(CANONICAL_COMPANION_ROUTE_PARAM) === '1';
  const [originalTask, setOriginalTask] = useState(false);
  const { t } = useTranslation();
  const bots = useRemoteBots();
  const bot = bots.find((row) => row.id === botId && row.deviceId === deviceId);
  const cloud = useCompanionCloud();
  const cloudActor = cloudCompanionAt(cloud, deviceId, botId);
  const [ready, setReady] = useState<(RemoteBot & { sessionId: string; canonicalChat: true }) | null>(null);
  const [validatedSessionId, setValidatedSessionId] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const sessionId = bot?.sessionId;
  const unavailableHome = cloud.enabled && (deviceId === cloud.selfDeviceId || cloud.actors.some(
    actor => actor.externalId === botId && actor.homeDeviceId && actor.homeDeviceId !== deviceId,
  ));
  const readOwner = useRef(getDataOwnerGeneration());
  useEffect(() => {
    let disposed = false;
    const owner = getDataOwnerGeneration();
    setFailed(false);
    setOriginalTask(false);
    setValidatedSessionId(undefined);
    if (!deviceId || !bot?.online) return;
    if (unavailableHome) {
      setFailed(true);
      return;
    }
    const request: RemoteResourceGetRequest = {
      client: { protocolVersion: 1, primitives: ['status', 'session-link'] },
      ref: { collectionId: 'teammates', kind: 'bot', id: bot.id },
    };
    void (async () => {
      const resource = await window.electronAPI.deviceLink.invoke(
        deviceId,
        REMOTE_RESOURCE_GET_CHANNEL,
        [request],
      );
      if (disposed || !isDataOwnerGenerationCurrent(owner)) return;
      const [resolved] = parseRemoteBots(
        { collectionId: 'teammates', items: [resource] },
        deviceId,
        bot.deviceName,
      );
      if (!resolved || resolved.id !== bot.id || !resolved.sessionId) { setReady(null); throw new Error('Companion is not ready'); }
      const canonicalId = resolved.sessionId;
      if (requestedSessionId && (!canonicalEntry || canonicalId !== requestedSessionId || requestedSessionId !== sessionId)) {
        setOriginalTask(true);
        return;
      }
      const existingOrigin = remoteProjectsStore.getSessionDeviceId(canonicalId);
      const localOrigin = remoteProjectsStore.hasLocalCompanionSessionOrigin(canonicalId);
      const needsRebind = localOrigin || Boolean(existingOrigin && existingOrigin !== deviceId);
      if (needsRebind && !remoteProjectsStore.canRebindCompanionSessionOrigin(canonicalId, deviceId))
        throw new Error('Conflicting remote session owner');
      const confirmHome = async () => {
        if (!cloud.enabled && !localOrigin) {
          const copies = readRemoteBots().filter(row => row.id === resolved.id && row.sessionId === canonicalId);
          const online = copies.filter(row => row.online);
          if (online.length === 1 && online[0]?.deviceId === deviceId
            && copies.some(row => row.deviceId === existingOrigin && !row.online && row.connectionKnown !== false)) return;
        }
        if (!cloud.enabled || !cloud.humanActorId || !cloudActor?.id
          || cloudActor.homeDeviceId !== deviceId) throw new Error('Conflicting remote session owner');
        const current = await companionCloudApi()?.getCompanionCloudState();
        if (!current?.enabled || current.humanActorId !== cloud.humanActorId
          || current.selfDeviceId !== cloud.selfDeviceId
          || !current.actors.some(actor => actor.id === cloudActor.id
            && actor.externalId === resolved.id && actor.homeDeviceId === deviceId))
          throw new Error('Conflicting remote session owner');
      };
      if (needsRebind) {
        await confirmHome();
        if (disposed || !isDataOwnerGenerationCurrent(owner)) return;
      } else remoteProjectsStore.pinSessionOrigin(deviceId, canonicalId);
      const isSessionReadCurrent = remoteProjectsStore.captureSessionRead(deviceId, canonicalId);
      const value = await window.electronAPI.deviceLink.invoke(deviceId, 'local-db:sessions:get', [
        canonicalId,
      ]);
      if (disposed || !isDataOwnerGenerationCurrent(owner)) return;
      const currentOrigin = remoteProjectsStore.getSessionDeviceId(canonicalId);
      if ((!localOrigin && remoteProjectsStore.hasLocalCompanionSessionOrigin(canonicalId)) ||
        (!needsRebind && currentOrigin && currentOrigin !== deviceId)) throw new Error('Conflicting remote session owner');
      const readIsCurrent = isSessionReadCurrent();
      const currentMirror = remoteProjectsStore.getDeviceSessions(deviceId).find((row) => row.id === canonicalId);
      const session = readIsCurrent ? value as Session | null : currentMirror;
      if (!session || session.id !== canonicalId || session.source !== 'bot' ||
        session.status !== 'active' ||
        (!readIsCurrent && session.deviceLinkConnectionStatus !== 'connected'))
        { setReady(null); throw new Error('Invalid remote companion session'); }
      if (needsRebind) {
        await confirmHome();
        if (disposed || !isDataOwnerGenerationCurrent(owner)) return;
        const origin = remoteProjectsStore.getSessionDeviceId(canonicalId);
        if (!readIsCurrent || !isSessionReadCurrent()
          || (origin && origin !== existingOrigin && origin !== deviceId)
          || (!localOrigin && remoteProjectsStore.hasLocalCompanionSessionOrigin(canonicalId)))
          throw new Error('Conflicting remote session owner');
        const rebound = remoteProjectsStore.rebindCompanionSessionOrigin(
          deviceId,
          currentMirror?.deviceLinkDeviceName ?? bot.deviceName,
          isSessionReadCurrent.mergeActivity(session),
          { merge: readIsCurrent },
        );
        if (rebound !== true) { setReady(null); throw new Error('Conflicting remote session owner'); }
      } else {
        remoteProjectsStore.markCompanionSessionOrigin(deviceId, canonicalId);
        if (readIsCurrent) {
          remoteProjectsStore.mergeDeviceSessions(deviceId, currentMirror?.deviceLinkDeviceName ?? bot.deviceName, [
            isSessionReadCurrent.mergeActivity(session),
          ]);
        }
      }
      readOwner.current = owner;
      setReady({ ...resolved, sessionId: canonicalId, canonicalChat: true });
      setValidatedSessionId(sessionId);
    })().catch(() => {
      if (!disposed && isDataOwnerGenerationCurrent(owner)) setFailed(true);
    });
    return () => {
      disposed = true;
    };
  }, [deviceId, botId, sessionId, bot?.online, bot?.deviceName, requestedSessionId, canonicalEntry, unavailableHome, retry]);

  const acknowledge = useCallback((at: number) => {
    if (isDataOwnerGenerationCurrent(readOwner.current) && bot?.online && !failed && ready?.id === bot.id && ready.deviceId === bot.deviceId
      && validatedSessionId === bot.sessionId) {
      markRemoteBotRead(bot.deviceId, bot.id, Math.min(at, bot.lastReplyAt ?? 0));
    }
  }, [bot, failed, ready, validatedSessionId]);

  const liveChat = !!bot && !failed && !!ready?.sessionId && ready.id === botId && ready.deviceId === deviceId;
  // Like a local companion chat: once the chat is shown, the island card for this Session is read.
  useBotIslandVisibleSession(liveChat ? ready!.sessionId : null);
  const homeAway = !!cloudActor && !!deviceId && !!botId && cloudActor.homeDeviceId !== cloud.selfDeviceId
    && (!bot || (!bot.online && bot.connectionKnown !== false));
  // Like IM, a brief drop keeps the open chat in place (cloud-companions.md §3.1).
  const homeAwayLong = useDelayedFlag(homeAway && liveChat, CLOUD_HOME_GRACE_MS);
  if (requestedSessionId && deviceId && (originalTask || (!canonicalEntry && (!bot?.online || failed)))) {
    const query = new URLSearchParams(location.search);
    query.delete(CANONICAL_COMPANION_ROUTE_PARAM);
    query.set('device', deviceId);
    return <Navigate to={`/cc-agent/${encodeURIComponent(requestedSessionId)}?${query}`} state={location.state} replace />;
  }
  // Its main computer is offline (or never reachable here): read the cloud conversation
  // and offer to continue on this computer instead of a stale read-only mirror.
  if (cloudActor && deviceId && botId && homeAway && (!liveChat || homeAwayLong)) {
    return (
      <Suspense fallback={<main className="flex h-full items-center justify-center bg-[var(--surface)]"><Spinner size={18} /></main>}>
      <CloudCompanionOfflineView
        key={`${deviceId}:${botId}`}
        botId={botId}
        deviceId={deviceId}
        name={bot?.name || cloudActor.name}
        avatar={bot?.avatar || cloudActor.avatar}
        avatarColor={bot?.avatarColor}
        deviceName={bot?.deviceName || cloudActor.homeDevice?.name || ''}
        reachable={!bot && cloudActor.homeDevice?.online === true}
      />
      </Suspense>
    );
  }
  if (bot && !failed && ready?.sessionId && ready.id === botId && ready.deviceId === deviceId) {
    return (
      <CCAgentSessionView
        key={`${deviceId}:${ready.sessionId}`}
        sessionIdProp={ready.sessionId}
        routeOwner
        botIdentity={ready}
        onBotReadThrough={acknowledge}
        readOnly={!bot.online || validatedSessionId !== bot.sessionId || failed}
      />
    );
  }
  return (
    <main className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--surface)] px-6 text-center">
      {bot ? <BotAvatar bot={bot} size="lg" /> : null}
      <p className="text-14 text-[var(--text-secondary)]">
        {failed
          ? t('bots.sessionLoadFailedDescription')
          : bot && !bot.online
            ? t('bots.remote.offlineDescription', { name: bot.name, device: bot.deviceName })
            : !sessionId
              ? t('bots.remote.preparing')
              : t('ccAgent.common.loading')}
      </p>
      {sessionId && bot?.online && !failed ? <Spinner size={18} /> : null}
      {failed ? (
        <Button
          variant="secondary"
          size="md"
          compact
          type="button"
          onClick={() => setRetry((n) => n + 1)}
        >
          {t('bots.retry')}
        </Button>
      ) : null}
    </main>
  );
}
