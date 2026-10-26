---
id: providers
title: Model providers and OLUME AI
summary: OLUME AI is available after the independent account/model service is deployed and configured; manage it (and custom providers) in Settings > Model Providers.
tab: providers
---

> OLUME development status: hosted services are not deployed in this version. Cloud model access, device relay, official bot assignment, voice recognition, marketplace and update downloads require separately configured OLUME services. The behavior below describes the supported client flow once its service is available; do not claim it is currently online.

Claude Code, Codex, and lightweight utility models can use **OLUME AI** for pay-per-token model access. Voice input requires a separately deployed voice service; an account-service login alone does not enable it.

**OLUME AI:**

- Open **Settings > Model Providers** (the tab is labeled "Providers"). OLUME AI is pinned at the top.
- You don't paste a key — it's **provisioned automatically after you sign in**. The page fetches its credentials for you ("Fetching credentials…" while it does).
- Controls: **Refresh credentials**, **Rotate key**, and **Disconnect** (which clears the OLUME AI key saved locally). Because it's tied to your account, it's available on each device you sign into.

**Status badges:**

- **Connected** — this device has usable OLUME AI credentials.
- If it's still fetching or disconnected, use Refresh credentials / sign in.

**Custom providers:**

- You can also add your own provider (a base URL + key) — that's the flow with a paste-a-key dialog. OLUME AI itself never uses that dialog.

**Notes:**

- Direct service keys such as Brave Search, Tavily, and DeepSeek search are **not** managed here — they live on the matching plugin detail pages under Plugins (OLUME Web Search). They are optional; web search works through OLUME AI without them.
- Rotating or replacing credentials takes effect for new turns; in-flight requests finish on the previous key.
