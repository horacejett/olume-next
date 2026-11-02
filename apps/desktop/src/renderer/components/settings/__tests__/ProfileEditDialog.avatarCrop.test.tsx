// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AvatarCrop } from '../avatarCropGeometry';
import type { AvatarSource } from '../avatarCropImage';

const image = vi.hoisted(() => ({
  loadAvatarSource: vi.fn(),
  exportAvatarCrop: vi.fn(),
}));
const toastError = vi.hoisted(() => vi.fn());

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock('@/lib/toast', () => ({ toast: { error: toastError } }));
vi.mock('../avatarCropImage', () => image);

import { ProfileEditDialog } from '../ProfileEditDialog';

const EXPORTED = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]);

function makeSource(width = 1200, height = 800): AvatarSource {
  return {
    bitmap: { width, height, close: vi.fn() } as unknown as ImageBitmap,
    size: { width, height },
  };
}

const api = {
  profileGetState: vi.fn(),
  profileChooseAvatar: vi.fn(),
  profileUpdate: vi.fn(),
  onAuthStateChange: vi.fn((listener: (state: { ownerBoundaryPending: boolean }) => void) => {
    authListeners.add(listener);
    return () => { authListeners.delete(listener); };
  }),
};
const authListeners = new Set<(state: { ownerBoundaryPending: boolean }) => void>();

function renderDialog() {
  const onOpenChange = vi.fn();
  const view = render(<ProfileEditDialog open onOpenChange={onOpenChange} />);
  return { onOpenChange, ...view };
}

async function chooseImage() {
  fireEvent.click(
    await screen.findByRole('button', { name: 'settings.userProfile.edit.changeAvatar' }),
  );
  return screen.findByRole('group', { name: 'settings.userProfile.edit.crop.stageLabel' });
}

let source: AvatarSource;
let objectUrlCount = 0;

beforeEach(() => {
  source = makeSource();
  objectUrlCount = 0;
  api.profileGetState.mockResolvedValue({ name: 'Dash', avatarUrl: 'https://cdn.example/old.png', canEditDisplayName: true, canEditAvatar: true });
  api.profileChooseAvatar.mockResolvedValue({
    canceled: false,
    previewDataUrl: 'data:image/jpeg;base64,AAAA',
  });
  api.profileUpdate.mockResolvedValue({ ok: true });
  image.loadAvatarSource.mockImplementation(async () => source);
  image.exportAvatarCrop.mockImplementation(async () => ({
    blob: new Blob([EXPORTED], { type: 'image/jpeg' }),
    bytes: EXPORTED,
    mimeType: 'image/jpeg',
  }));
  Object.assign(window, { electronAPI: api });
  URL.createObjectURL = vi.fn(() => `blob:avatar-${++objectUrlCount}`);
  URL.revokeObjectURL = vi.fn();
  // jsdom 不做布局:给编辑台一个真实尺寸,否则取景圆直径为 0,平移 / 缩放全是 no-op。
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 368,
    bottom: 288,
    width: 368,
    height: 288,
    toJSON: () => ({}),
  } as DOMRect);
  // Radix Slider 量尺寸用 ResizeObserver,jsdom 没有。
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ProfileEditDialog 头像调整', () => {
  // 群路径也必须丢弃 owner 切换时迟到的选图或保存回执（真实组件，unit/jsdom）。
  it.each(['picker', 'save'] as const)('群头像 %s 途中切换账号不恢复旧草稿', async stage => {
    const onOpenChange = vi.fn();
    let finishPick!: (value: { canceled: boolean; previewDataUrl: string }) => void;
    let finishSave!: () => void;
    const save = vi.fn(() => new Promise<void>(resolve => { finishSave = resolve; }));
    const avatarEditor = {
      title: 'Group avatar', hint: 'Only this group', save,
      getState: async () => ({ name: 'Group me', avatarUrl: null }),
    };
    if (stage === 'picker') api.profileChooseAvatar.mockReturnValueOnce(new Promise(resolve => { finishPick = resolve; }));
    render(<ProfileEditDialog open onOpenChange={onOpenChange} avatarEditor={avatarEditor} />);
    if (stage === 'picker') {
      fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.edit.changeAvatar' }));
    } else {
      await chooseImage();
      fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
      fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.edit.save' }));
      await waitFor(() => expect(save).toHaveBeenCalledOnce());
    }
    expect(api.profileChooseAvatar).toHaveBeenCalledWith('group');
    act(() => { for (const listener of authListeners) listener({ ownerBoundaryPending: true }); });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await act(async () => {
      if (stage === 'picker') finishPick({ canceled: false, previewDataUrl: 'data:image/png;base64,AAAA' });
      else finishSave();
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    if (stage === 'picker') { expect(image.loadAvatarSource).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled(); }
    expect(api.profileGetState).not.toHaveBeenCalled();
    expect(api.profileUpdate).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('取消群裁剪并关闭表单不保存头像', async () => {
    const save = vi.fn(async () => {});
    const onOpenChange = vi.fn();
    render(<ProfileEditDialog open onOpenChange={onOpenChange} avatarEditor={{
      title: 'Group avatar', hint: 'Only this group', save,
      getState: async () => ({ name: 'Group me', avatarUrl: null }),
    }} />);
    await chooseImage();
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.cancel' }));
    await screen.findByText('Group avatar');
    expect(source.bitmap.close).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(save).not.toHaveBeenCalled();
    expect(api.profileUpdate).not.toHaveBeenCalled();
  });

  // Regression: a group editor must never load or save the global account profile.
  // Existing crop tests cover only account editing; this exercises the same real
  // dialog with a group-scoped destination (unit/jsdom).
  it('saves a cropped group avatar without reading or writing the account profile', async () => {
    const avatarEditor = {
      title: 'Group avatar', hint: 'Only this group',
      getState: vi.fn(async () => ({ name: 'Group me', avatarUrl: 'https://example.com/group.png', defaultAvatarUrl: 'https://example.com/account.png' })),
      save: vi.fn(async () => {}),
    };
    render(<ProfileEditDialog open onOpenChange={vi.fn()} avatarEditor={avatarEditor} />);
    await screen.findByText('Group avatar');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(api.profileGetState).not.toHaveBeenCalled();
    await chooseImage();
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
    fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(avatarEditor.save).toHaveBeenCalledWith({ type: 'set', data: EXPORTED, mimeType: 'image/jpeg' }));
    expect(api.profileUpdate).not.toHaveBeenCalled();
  });

  // Review regression (unit/jsdom): existing group tests never refreshed member
  // metadata mid-edit. A new nickname must not discard the crop or saved draft.
  it.each(['cropping', 'preview'] as const)('preserves the group avatar during %s when member metadata refreshes', async (step) => {
    const onOpenChange = vi.fn();
    const save = vi.fn(async () => {});
    const editor = (name: string) => ({
      title: 'Group avatar', hint: 'Only this group', save,
      getState: async () => ({ name, avatarUrl: 'https://example.com/group.png', defaultAvatarUrl: null }),
    });
    const view = render(<ProfileEditDialog open onOpenChange={onOpenChange} avatarEditor={editor('Before')} />);
    await chooseImage();
    if (step === 'preview') {
      fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
      await screen.findByRole('button', { name: 'settings.userProfile.edit.save' });
    }

    const refreshed = editor('After');
    view.rerender(<ProfileEditDialog open onOpenChange={onOpenChange} avatarEditor={refreshed} />);
    await act(async () => {});
    expect(source.bitmap.close).not.toHaveBeenCalled();
    if (step === 'cropping') {
      expect(screen.getByRole('group', { name: 'settings.userProfile.edit.crop.stageLabel' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
      await screen.findByRole('button', { name: 'settings.userProfile.edit.save' });
    }
    expect((screen.getByRole('img') as HTMLImageElement).src).toBe('blob:avatar-1');
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ type: 'set', data: EXPORTED, mimeType: 'image/jpeg' }));
    expect(api.profileUpdate).not.toHaveBeenCalled();

    // Closing still releases the draft; reopening starts with server data.
    view.rerender(<ProfileEditDialog open={false} onOpenChange={onOpenChange} avatarEditor={refreshed} />);
    expect(source.bitmap.close).toHaveBeenCalledTimes(1);
    view.rerender(<ProfileEditDialog open onOpenChange={onOpenChange} avatarEditor={refreshed} />);
    await act(async () => {});
    expect((screen.getByRole('img') as HTMLImageElement).src).toBe('https://example.com/group.png');
  });

  it('previews the account avatar on group reset and keeps the editor open if saving fails', async () => {
    const onOpenChange = vi.fn();
    const avatarEditor = {
      title: 'Group avatar', hint: 'Only this group',
      getState: async () => ({ name: 'Group me', avatarUrl: 'https://example.com/group.png', defaultAvatarUrl: 'https://example.com/account.png' }),
      save: vi.fn(async () => { throw new Error('REQUEST_FAILED'); }),
    };
    render(<ProfileEditDialog open onOpenChange={onOpenChange} avatarEditor={avatarEditor} />);
    fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.edit.resetAvatar' }));
    expect((screen.getByRole('img') as HTMLImageElement).src).toBe('https://example.com/account.png');
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('settings.userProfile.edit.saveFailed'));
    expect(avatarEditor.save).toHaveBeenCalledWith({ type: 'reset' });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(api.profileUpdate).not.toHaveBeenCalled();
  });

  it('选择个人预设只提交 ID，保留未知原头像且不调用裁剪或上传入口', async () => {
    api.profileGetState.mockResolvedValue({ name: 'Dash', avatarUrl: 'https://custom.invalid/kept.png', accountScopeKey: 'owner-a', canEditDisplayName: true, canEditAvatar: false, canEditAvatarPreset: true });
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.edit.choosePreset' }));
    const presets = screen.getAllByRole('button', { name: 'bots.guided.portrait' });
    expect(presets).toHaveLength(30);
    fireEvent.click(presets[0]);
    expect(image.loadAvatarSource).not.toHaveBeenCalled();
    expect(api.profileChooseAvatar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(api.profileUpdate).toHaveBeenCalledWith({ name: 'Dash', accountScopeKey: 'owner-a', avatar: { type: 'preset', id: 'notionists-aria' } }));
  });

  it('未换头像只改名时保留旧自定义值，不隐式选预设或清除', async () => {
    api.profileGetState.mockResolvedValue({ name: 'Dash', avatarUrl: 'https://custom.invalid/unknown.png', accountScopeKey: 'owner-a', canEditDisplayName: true, canEditAvatar: false, canEditAvatarPreset: true });
    renderDialog();
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'New name' } });
    expect(screen.getByRole('img').getAttribute('src')).toBe('https://custom.invalid/unknown.png');
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(api.profileUpdate).toHaveBeenCalledWith({ name: 'New name', accountScopeKey: 'owner-a', avatar: { type: 'keep' } }));
  });

  it('预设保存失败保留选择，重试仍只提交同一 ID', async () => {
    api.profileGetState.mockResolvedValue({ name: 'Dash', avatarUrl: null, canEditDisplayName: true, canEditAvatar: false, canEditAvatarPreset: true });
    api.profileUpdate.mockRejectedValueOnce(new Error('[PROFILE_UPDATE_FAILED] offline'));
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.edit.choosePreset' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'bots.guided.portrait' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(api.profileUpdate).toHaveBeenCalledTimes(2));
    expect(api.profileUpdate.mock.calls.map(([input]) => input)).toEqual([
      { name: 'Dash', avatar: { type: 'preset', id: 'notionists-aria' } },
      { name: 'Dash', avatar: { type: 'preset', id: 'notionists-aria' } },
    ]);
    expect(api.profileChooseAvatar).not.toHaveBeenCalled();
    expect(image.loadAvatarSource).not.toHaveBeenCalled();
  });

  it('换号立即清理草稿，旧保存结果不关闭新账号的编辑', async () => {
    api.profileGetState.mockResolvedValue({ name: 'A', avatarUrl: null, accountScopeKey: 'owner-a', canEditDisplayName: true, canEditAvatar: false, canEditAvatarPreset: true });
    let resolve!: (value: { ok: true }) => void;
    api.profileUpdate.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const { rerender, onOpenChange } = renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.edit.choosePreset' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'bots.guided.portrait' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    act(() => authListeners.forEach(listener => listener({ ownerBoundaryPending: true })));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    rerender(<ProfileEditDialog open={false} onOpenChange={onOpenChange} />);
    api.profileGetState.mockResolvedValue({ name: 'B', avatarUrl: 'https://custom.invalid/b.png', accountScopeKey: 'owner-b', canEditDisplayName: true, canEditAvatar: false, canEditAvatarPreset: true });
    rerender(<ProfileEditDialog open onOpenChange={onOpenChange} />);
    await screen.findByDisplayValue('B');
    await act(async () => resolve({ ok: true }));
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('img').getAttribute('src')).toBe('https://custom.invalid/b.png');
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(api.profileUpdate).toHaveBeenLastCalledWith({ name: 'B', accountScopeKey: 'owner-b', avatar: { type: 'keep' } }));
  });

  it('仅显示名可用时禁用头像选择与清除，仍可保存改名', async () => {
    api.profileGetState.mockResolvedValue({ name: 'Dash', avatarUrl: 'https://cdn.example/old.png', canEditDisplayName: true, canEditAvatar: false });
    const { onOpenChange } = renderDialog();
    const name = await screen.findByRole('textbox');
    expect(screen.getByText('cloudServiceAvailability.avatarUnavailable')).toBeTruthy();
    for (const action of ['changeAvatar', 'choosePreset', 'resetAvatar']) {
      const button = screen.getByRole('button', { name: `settings.userProfile.edit.${action}` }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(api.profileChooseAvatar).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: 'Changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(api.profileUpdate).toHaveBeenCalledWith({ name: 'Changed', avatar: { type: 'keep' } });
  });

  it('服务未配置时说明原因且禁止编辑/保存', async () => {
    api.profileGetState.mockResolvedValue({ name: 'Dash', avatarUrl: null, canEditDisplayName: false, canEditAvatar: false });
    renderDialog();
    expect((await screen.findByRole('textbox') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('cloudServiceAvailability.profileNotConfigured')).toBeTruthy();
    const save = screen.getByRole('button', { name: 'settings.userProfile.edit.save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); fireEvent.click(save);
    expect(api.profileUpdate).not.toHaveBeenCalled();
  });

  it('显示名保存失败时保留草稿并允许重试', async () => {
    api.profileGetState.mockResolvedValue({ name: 'Dash', avatarUrl: null, canEditDisplayName: true, canEditAvatar: false });
    api.profileUpdate.mockRejectedValueOnce(new Error('[PROFILE_UPDATE_FAILED] offline'));
    const { onOpenChange } = renderDialog();
    const name = await screen.findByRole('textbox');
    fireEvent.change(name, { target: { value: 'Retained draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('settings.userProfile.edit.saveFailed'));
    expect((name as HTMLInputElement).value).toBe('Retained draft');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('从头像库选择后进入既有裁剪，取消不上传也不打开系统选图', async () => {
    vi.stubGlobal('Image', class {
      src = '';
      width = 256;
      height = 256;
      decode = async () => {};
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,cHJlc2V0');
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.edit.choosePreset' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'bots.guided.portrait' })[0]);
    await screen.findByRole('group', { name: 'settings.userProfile.edit.crop.stageLabel' });
    expect(image.loadAvatarSource).toHaveBeenCalledWith('data:image/png;base64,cHJlc2V0');
    expect(api.profileChooseAvatar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.cancel' }));
    expect(api.profileUpdate).not.toHaveBeenCalled();
    expect(source.bitmap.close).toHaveBeenCalled();
  });

  it('选图后进入调整步骤;取消回到表单且不改旧头像,保存不上传', async () => {
    const { onOpenChange } = renderDialog();
    await chooseImage();
    expect(screen.getByText('settings.userProfile.edit.crop.title')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.cancel' }));

    await screen.findByRole('button', { name: 'settings.userProfile.edit.changeAvatar' });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(image.exportAvatarCrop).not.toHaveBeenCalled();
    expect((screen.getByRole('img') as HTMLImageElement).src).toBe('https://cdn.example/old.png');
    // 新选的源没有被草稿接管,取消时立即释放。
    expect(source.bitmap.close).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(api.profileUpdate).toHaveBeenCalledTimes(1));
    expect(api.profileUpdate).toHaveBeenCalledWith({ name: 'Dash', avatar: { type: 'keep' } });
  });

  it('调整步骤里 Esc 只回到表单,不关闭弹窗', async () => {
    const { onOpenChange } = renderDialog();
    const stage = await chooseImage();
    fireEvent.keyDown(stage, { key: 'Escape' });
    await screen.findByRole('button', { name: 'settings.userProfile.edit.changeAvatar' });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('键盘平移 / 缩放后「完成」:导出当时的取景,预览即导出字节,保存上传同一份字节', async () => {
    const { onOpenChange } = renderDialog();
    const stage = await chooseImage();
    // 横图铺满时可左右移动;放大后上下也能移动。
    fireEvent.keyDown(stage, { key: 'ArrowRight', shiftKey: true });
    fireEvent.keyDown(stage, { key: '+' });

    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));

    await screen.findByRole('button', { name: 'settings.userProfile.edit.adjustAvatar' });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(image.exportAvatarCrop).toHaveBeenCalledTimes(1);
    const [exportedFrom, crop] = image.exportAvatarCrop.mock.calls[0] as [AvatarSource, AvatarCrop];
    expect(exportedFrom).toBe(source);
    expect(crop.side).toBeCloseTo(800 / 1.2, 9);
    expect(crop.cx).toBeLessThan(600);
    expect((screen.getByRole('img') as HTMLImageElement).src).toBe('blob:avatar-1');

    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(api.profileUpdate).toHaveBeenCalledWith({
      name: 'Dash',
      avatar: { type: 'set', data: EXPORTED, mimeType: 'image/jpeg' },
    });
  });

  it('保存失败保留调整结果,可继续调整(沿用上次构图)或直接重试', async () => {
    const { onOpenChange } = renderDialog();
    const stage = await chooseImage();
    fireEvent.keyDown(stage, { key: '+' });
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
    await screen.findByRole('button', { name: 'settings.userProfile.edit.adjustAvatar' });
    const firstCrop = image.exportAvatarCrop.mock.calls[0]?.[1] as AvatarCrop;

    api.profileUpdate.mockRejectedValueOnce(new Error('network'));
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('settings.userProfile.edit.saveFailed'),
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect((screen.getByRole('img') as HTMLImageElement).src).toBe('blob:avatar-1');
    expect(source.bitmap.close).not.toHaveBeenCalled();

    // 再次调整:回到上次的取景,而不是重新居中。
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.adjustAvatar' }));
    await screen.findByRole('group', { name: 'settings.userProfile.edit.crop.stageLabel' });
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
    await screen.findByRole('button', { name: 'settings.userProfile.edit.adjustAvatar' });
    expect(image.exportAvatarCrop.mock.calls[1]?.[1]).toEqual(firstCrop);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:avatar-1');

    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(api.profileUpdate).toHaveBeenCalledTimes(2);
  });

  it('解码失败留在表单并提示;导出失败留在调整步骤并提示', async () => {
    renderDialog();
    image.loadAvatarSource.mockRejectedValueOnce(new Error('corrupt'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'settings.userProfile.edit.changeAvatar' }),
    );
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('settings.userProfile.edit.avatarInvalid'),
    );
    expect(screen.queryByRole('group')).toBeNull();

    await chooseImage();
    image.exportAvatarCrop.mockRejectedValueOnce(new Error('encode'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
    });
    expect(toastError).toHaveBeenCalledWith('settings.userProfile.edit.crop.exportFailed');
    expect(
      screen.getByRole('group', { name: 'settings.userProfile.edit.crop.stageLabel' }),
    ).toBeTruthy();
  });

  it('重新选图从新图的居中铺满开始,替换旧草稿并释放旧位图', async () => {
    renderDialog();
    const stage = await chooseImage();
    fireEvent.keyDown(stage, { key: '+' });
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
    await screen.findByRole('button', { name: 'settings.userProfile.edit.adjustAvatar' });
    const first = source;

    source = makeSource(600, 900);
    await chooseImage();
    fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.crop.done' }));
    await screen.findByRole('button', { name: 'settings.userProfile.edit.adjustAvatar' });

    expect(image.exportAvatarCrop.mock.calls[1]).toEqual([source, { cx: 300, cy: 450, side: 600 }]);
    expect(first.bitmap.close).toHaveBeenCalled();
    expect(source.bitmap.close).not.toHaveBeenCalled();
  });

  it('选图解码期间关闭再重开:旧请求作废,不把已放弃的图片带回调整步骤并释放其位图', async () => {
    let resolveDecode: (value: AvatarSource) => void = () => {};
    image.loadAvatarSource.mockImplementationOnce(
      () => new Promise<AvatarSource>((resolve) => (resolveDecode = resolve)),
    );
    const { rerender } = renderDialog();
    fireEvent.click(
      await screen.findByRole('button', { name: 'settings.userProfile.edit.changeAvatar' }),
    );
    await waitFor(() => expect(image.loadAvatarSource).toHaveBeenCalledTimes(1));

    rerender(<ProfileEditDialog open={false} onOpenChange={vi.fn()} />);
    rerender(<ProfileEditDialog open onOpenChange={vi.fn()} />);
    await screen.findByRole('button', { name: 'settings.userProfile.edit.changeAvatar' });

    const stale = makeSource();
    await act(async () => resolveDecode(stale));

    expect(screen.queryByRole('group')).toBeNull();
    expect(stale.bitmap.close).toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    // 新一轮打开可以正常选图,不被旧请求的守卫挡住。
    await chooseImage();
  });

  it('选图解码期间卸载:返回的位图被释放,不进入调整步骤', async () => {
    let resolveDecode: (value: AvatarSource) => void = () => {};
    image.loadAvatarSource.mockImplementationOnce(
      () => new Promise<AvatarSource>((resolve) => (resolveDecode = resolve)),
    );
    const { unmount } = renderDialog();
    fireEvent.click(
      await screen.findByRole('button', { name: 'settings.userProfile.edit.changeAvatar' }),
    );
    await waitFor(() => expect(image.loadAvatarSource).toHaveBeenCalledTimes(1));
    unmount();
    const stale = makeSource();
    await act(async () => resolveDecode(stale));
    expect(stale.bitmap.close).toHaveBeenCalled();
  });
});

it('云端资料未开通时保留草稿并显示明确原因', async () => {
  api.profileUpdate.mockRejectedValueOnce(new Error('[UNSUPPORTED_CAPABILITY] Service unavailable'));
  const { onOpenChange } = renderDialog();
  await screen.findByRole('button', { name: 'settings.userProfile.edit.save' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New name' } });
  fireEvent.click(screen.getByRole('button', { name: 'settings.userProfile.edit.save' }));
  await screen.findByText('cloudServiceAvailability.profileUnavailable');
  expect(toastError).toHaveBeenCalledWith('cloudServiceAvailability.profileUnavailable');
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('New name');
  expect(onOpenChange).not.toHaveBeenCalled();
});
