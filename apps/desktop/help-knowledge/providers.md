---
id: providers
title: Model providers and OLUME AI
summary: Set up OLUME AI and custom providers in Settings > Model Providers.
tab: providers
---

Use **OLUME AI** or a custom provider to run supported models from your workspace.

**OLUME AI:**

- Open **Settings > Model Providers** (the tab is labeled "Providers"). OLUME AI is pinned at the top.
- Sign in and connect your official OLUME model account. The provider displays the models available to that account.
- Controls: **Refresh credentials**, **Rotate key**, and **Disconnect** (which clears the OLUME AI key saved locally). Because it's tied to your account, it's available on each device you sign into.

**Status badges:**

- **Connected** — this device has usable OLUME AI credentials.
- If it's still fetching or disconnected, use Refresh credentials / sign in.

**Custom providers:**

- You can also add your own provider (a base URL + key) — that's the flow with a paste-a-key dialog. OLUME AI itself never uses that dialog.

**Notes:**

- Direct service keys such as Brave Search, Tavily, and DeepSeek search are **not** managed here — they live on the matching plugin detail pages under Plugins (OLUME Web Search). They are optional; web search works through OLUME AI without them.
- Rotating or replacing credentials takes effect for new turns; in-flight requests finish on the previous key.
