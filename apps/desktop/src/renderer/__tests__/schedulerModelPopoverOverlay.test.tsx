// @vitest-environment jsdom

import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { device?: string }) => args?.device ? `${key} ${args.device}` : key,
  }),
}));

vi.mock('@/components/ui/popover', () => {
  const PopoverState = React.createContext<{
    open: boolean;
    onOpenChange?: (open: boolean) => void;
  }>({ open: false });
  return {
    Popover: ({
      children,
      open = false,
      onOpenChange,
    }: {
      children: React.ReactNode;
      open?: boolean;
      onOpenChange?: (open: boolean) => void;
    }) => (
      <PopoverState.Provider value={{ open, onOpenChange }}>
        {children}
      </PopoverState.Provider>
    ),
    PopoverTrigger: ({ children }: { children: React.ReactNode }) => {
      const state = React.useContext(PopoverState);
      const child = children as React.ReactElement<{ onClick?: React.MouseEventHandler }>;
      return React.cloneElement(child, {
        onClick: (event) => {
          child.props.onClick?.(event);
          state.onOpenChange?.(!state.open);
        },
      });
    },
    PopoverContent: ({
      children,
      className,
      onWheel,
    }: {
      children: React.ReactNode;
      className?: string;
      onWheel?: React.WheelEventHandler<HTMLDivElement>;
    }) => (
      <div data-testid="model-popover" className={className} onWheel={onWheel}>
        {children}
      </div>
    ),
  };
});

vi.mock('@/components/new-chat/ModelSelector', () => ({
  ModelSelectorContent: ({
    overlayContentClassName,
    selectedRowClickOpensConfiguration,
    reselectEmitsChange,
    onProviderChange,
    remoteAgent,
  }: {
    remoteAgent?: { devices: readonly { deviceId: string; name: string }[] };
    overlayContentClassName?: string;
    selectedRowClickOpensConfiguration?: boolean;
    reselectEmitsChange?: boolean;
    onProviderChange?: (providerId: string | null) => void;
  }) => (
    <div
      data-testid="model-selector-content"
      data-overlay-class={overlayContentClassName}
      data-selected-row-click-opens-configuration={String(
        selectedRowClickOpensConfiguration === true,
      )}
      data-reselect-emits-change={String(reselectEmitsChange === true)}
      data-provider-change={String(onProviderChange !== undefined)}
      onClick={() => onProviderChange?.('openai')}
    >
      {remoteAgent?.devices.map((device) => <span key={device.deviceId}>{device.name}</span>)}
    </div>
  ),
  ModelIconMark: () => null,
}));

vi.mock('@/hooks/useAvailableAgents', () => ({ useModelPickerAgents: () => ['claude-code', 'codex', 'pi'] }));

// #6832 · unit/jsdom。保持原有选择和刷新用例与真实账号隔离，远端同名模型靠设备名区分。
vi.mock('@/hooks/useModelRouteDevices', () => ({
  useModelRouteDevices: vi.fn(({ leadAgentDeviceId }: { leadAgentDeviceId: string | null }) => ({
    leadAgentDeviceId,
    devices: [{ deviceId: 'desktop-2', name: 'Studio' }, { deviceId: 'desktop-3', name: 'Office' }],
  })),
}));
vi.mock('@/hooks/useDeviceProviders', () => ({
  useDeviceProviders: () => ({ providers: [], loading: false }),
}));

vi.mock('@/hooks/useAgentCapabilities', () => ({
  getCachedCapabilities: () => null,
  useAgentCapabilities: () => ({
    capabilities: {
      availableModels: [
        {
          id: 'claude-opus-4-8',
          displayName: 'Opus 4.8',
          efforts: ['high'],
          defaultEffort: 'high',
        },
      ],
    },
  }),
}));

vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: [{
    id: 'openai', name: 'OpenAI', connected: true, agents: ['codex'],
    auth: { method: 'oauth' }, source: 'builtin', routing: { codex: {} },
    models: { codex: [{ id: 'gpt-5.5', name: 'GPT', contextWindow: 272000, efforts: [] }] },
  }] }),
}));

import { useModelRouteDevices } from '@/hooks/useModelRouteDevices';
import { ModelEffortChip } from '@/features/scheduler/components/ScheduleChips';

const requestProviderModelsAutoRefresh = vi.fn(async () => ({ ok: true as const }));

beforeEach(() => {
  requestProviderModelsAutoRefresh.mockClear();
  vi.mocked(useModelRouteDevices).mockClear();
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    maker: { requestProviderModelsAutoRefresh },
  };
});

describe('scheduler model popover overlay behavior', () => {
  // OLUME 旧任务重建不提供 AuthProvider，调用设备发现就会崩溃。既有本机模型用例
  // 只覆盖了选择与刷新，未区分禁用发现、列出全部设备和锁定绑定位置。
  it('本机重建不订阅设备，切换到可选或绑定任务时展示相应设备', () => {
    const props = {
      onSelect: vi.fn(), onFollowSession: vi.fn(), agentKind: 'codex' as const,
      modelValue: '', onChangeModel: vi.fn(), effortValue: '' as const, onChangeEffort: vi.fn(),
      providerId: '', onChangeProviderId: vi.fn(),
    };
    const view = render(<ModelEffortChip {...props} remoteLocation="none" emptySelectionLabel="选择本机模型" />);
    expect(screen.getByRole('button', { name: '选择本机模型' })).toBeTruthy();
    expect(useModelRouteDevices).not.toHaveBeenCalled();
    expect(screen.queryByText('Studio')).toBeNull();

    view.rerender(<ModelEffortChip {...props} remoteLocation="any" />);
    expect(screen.getByText('Studio')).toBeTruthy();
    expect(screen.getByText('Office')).toBeTruthy();

    view.rerender(<ModelEffortChip {...props} remoteLocation="locked" agentDeviceId="desktop-2" />);
    expect(screen.getByText('Studio')).toBeTruthy();
    expect(screen.queryByText('Office')).toBeNull();
  });

  it('pins an explicitly selected native default instead of storing automatic selection', () => {
    const onChangeProviderId = vi.fn();
    render(<ModelEffortChip onSelect={vi.fn()} onFollowSession={vi.fn()}
      agentKind="codex" modelValue="gpt-5.5"
      onChangeModel={vi.fn()} effortValue="" onChangeEffort={vi.fn()}
      providerId="" onChangeProviderId={onChangeProviderId} />);
    fireEvent.click(screen.getByTestId('model-selector-content'));
    expect(onChangeProviderId).toHaveBeenCalledWith('openai');
  });
  it('keeps wheel events inside the model popover and raises nested model options above it', () => {
    const onOuterWheel = vi.fn();

    render(
      <div onWheel={onOuterWheel}>
        <ModelEffortChip
          onSelect={vi.fn()}
          onFollowSession={vi.fn()}
          agentKind="claude-code"
          modelValue="claude-opus-4-8"
          onChangeModel={vi.fn()}
          effortValue="high"
          onChangeEffort={vi.fn()}
          providerId=""
          onChangeProviderId={vi.fn()}
        />
      </div>,
    );

    fireEvent.wheel(screen.getByTestId('model-selector-content'), { deltaY: 120 });

    expect(onOuterWheel).not.toHaveBeenCalled();
    expect(screen.getByTestId('model-selector-content').getAttribute('data-overlay-class')).toBe(
      'z-[10020]',
    );
    expect(
      screen
        .getByTestId('model-selector-content')
        .getAttribute('data-selected-row-click-opens-configuration'),
    ).toBe('true');
    expect(screen.getByTestId('model-selector-content').getAttribute('data-reselect-emits-change')).toBe(
      'true',
    );
    expect(screen.getByTestId('model-selector-content').getAttribute('data-provider-change')).toBe(
      'true',
    );
  });

  it('远程任务的模型按钮与截断文案向读屏和悬停用户说明运行电脑', () => {
    render(<ModelEffortChip
      onSelect={vi.fn()} onFollowSession={vi.fn()} agentKind="claude-code"
      modelValue="claude-opus-4-8" onChangeModel={vi.fn()} effortValue="" onChangeEffort={vi.fn()}
      providerId="" onChangeProviderId={vi.fn()} agentDeviceId="desktop-2" remoteLocation="locked"
    />);
    const button = screen.getByRole('button', { name: /Opus 4.8.*Studio/ });
    expect(button.title).toContain('Studio');
    expect(screen.getByText(/Opus 4.8/).title).toBe(button.title);
  });

  it('requests a silent refresh when the scheduler model selector opens', async () => {
    render(
      <ModelEffortChip
          onSelect={vi.fn()}
          onFollowSession={vi.fn()}
        agentKind="claude-code"
        modelValue="claude-opus-4-8"
        onChangeModel={vi.fn()}
        effortValue="high"
        onChangeEffort={vi.fn()}
        providerId=""
        onChangeProviderId={vi.fn()}
      />,
    );

    // 打开既发起刷新、又把「发现在途」状态推给下拉内容(见 useModelDiscoveryPending):
    // 那次刷新 resolve 后还有一次 setPending(false) 落在微任务里,所以要走 act。
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Opus 4\.8/ }));
    });
    expect(requestProviderModelsAutoRefresh).toHaveBeenCalledWith('model-selector-open');
  });

  it('keeps an effort-only bound override labeled as following the session model', () => {
    render(
      <ModelEffortChip
          onSelect={vi.fn()}
          onFollowSession={vi.fn()}
        agentKind="claude-code"
        modelValue=""
        onChangeModel={vi.fn()}
        effortValue="high"
        onChangeEffort={vi.fn()}
        followSession
        providerId=""
        onChangeProviderId={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', {
        name: 'scheduler.chips.model.followSession · effortLevels.high',
      }),
    ).toBeTruthy();
  });
});
