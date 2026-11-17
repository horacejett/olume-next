# Bundled system Skills

`olume-skill-creator` is adapted from OpenAI Codex commit `977193486dfe7a88c4dab24abeafe9b754f5b13f`:

- Source: https://github.com/openai/codex/tree/977193486dfe7a88c4dab24abeafe9b754f5b13f/codex-rs/skills/src/assets/samples/skill-creator
- License: Apache-2.0 (preserved in `olume-skill-creator/license.txt`)

Its validation and metadata-generation scripts vendor the pure-Python modules from
PyYAML 6.0.3 so they work without a separate package install. The upstream MIT
license and version/source record live under `olume-skill-creator/scripts/_vendor/`.

`learn` is authored and maintained by Cindy. It starts Cindy's managed Learn
host through the essential `cindy_helper` bridge; another client may discover
the Skill files, but cannot run the workflow without that host capability.

OLUME materializes these resources into its user-data directory at startup. User-authored Skills live separately.

OLUME also bundles `prompt-clarifier` from the previous OLume release and the pinned MIT version of `guizang-ppt-skill`. See each Skill's LICENSE and NOTICE for source and redistribution details.

OLUME bundles Anthropic's `docx`, `pdf`, `pptx`, and `xlsx` Skills from the Apache-2.0 snapshot at
[`e4bb5d960d87126ff3b3a8af1a104b7db67560ba`](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba).
Each directory includes the original `LICENSE.txt` and a `NOTICE` identifying the OLUME changes.
The runtime provides external dependencies for the selected document workflow.
