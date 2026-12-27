---
id: feishu-bot
title: Setting up the FeiShu (Lark) bot
summary: Connect a Feishu / Lark bot, get session DMs, and let other group members ask questions, including when a BOT replies.
tab: im-bot
---

Connect a FeiShu (Lark) bot to send notifications and reply to messages from OLUME.

**Setting up the bot:**

- Open Settings > IM bots, then the FeiShu Bot section.
- Paste the bot's **App ID** and **App Secret**, then click **Bind**.
- The status badge updates: **needs-config** → **connecting** → **connected** (or **conflict** / **error**).

**Binding the bot to you:**

- Once connected, check **Owner**. If the page shows **Waiting for first private-message bind**, send the bot a private message. The first person to DM the bot becomes its owner. The bot ignores DMs from anyone else.

**Notifications:**

- Toggle **message notifications** on the same page to get bot DMs when sessions finish, or when the bot has updates for you.
- **System Notifications** is a separate toggle in **Settings > General > Notifications**. It covers sessions finishing, encountering an error, or needing a reply. See the language and notifications topic for background-window and Agent Island behavior.

**Letting other group members ask questions:**

- Open **Settings > IM bots > Feishu / Lark Bot** and expand your connected personal bot.
- Under **Reply mode**, choose **Separate tasks** or a BOT. Open the group under **Group chats** (群聊), including when a BOT replies. You don't need to switch back to **Separate tasks**.
- Turn on **Members can ask too** (群成员也能提问). Each group has its own switch. Member access is saved separately for **Separate tasks** and for each BOT. After you change who replies, open the group again and check **Members can ask too**.
- By default, only the bound user can start a task. When you allow other members to @mention the bot, their questions run at Auto review at most. After 10 questions in a row while you're away, member questions pause until you @mention the bot there or click **Resume**. Change the limit under **Questions in a row while you’re away**. Only the bound user can issue commands.
- A BOT's separate connection has no **Members can ask too** switch. If a separate OLUME Host runs the bot, you can't change these group settings from this app.

**If a group is missing from the list:**

Check that the bot is connected and in the group, then click **Refresh**. If Feishu denies access to the group list, OLUME can still list previously used or saved groups.

For listing groups and reading group names, Feishu accepts either **View group information** (查看群信息, `im:chat:read`) or **Obtain group information** (获取群组信息, `im:chat:readonly`). Neither permission enables member questions.

**Group chats:**

- Successive @mentions in the main chat share the group's conversation. Inside an existing topic, @mention the bot to use that topic's own history.
- With the required permissions, the bot can use recent chat history, including images and files shared in the chat.

**Permissions for group features:**

Group chat context needs an extra app permission that is not part of the default setup:

1. Open the **FeiShu (Lark) Open Platform** → Developer Console → your app → **Permissions & Scopes** (权限管理).
2. Search for and enable **both** of the following (searching by the scope id works regardless of the console language):
   - **"Read all messages in associated group chat" (获取群组中所有消息, `im:message.group_msg`)** — pulls the chat history via API.
   - **"Read user and bot messages in group chats" (获取群组中用户和机器人消息, `im:message.group_msg.include_bot:read`)** — needed for group message events, so the history covers messages from other bots too.
   These are sensitive permissions: on FeiShu they are only available to self-built apps (自建应用), not store apps.
3. Create and publish a new app **version** (self-built apps need admin approval).

Without these permissions, the bot can still answer authorized @mentions without group history.

**Notes:**

- The "conflict" badge state means another OLUME instance is already bound to the same bot for this user — typical when running dev + release simultaneously. Disconnect on one side to clear it.
- Settings > IM bots also hosts the Slack and Telegram bindings (the "OLUME" tab) and a bring-your-own Discord bot, alongside this FeiShu bot.
