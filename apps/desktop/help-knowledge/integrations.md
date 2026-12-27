---
id: integrations
title: What OLUME integrates with
summary: Supported external services and group member questions — Feishu / Lark, WeCom, Slack, Telegram, Discord, Google, Jira / Confluence, GitHub, GitLab — and what's not supported.
---

At a glance, OLUME integrates with:

- **FeiShu (Lark)** — Connect your bot under Settings > IM bots for direct messages and notifications.
- **Slack** — Settings > IM bots (the "OLUME" tab) manages workspace connections. With a compatible server, **Slack Communications on This Device** enables agent tools (search / read history / post as the authorized user) independently on multiple devices; Bot chats and tasks still go to a single receiving device. Enabling communications does not change that receiver.
- **Telegram** — When the official Telegram connection appears under Settings > IM bots, link your Telegram account there. Manage its project and model preferences in that connection.
- **Discord** — a Discord bot you bring yourself (your own Discord App + bot token) under Settings > IM bots.
- **Google** — Gmail / Calendar / Drive / Sheets, via the Filo Google plugin (Plugins > Filo Google).
- **GitHub / GitLab** — via the OLUME GitHub and OLUME GitLab plugins (Plugins).
- **The coding agents** — Claude Code and Codex can reach pay-per-token models through **OLUME AI** in Settings > Model Providers.

**Letting other members ask questions in Feishu / Lark and WeCom groups:**

- Open **Settings > IM bots** and expand your connected personal Feishu / Lark or WeCom bot.
- Under **Reply mode**, choose **Separate tasks** or a BOT. Open the group under **Group chats** (群聊), including when a BOT replies. You don't need to switch back to **Separate tasks**.
- Turn on **Members can ask too** (群成员也能提问). Each group has its own switch. Member access is saved separately for **Separate tasks** and for each BOT. After you change who replies, open the group again and check **Members can ask too**.
- By default, only the bound user can start a task. When you allow other members to @mention the bot, their questions run at Auto review at most. After 10 questions in a row while you're away, member questions pause until you @mention the bot there or click **Resume**. Change the limit under **Questions in a row while you’re away**. Only the bound user can issue commands.
- A BOT's separate connection has no **Members can ask too** switch. If a separate OLUME Host runs the bot, you can't change these group settings from this app.
- **WeCom** lists only groups where the bot has been used. If a group is missing, the bound user must @mention the bot there once, then refresh the list and turn on **Members can ask too** for that group.
- See the Feishu bot topic for group list permissions.

**Not supported:**

- There is no built-in Microsoft Teams integration. For chat notifications, use the FeiShu, Slack, Telegram, or Discord bot.
- There's no native Linear integration as a first-party feature — those would have to come via an MCP a user installs themselves.

**Notes:**

- Most of these connections are accessed by the agents through their tools (plugins / MCPs), not directly by the desktop app. Connecting on the plugin detail page is what gives its tools access to your account.
