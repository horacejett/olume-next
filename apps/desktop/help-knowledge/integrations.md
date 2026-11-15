---
id: integrations
title: What OLUME integrates with
summary: Supported external services — FeiShu, Slack, Telegram, Discord, Google, Jira / Confluence, GitHub, GitLab — and what's not supported.
---

At a glance, OLUME integrates with:

- **FeiShu (Lark)** — Connect your bot under Settings > IM bots for direct messages and notifications.
- **Slack** — Settings > IM bots (the "OLUME" tab) manages workspace connections. With a compatible server, **Slack Communications on This Device** enables agent tools (search / read history / post as the authorized user) independently on multiple devices; Bot chats and tasks still go to a single receiving device. Enabling communications does not change that receiver.
- **Telegram** — When the official Telegram connection appears under Settings > IM bots, link your Telegram account there. Manage its project and model preferences in that connection.
- **Discord** — a Discord bot you bring yourself (your own Discord App + bot token) under Settings > IM bots.
- **Google** — Gmail / Calendar / Drive / Sheets, via the Filo Google plugin (Plugins > Filo Google).
- **GitHub / GitLab** — via the OLUME GitHub and OLUME GitLab plugins (Plugins).
- **The coding agents** — Claude Code and Codex can reach pay-per-token models through **OLUME AI** in Settings > Model Providers.

**Not supported:**

- There is no built-in Microsoft Teams integration. For chat notifications, use the FeiShu, Slack, Telegram, or Discord bot.
- There's no native Linear integration as a first-party feature — those would have to come via an MCP a user installs themselves.

**Notes:**

- Most of these connections are accessed by the agents through their tools (plugins / MCPs), not directly by the desktop app. Connecting on the plugin detail page is what gives its tools access to your account.
