// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, expect, it } from 'vitest';

import { DEFAULT_PEER_INBOX_PREFERENCES, type PeerInboxSnapshot } from '@/../shared/peerInbox';
import { usePeerInboxSelection } from '../usePeerInboxSelection';

const snapshot: PeerInboxSnapshot = {
  available: true, handlesHere: true, preferences: DEFAULT_PEER_INBOX_PREFERENCES,
  settings: { enabled: true, deviceId: 'local', thisDevice: 'local', revision: 1, seenAt: null, unseen: 0 },
  messages: ['first', 'second'].map((id, index) => ({
    id, seq: String(2 - index), threadId: id, fromId: 'sender', toId: 'me', replyToId: null, text: id,
    createdAt: new Date(2000 - index).toISOString(), recalled: false, state: 'handled',
  })),
  people: {}, contacts: [], sessions: { second: 'target' }, processing: [], capped: [],
};

// 只挂载列表选择和关联任务路由，不依赖收件箱 IPC 或登录会话。
function InboxSelection() {
  const navigate = useNavigate();
  const { entries, selected, selectEntry } = usePeerInboxSelection(snapshot);
  const taskId = selected && snapshot.sessions[selected.id];
  return (
    <>
      {[...entries.open, ...entries.done].map(entry => (
        <button key={entry.id} aria-current={selected?.id === entry.id} onClick={() => selectEntry(entry.id)}>
          {entry.id}
        </button>
      ))}
      <article>{selected?.id}</article>
      {taskId && <button onClick={() => navigate(`/cc-agent/${taskId}`)}>打开关联任务</button>}
    </>
  );
}

function BackButton() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Back</button>;
}

afterEach(() => {
  cleanup();
});

it('restores the selected message after visiting its task without adding a history step', async () => {
  render(
    <MemoryRouter initialEntries={['/previous', '/messages']}>
      <BackButton />
      <Routes>
        <Route path="/previous" element={<div>Previous</div>} />
        <Route path="/messages" element={<InboxSelection />} />
        <Route path="/cc-agent/target" element={<div>Target</div>} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('second'));
  fireEvent.click(await screen.findByText('打开关联任务'));
  await screen.findByText('Target');
  fireEvent.click(screen.getByText('Back'));
  expect((await screen.findByRole('article')).textContent).toContain('second');
  expect(screen.getByRole('button', { current: true }).textContent).toContain('second');
  fireEvent.click(screen.getByText('Back'));
  await screen.findByText('Previous');
});
