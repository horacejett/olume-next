// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSyncExternalStore } from 'react';
import { GHOST_CARD_SPAWN_SEP } from '../../../../shared/ghost';
import { GhostToolCard, MailCardEditor } from '../GhostToolCard';
import { renderMailCard } from '../../../../main/cindy-brain/mailCards';
import { __resetGhostCardStoreForTest, getGhostCardEntry, getGhostCardSnapshot, ingestCardPush, subscribeGhostCards } from '@/cindy-brain/ghostCardStore';
import type { MailCardData } from '@cindy/maker-shared/ghost-card-form';
import { pendingGhostCardFormDelivery } from '@cindy/maker-shared/ghost-card-form';

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/cindy-brain/useGhostCardThemeVars', () => ({ useGhostCardThemeVars: () => '' }));
vi.mock('@/features/right-sidebar/lib/mailPreview', () => ({ openMailCard: vi.fn() }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); __resetGhostCardStoreForTest(); });

// Regression: an old useId must not block chat after the failed editor is gone.
it('releases a failed view on unmount and allows the remounted editor to sync', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const dispatch = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
  vi.stubGlobal('electronAPI', { ghosts: { dispatchCardAction: dispatch } });
  const mail: MailCardData = { accountId: 'account', draftId: 'draft', key: '20000000-0000-0000-0000-000000000000',
    from: 'sender', fields: ['to', 'cc', 'bcc', 'subject', 'body'].map(name => ({ name, label: name, value: '', multiline: name === 'body' })),
    attachments: [], state: 'draft', status: 'Synced', sendLabel: 'Send', fromLabel: 'From' };
  const props = { callId: 'failed-view', sessionId: 'reopened-session', height: 80, html: renderMailCard(mail) };
  const first = render(<MailCardEditor {...props} />);
  fireEvent.change(screen.getByLabelText('body'), { target: { value: 'First edit' } });
  await act(async () => {});
  expect(await pendingGhostCardFormDelivery(props.sessionId)).toBe(false);
  first.unmount();
  await act(async () => {});
  expect(pendingGhostCardFormDelivery(props.sessionId)).toBeUndefined();
  render(<MailCardEditor {...props} />);
  fireEvent.change(screen.getByLabelText('body'), { target: { value: 'New edit' } });
  await act(async () => {});
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(pendingGhostCardFormDelivery(props.sessionId)).toBeUndefined();
});

// Regression boundary (unit): two views of one draft. Form-only tests do not
// cover the send bridge: sending from the stale view must use the delivered edit.
it('sends the latest delivered text when the other view has not repainted yet', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const mail: MailCardData = { accountId: 'account', draftId: 'draft', key: '10000000-0000-0000-0000-000000000000',
    from: 'sender', fields: ['to', 'cc', 'bcc', 'subject', 'body'].map(name => ({ name, label: name, value: name === 'body' ? 'Original' : '', multiline: name === 'body' })),
    attachments: [], state: 'draft', status: 'Synced', sendLabel: 'Send', fromLabel: 'From' };
  const callId = 'shared-editor-test';
  let complete!: () => void;
  const dispatch = vi.fn((_id: string, action: string, _prompt: unknown, values: Record<string, string>) => {
    if (action.startsWith('mail:change:')) return new Promise<{ ok: boolean }>(resolve => {
      complete = () => {
        ingestCardPush({ callId, sessionId: 'editor-session', ghostId: 'provider', toolUseId: null, height: 80,
          html: renderMailCard({ ...mail, fields: mail.fields.map(f => ({ ...f, value: values[f.name] })) }) });
        resolve({ ok: true });
      };
    });
    return Promise.resolve({ ok: true });
  });
  vi.stubGlobal('electronAPI', { ghosts: { dispatchCardAction: dispatch } });
  const props = { callId, sessionId: 'editor-session', height: 80, html: renderMailCard(mail) };
  render(<><MailCardEditor {...props} /><MailCardEditor {...props} /></>);
  fireEvent.change(screen.getAllByLabelText('body')[0], { target: { value: 'Edited in sidebar' } });
  await act(async () => {});
  const frame = screen.getAllByTitle('mailReader.title')[1] as HTMLIFrameElement;
  frame.contentDocument!.open(); frame.contentDocument!.write(frame.srcdoc); frame.contentDocument!.close();
  fireEvent.load(frame);
  fireEvent.click(frame.contentDocument!.querySelector('[data-ghost-submit]')!);
  await act(async () => {});
  expect(dispatch).toHaveBeenCalledTimes(1);
  await act(async () => complete());
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[1][1]).toBe(`mail:send:${mail.key}`);
  expect(dispatch.mock.calls[1][3].body).toBe('Edited in sidebar');
});

const heightCard = { callId: 'height-card', ghostId: 'xd-sites', toolUseId: null, html: '<div>Card</div>', height: 160 };

function StoredToolCard() {
  const entry = useSyncExternalStore(subscribeGhostCards, getGhostCardSnapshot).byCallId.get(heightCard.callId);
  if (entry?.status !== 'ready') throw new Error('Expected a loaded card');
  return <GhostToolCard callId={heightCard.callId} ghostId={entry.ghostId} html={entry.html}
    height={entry.height} running={false} toolName="demo" toolInput={null} />;
}

async function measureCard(frame: HTMLIFrameElement, height: () => number) {
  const doc = frame.contentDocument!;
  await act(async () => {
    doc.open();
    doc.write(frame.srcdoc);
    doc.close();
  });
  return vi.spyOn(doc.body, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 300, height()));
}

it('preserves the cached height while the empty initial iframe still reports a scroll height', async () => {
  const reportCardHeight = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('electronAPI', { ghosts: { reportCardHeight } });
  ingestCardPush(heightCard);
  const { container } = render(<StoredToolCard />);
  const frame = container.querySelector('iframe')!;
  const blank = frame.contentDocument!;
  expect(blank.URL).toBe('about:blank');
  Object.defineProperty(blank.body, 'scrollHeight', { value: 48 });
  await act(async () => { fireEvent.load(frame); });
  expect(frame.style.height).toBe('160px');
  expect(getGhostCardEntry(heightCard.callId)).toMatchObject({ height: 160 });
  expect(reportCardHeight).not.toHaveBeenCalled();
});

it('settles a viewport-dependent card without measuring again on height feedback', async () => {
  const reportCardHeight = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('electronAPI', { ghosts: { reportCardHeight } });
  ingestCardPush(heightCard);
  const { container } = render(<StoredToolCard />);
  const frame = container.querySelector('iframe')!;
  const read = await measureCard(frame, () => parseFloat(frame.style.height) + 4);
  fireEvent.load(frame);
  expect(frame.style.height).toBe('164px');
  expect(reportCardHeight).not.toHaveBeenCalled();
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);
  expect(getGhostCardEntry(heightCard.callId)).toMatchObject({ height: 164 });
  expect(reportCardHeight).toHaveBeenCalledExactlyOnceWith(heightCard.callId, 164);
});

it('keeps different widths of the same spawned card from feeding heights back into each other', async () => {
  const reportCardHeight = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('electronAPI', { ghosts: { reportCardHeight } });
  const callId = heightCard.callId + GHOST_CARD_SPAWN_SEP + '1';
  ingestCardPush(heightCard);
  ingestCardPush({ ...heightCard, callId });
  const { container } = render(<>
    <div style={{ width: 240 }}><StoredToolCard /></div>
    <div style={{ width: 400 }}><StoredToolCard /></div>
  </>);
  const [, narrow, , wide] = container.querySelectorAll('iframe');
  const narrowRead = await measureCard(narrow, () => 180);
  const wideRead = await measureCard(wide, () => 120);
  act(() => { fireEvent.load(narrow); fireEvent.load(wide); });
  await act(async () => {});
  expect([narrow.style.height, wide.style.height]).toEqual(['180px', '120px']);
  expect(narrowRead).toHaveBeenCalledTimes(1);
  expect(wideRead).toHaveBeenCalledTimes(1);
  expect(reportCardHeight).toHaveBeenCalledTimes(1);
  const persisted = reportCardHeight.mock.calls[0][1];
  expect([180, 120]).toContain(persisted);
  expect(getGhostCardEntry(callId)).toMatchObject({ height: persisted });
});

it('coalesces busy updates and drops pending writes when a card is replaced or unmounted', async () => {
  const reportCardHeight = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('electronAPI', { ghosts: { reportCardHeight } });
  ingestCardPush(heightCard);
  const { container, unmount } = render(<StoredToolCard />);
  const frame = container.querySelector('iframe')!;
  let height = 125;
  await measureCard(frame, () => height);
  fireEvent.load(frame);
  height = 140;
  fireEvent.load(frame);
  expect(frame.style.height).toBe('140px');
  expect(reportCardHeight).not.toHaveBeenCalled();
  await act(async () => {});
  expect(reportCardHeight).toHaveBeenCalledExactlyOnceWith(heightCard.callId, 140);
  height = 180;
  fireEvent.load(frame);
  height = 130;
  act(() => ingestCardPush({ ...heightCard, html: '<div>Updated</div>', height }));
  await act(async () => {});
  expect(getGhostCardEntry(heightCard.callId)).toMatchObject({ height: 130 });
  height = 150;
  fireEvent.load(frame);
  unmount();
  await act(async () => {});
  expect(reportCardHeight).toHaveBeenCalledTimes(1);
  expect(getGhostCardEntry(heightCard.callId)).toMatchObject({ height: 130 });
});
