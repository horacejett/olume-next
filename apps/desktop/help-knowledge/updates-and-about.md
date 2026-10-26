---
id: updates-and-about
title: App updates, version and logs
summary: How auto-updates apply; where to find the app and agent versions, the debug-log toggle, and the logs folder.
tab: about
---

> OLUME development status: hosted services are not deployed in this version. Cloud model access, device relay, official bot assignment, voice recognition, marketplace and update downloads require separately configured OLUME services. The behavior below describes the supported client flow once its service is available; do not claim it is currently online.

When an OLUME update service is deployed and configured, the client checks for updates automatically and downloads them in the background. When an update is ready, you're prompted to **relaunch** the app to apply it.

**Settings > About:**

- **App version** — the desktop app's release.
- **Claude Code version** / **Codex version** — the agent CLIs OLUME manages and downloads at runtime into your user data (they update separately from the app).
- **Auto-relaunch when idle** — an optional toggle that lets a downloaded update apply itself during idle time instead of waiting for you to click relaunch.
- **Debug log toggle** — turn on more verbose logging when reproducing a problem. Leave it off for normal use.
- **Open logs folder** — opens the logs directory in your OS file browser, useful when you need to attach logs to a bug report.
- **Storage** — a storage-management card for reviewing / clearing local app data.

**Notes:**

- By default, a downloaded update only triggers a relaunch prompt — it won't restart you unexpectedly. If you enable **Auto-relaunch when idle**, OLUME will restart itself automatically once the idle and busy gates pass, without an additional prompt.
- If you want to skip auto-update temporarily, you can dismiss the relaunch prompt; the update applies next time you start the app.
- The Claude Code / Codex versions you see here are what OLUME's **managed agents** run as — they're independent from any Claude / Codex CLI you have installed globally on your shell.
