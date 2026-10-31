import { mountPage } from '../../ui-page/harness';
import { AppShellCoverProvider } from '../../../src/renderer/contexts/AppShellCoverContext';
import { LoginHandoffProvider } from '../../../src/renderer/contexts/LoginHandoffContext';
import { LoginBrandStage } from '../../../src/renderer/components/login/LoginBrandStage';
import { LoginPage } from '../../../src/renderer/components/login/LoginPage';
import { SplashScreen } from '../../../src/renderer/components/splash/SplashScreen';

mountPage({
  render: (ctx) => (
    <AppShellCoverProvider>
      {ctx.case === 'splash' ? (
        <LoginHandoffProvider authResolved={false} authenticated={false}>
          <LoginBrandStage />
          <SplashScreen />
        </LoginHandoffProvider>
      ) : (
        <>
          <LoginBrandStage />
          <LoginPage />
        </>
      )}
    </AppShellCoverProvider>
  ),
});
