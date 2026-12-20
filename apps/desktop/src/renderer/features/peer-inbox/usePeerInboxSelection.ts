import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import type { PeerInboxSnapshot } from '@/../shared/peerInbox';
import { peerInboxEntries } from './peerInboxView';

// 沿用上游 #21873 的路由状态，返回关联任务之前的收件箱时恢复选中项。
export function usePeerInboxSelection(snapshot: PeerInboxSnapshot) {
  const location = useLocation();
  const navigate = useNavigate();
  const selectedId = location.state?.peerInboxEntryId;
  const selectEntry = (id: string) => {
    void navigate(location, { replace: true, state: { ...location.state, peerInboxEntryId: id } });
  };
  const entries = useMemo(() => peerInboxEntries(snapshot), [snapshot]);
  const all = useMemo(() => [...entries.open, ...entries.done], [entries]);
  const selected = all.find(entry => entry.id === selectedId) ?? all[0] ?? null;
  return { entries, selected, selectEntry };
}
