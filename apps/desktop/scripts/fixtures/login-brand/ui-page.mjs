export default {
  name: 'login-brand',
  entry: './login-brand-fixture.tsx',
  viewport: { width: 1280, height: 800 },
  define: { 'import.meta.env.VITE_CINDY_AUTH_REGION': '"cn"' },
  real: 'LoginBrandStage、LoginPage、SplashScreen 与登录控件、品牌素材、主题和缩放布局',
  notCovered: '云端登录、环境初始化、数据库和完整启动转场；场景只验证显示',
  stubs: {
    'src/renderer/contexts/AuthContext': { partial: 'export const useAuth = () => ({ isInitializing: false, isAuthenticated: false });' },
    'src/renderer/hooks/useLogin': `
      const forbidden = () => { throw new Error('视觉场景禁止发起登录或修改账号'); };
      const loginState = { step: 'identifier', providers: {
        region: 'cn', attribution: 'phone', email: false, phone: true, social: ['wechat']
      }};
      export const useLogin = () => ({
        isLoading: false, errorCode: null, loginState,
        dispatch: forbidden, dispatchWithResult: forbidden, enterLocalMode: forbidden,
        clearError: () => {},
      });`,
    'src/renderer/hooks/useSplash': `
      export const readSplashPhaseFixture = () => null;
      export const splashPhaseForFixture = () => 'splash_checking';
      export const useSplash = () => ({
        phase: 'splash_checking', isDownloading: false,
        downloadProgress: 0, downloadInfo: {}, resetSignal: 0,
      });`,
    'src/renderer/contexts/EnvCheckContext': 'export const useEnvCheck = () => ({});',
  },
  cases: {
    default: { about: '中国大陆版手机号登录页' },
    splash: { about: '启动环境检查加载页' },
  },
  async ready(page) {
    await page.getByTestId('login-brand-hero').evaluate((image) => image.decode());
  },
};
