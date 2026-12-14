<p align="center">
  <img src="docs/brand/glassbot-wordmark.svg" alt="GlassBot" width="550">
</p>

# GlassBot

[Apple Watch SE и iPhone — подключение, диктовка и проверка](apple/README.md)

**Local-first AI agents with shared conversations, visible approvals, and portable profiles.**

GlassBot is an open-source workspace for a team of AI agents. Give each agent a role, instructions, a model, and a set of skills. Talk to agents individually or bring them into a room, track work and decisions in one place, and share a useful setup as a collectible card.

The app runs in your browser against a local Node.js daemon. It needs no Docker, database server, or GlassBot account. Bring a supported CLI login, an OpenAI-compatible API, or a local model server. An offline demo is available before you connect anything.

[Быстрый старт по-русски](#по-русски) · [Features](#what-you-can-do) · [Model connections](#model-connections) · [Data and permissions](#data-and-permissions)

## Quick start

Install Node.js **22.18 or newer**, then:

```sh
git clone https://github.com/1nickzakharov-glitch/GlassBot.git
cd GlassBot
npm ci
npm start
```

GlassBot opens in your browser. If it does not, use the local URL printed in the terminal, typically `http://127.0.0.1:4317`. Open **Connections** to link a model, then start a chat.

Try the interface without credentials or network calls:

```sh
npm start -- --mock --data-dir ./tests/.tmp/demo --port 4318
```

Send `/demo-approval` in a chat. Open **Activity**, follow the request back to the conversation, and approve or deny it. The mock provider simulates an action and displays a trace.

## What you can do

| Area | How it works |
| --- | --- |
| Agent team | Give each agent a name, face, instructions, skills, and primary model. Compatible text models can have a fallback. |
| Chats and rooms | Talk to a single agent or share a history across a team. Use `@name` to select a responder. Configure a lightweight routing model for unaddressed messages, or allow one explicit text-only handoff. Edit or regenerate an answer while keeping the previous branch. |
| Activity and approvals | See active runs and pending decisions across conversations. Open a request in context, inspect the steps and available usage, or export the run metrics. |
| Skills | Write reusable Markdown instructions and attach them to agents. |
| Schedules | Create interval or daily text tasks, run them on demand, pause them, and review the result history. Scheduled runs require the daemon to be running. |
| Collectible cards | Share a configured agent as a portable code, PNG with a QR code, or JSON. The recipient opens a pack and reviews the instructions before adding it. Cards start in Chrome and switch to Obsidian after five distinct installation confirmations. |

### Share an agent

1. Open **Agents → Share agent**, then copy the code or download the card. Use the full code or JSON for long profiles.
2. In the receiving workspace, open **Import card**, then paste the code or upload the PNG or JSON. Open the pack, inspect the instructions, and add the agent.
3. To credit an installation, the recipient sends their confirmation code and the author enters it under **Count an installation**. The same installation key counts once. Self-confirmation is excluded.

The compact format is `GH3-…`. GlassBot also reads existing `GH1-…` and `GH2-…` codes. A card's printed number identifies the profile visually. Transfer uses the full code or file. Import carries the portable profile and its built-in skill references. It starts in chat-only mode with the recipient's own model configuration. See the [JSON card schema](packages/agent-card/agent-card-v1.schema.json).

## Model connections

- **OpenAI-compatible API.** Use a supported endpoint or configure your own base URL and key.
- **Local models.** Connect Ollama or LM Studio through their compatible HTTP APIs.
- **Existing CLI login.** The adapters invoke installed Codex CLI, Claude Code, or Gemini CLI. Available models, approvals, and quota information depend on the adapter and account.
- **Limits and fallback.** When an adapter reports usage windows, GlassBot displays them. A configured fallback can handle a text model that is unavailable or rate-limited before it produces an answer.

## Data and permissions

Agent profiles, chats, and schedules are stored locally under `~/.glasshouse`, the original data-directory name. Set `--data-dir` for a separate profile. Existing installations keep their data, card formats, and keys after the rename. The daemon listens on loopback. API keys use the macOS Keychain on macOS and a local file on Linux and Windows. On Windows the file inherits the permissions of the data directory. When you use a remote model, the request context goes to that provider. Card confirmations move between installations only when people share them.

The approval UI integrates with the Claude Code tool protocol. Other CLI adapters use their own restrictions and reporting. The run log shows the events the adapter reports. Interrupted HTTP streams retain the partial response and display a recoverable error. The local daemon flushes chat changes on graceful shutdown and recovers complete records after a torn log write. Text-only schedules and automatic handoffs avoid real tool-enabled CLI runs. See [provider notes](docs/providers.md) for integration details.

## Development and release checks

```sh
npm run dev
npm run check
npm test
npm run build
npm run check:package
```

The interface uses Preact and esbuild. The TypeScript daemon serves the UI, HTTP API, and event stream on loopback and owns model routing, sessions, approvals, and schedules. The package check builds a tarball, installs it into an isolated directory, starts the installed CLI, and exercises streaming and quota reporting through a local HTTP fixture. The [GitHub workflow](.github/workflows/verify.yml) runs the checks on Linux, macOS, and Windows.

This repository is the public source distribution. The local browser app and self-hosted workflows are available from source. A hosted catalog, global popularity verification, and a unified cross-CLI sandbox are outside the current implementation.

## По-русски

GlassBot — локальное рабочее пространство для команды ИИ-агентов. У каждого агента своё лицо, роль, инструкции, навыки и модель. Можно вести личные чаты, собирать команду в комнате и выбирать отвечающего через `@имя`. В «Активности» видны текущие запуски и запросы, ожидающие решения.

Выполните команды из [Quick start](#quick-start) и откройте «Подключения». Для проверки без ключей запустите режим `--mock`. В «Агентах» доступны импорт и экспорт карточек. Хром открывается сразу, обсидиан — после пяти подтверждений от разных установок. Получатель может отправить своё подтверждение автору после добавления агента.

История и профили хранятся на устройстве. При использовании облачной модели необходимый контекст передаётся выбранному провайдеру. Расписания работают, пока запущен локальный демон.

## License

[MIT](LICENSE)
