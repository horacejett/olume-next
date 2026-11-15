// @vitest-environment jsdom
/**
 * 测试价值：真实导入组件打开真实 ProviderConnectionDialog，新建预填不读密钥、不更新旧连接。
 * 缺口：Main BDD 无法证明用户可达性和迟到的 Renderer 响应隔离。
 * 最小输入：一个安全草稿；点击核对/保存，或等待时切换 owner。tier：unit，无真实 IPC/网络。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LegacyOlumeProviderDrafts } from '../LegacyOlumeProviderDrafts';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type {
  LegacyImportReply,
  LegacyProviderDraft,
  LegacyOlumeImportApi,
} from '../../../../shared/legacyOlumeImport';
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  probe: vi.fn(),
}));
vi.mock('@/lib/customProviders', async (original) => ({
  ...(await original<typeof import('@/lib/customProviders')>()),
  readCustomProviderKey: mocks.read,
  createCustomProvider: mocks.create,
  updateCustomProvider: mocks.update,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
const draft: LegacyProviderDraft = {
  id: 'legacy-provider-' + 'a'.repeat(32),
  revision: 'fixture',
  state: 'draft',
  candidate: {
    key: 'provider:1',
    name: 'Synthetic connection',
    baseUrl: 'http://127.0.0.1:8910/v1',
    protocol: 'openai-chat',
    models: [{ id: 'fixture', name: 'Fixture', wasEnabled: true }],
    eligible: true,
    reasons: [],
    omitted: ['credentials', 'activation'],
    config: {
      id: 'legacy-fixture',
      name: 'Synthetic connection',
      runtimes: {
        pi: {
          baseUrl: 'http://127.0.0.1:8910/v1',
          wireProtocol: 'openai-chat',
          models: [{ id: 'fixture', name: 'Fixture', defaultEnabled: false }],
        },
      },
    },
  },
};
beforeEach(() => {
  setDataOwnerGeneration('fixture-a');
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ ok: true });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      maker: {
        listProviderPresets: async () => ({ presets: [] }),
        testProviderConnection: mocks.probe,
      },
    },
  });
});
afterEach(cleanup);
function api(open?: () => Promise<LegacyImportReply>): LegacyOlumeImportApi {
  return {
    request: async (request) =>
      request.action === 'open-provider'
        ? open
          ? open()
          : { ok: true, providerConfig: draft.candidate.config }
        : { ok: true, providerDrafts: [draft] },
  };
}
it('由导入页进入已有编辑器，不自动探测或读密钥；手动保存走 create 且模型仍关闭', async () => {
  render(<LegacyOlumeProviderDrafts api={api()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'providers.configure' }));
  await screen.findByDisplayValue('Synthetic connection');
  expect(screen.getByDisplayValue('http://127.0.0.1:8910/v1')).toBeTruthy();
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.probe).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'settings.providers.custom.save' }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
  expect(mocks.update).not.toHaveBeenCalled();
  const [config, keys] = mocks.create.mock.calls[0];
  expect(config.id).not.toBe('legacy-fixture');
  expect(config.runtimes.pi.models[0].defaultEnabled).toBe(false);
  expect(keys).toEqual({});
});
it('账号变化丢弃迟到的草稿，不打开编辑器', async () => {
  let finish: (reply: LegacyImportReply) => void = () => {};
  render(
    <LegacyOlumeProviderDrafts
      api={api(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'providers.configure' }));
  setDataOwnerGeneration('fixture-b');
  await act(async () => finish({ ok: true, providerConfig: draft.candidate.config }));
  expect(screen.queryByDisplayValue('Synthetic connection')).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});
it('已打开编辑器在 A→B→A 后不能把旧表单写入当前账号', async () => {
  render(<LegacyOlumeProviderDrafts api={api()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'providers.configure' }));
  await screen.findByDisplayValue('Synthetic connection');
  const owner = getDataOwnerGeneration();
  setDataOwnerGeneration('fixture-b');
  setDataOwnerGeneration(owner.dataOwnerId);
  fireEvent.click(screen.getByRole('button', { name: 'settings.providers.custom.save' }));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});

it('提供独立 Images 草稿时，现有连接编辑器保存 Images 协议，且不会读取旧密钥', async () => {
  render(
    <LegacyOlumeProviderDrafts
      api={api(async () => ({
        ok: true,
        providerConfig: {
          id: 'legacy-images',
          name: 'Migrated Images',
          runtimes: {
            pi: {
              baseUrl: 'https://example.invalid/v1',
              wireProtocol: 'openai-chat',
              imageApi: 'openai-images',
              models: [
                {
                  id: 'gpt-image-fixture',
                  name: 'Image Fixture',
                  mode: 'image_generation',
                  defaultEnabled: false,
                },
              ],
            },
          },
        },
      }))}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'providers.configure' }));
  await screen.findByDisplayValue('Migrated Images');
  fireEvent.click(screen.getByRole('button', { name: 'settings.providers.custom.save' }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
  expect(mocks.create.mock.calls[0][0].runtimes.pi).toMatchObject({
    imageApi: 'openai-images',
    models: [{ id: 'gpt-image-fixture', mode: 'image_generation', defaultEnabled: false }],
  });
  expect(mocks.create.mock.calls[0][1]).toEqual({});
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.probe).not.toHaveBeenCalled();
});
