# 测试来源

Copyright 2026 XD Inc.；Apache-2.0，沿用仓库根 LICENSE/NOTICE。

来源：makecindy/cindy v0.1.121，commit 727afb1ad6902176e2ec55254154b900c489a998。

- oauthCallback.ts：原 apps/mobile/src/auth/oauthCallback.ts，字节不变。
- pkce.ts.fixture：原 apps/mobile/src/auth/pkce.ts，字节不变；测试编译时仅将 expo-crypto 边界接到 Node crypto，不安装或启动 Expo。
- oauthCallback.test.ts：原 apps/mobile/src/__tests__/oauthCallback.test.ts，仅将 @/auth/oauthCallback 改为 ./oauthCallback.ts。

原测试中的 Cindy scheme 是上游测试输入，不是 OLUME 服务白名单。
