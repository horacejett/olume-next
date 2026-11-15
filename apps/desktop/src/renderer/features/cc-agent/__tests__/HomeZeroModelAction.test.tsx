// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const signInMock = vi.fn();

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/hooks/useSignInToCindy', () => ({
  useSignInToCindy: (returnTo?: string) => () => signInMock(returnTo),
}));

import { LegacyOlumeImportSettings } from '@/components/settings/LegacyOlumeImportSettings';
import { HomeZeroModelAction } from '../HomeZeroModelAction';
import type { LegacyImportReply, LegacyImportRequest } from '../../../../shared/legacyOlumeImport';

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="loc">{location.pathname + location.search}</div>;
}

function SettingsProbe() {
  const [params] = useSearchParams();
  return (
    <>
      <LocationProbe />
      {params.get('tab') === 'import' && <LegacyOlumeImportSettings />}
    </>
  );
}

function renderCard(authMode: 'signed-out' | 'local' | 'cloud') {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="/"
          element={
            <>
              <HomeZeroModelAction authMode={authMode} narrow={false} />
              <LocationProbe />
            </>
          }
        />
        <Route path="/settings" element={<SettingsProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  signInMock.mockReset();
  vi.unstubAllGlobals();
});

describe('HomeZeroModelAction', () => {
  it('signed-out: login copy and CTA calls sign-in', () => {
    renderCard('signed-out');
    expect(screen.getByText('onboarding.homeZeroModel.title')).toBeTruthy();
    expect(screen.queryByText('onboarding.connectProvider.title')).toBeNull();
    expect(screen.getByTestId('home-zero-model-cta').className).toContain(
      '[--button-face-bg:var(--accent-cta-bg-pure)]',
    );
    expect(screen.getByTestId('home-zero-model-cta').className).toContain(
      'text-[var(--accent-pure-cta-fg)]',
    );
    expect(screen.getByTestId('home-zero-model-cta').className).not.toContain('send-btn-fg');
    fireEvent.click(screen.getByTestId('home-zero-model-cta'));
    expect(signInMock).toHaveBeenCalledTimes(1);
  });

  it('cloud: opens Cindy AI provider connect, not the provider list', () => {
    renderCard('cloud');
    fireEvent.click(screen.getByTestId('home-zero-model-cta'));
    expect(signInMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('loc').textContent).toBe('/settings?tab=providers&connect=xd');
  });

  it('own API link opens the provider wizard', () => {
    renderCard('signed-out');
    fireEvent.click(screen.getByTestId('home-zero-model-own-api'));
    expect(screen.getByTestId('loc').textContent).toBe('/settings?tab=providers&wizard=1');
  });

  it('未建立目标账号时，登录后回到旧版导入页', () => {
    renderCard('signed-out');
    fireEvent.click(screen.getByRole('button', { name: 'legacyOlumeImport:title' }));
    expect(signInMock).toHaveBeenCalledWith('/settings?tab=import&source=legacy-olume');
  });

  it('从零模型引导直接打开旧版页面，选择副本后才扫描', async () => {
    const request = vi.fn(async (message: LegacyImportRequest): Promise<LegacyImportReply> =>
      message.action === 'choose' ? { ok: true, token: 'fixture-source' } : { ok: true },
    );
    vi.stubGlobal('electronAPI', { legacyOlumeImport: { request } });
    renderCard('local');
    fireEvent.click(screen.getByRole('button', { name: 'legacyOlumeImport:title' }));
    expect(screen.getByRole('button', { name: 'title' }).getAttribute('aria-pressed')).toBe('true');
    expect(request).toHaveBeenCalled();
    expect(
      request.mock.calls.every(
        ([message]) => message.action === 'list' || message.action.startsWith('list-'),
      ),
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'choose' }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({ action: 'scan', token: 'fixture-source' }),
    );
  });
});
