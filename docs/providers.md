# Провайдеры: комплаенс и протоколы (снято 05.12.2026)

Источник фактов — установленные на машине версии CLI и официальные докс. Всё, что помечено ДОКС, прочитано
в документации провайдера; ЛОКАЛЬ — проверено командами на машине.

## Комлаенс

| | Разрешено | Запрещено / серая зона |
|---|---|---|
| Claude | Пользователь сам входит в неизменённый `claude`; приложение запускает этот бинарник. | Свой «вход Claude.ai» в приложении, маршрутизация запросов через тарифы Free/Pro/Max «от имени пользователей», сбор/хранение/посредничество токенов (нельзя читать `~/.claude/.credentials.json`), изменение бинарника, использование имён «Claude Code»/«Anthropic» в названиях продукта и фич. Лимиты предполагают «обычное индивидуальное использование». Докс: code.claude.com/docs/en/legal-and-compliance |
| Codex (OpenAI) | Санкционированный путь — «Sign in with ChatGPT» → «ChatGPT plan usage», превью для open-source и локальных приложений: своё OAuth (`client_id=dynamic_agent_client`, PKCE S256, callback `http://127.0.0.1:<port>/auth/callback`, scope `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`), далее либо `POST /v1/responses` с Bearer, либо app-server с `ACCESS_TOKEN` в окружении. Access-токен 1 ч, refresh 30 дней с ротацией. Коды ошибок: `subscription_sharing_usage_limit_exceeded` (429), `subscription_sharing_user_not_eligible` (403), `subscription_sharing_usage_unavailable` (503). | Явно запрещено ходить в `backend-api` ChatGPT. Повторное использование чужого `codex login` через `codex exec` — документально не описано (серая зона). Докс: developers.openai.com/siwc/token-sharing-open-source |
| Gemini CLI | Apache-2.0; headless использует существующий вход. | Отдельной оговорки о сторонних приложениях не найдено. Лимиты OAuth: 1000 запросов/день (free), 1500 (AI Pro), 2000 (Ultra). |

Правила для нас: никогда не читаем и не храним токены подписок Claude; предлагать только вход самим CLI; для Codex
основной путь — свой OAuth (Sign in with ChatGPT), путь «через терминал» (`codex exec` с существующим входом) —
опция с честной пометкой; при блокировке со стороны вендора фича выключается флагом.

## Claude Code 2.1.337 — поток

Запуск (как делает Agent SDK 0.3.337):

```
claude -p --output-format stream-json --verbose --input-format stream-json \
       --permission-prompt-tool=stdio --include-partial-messages
```

Полезные флаги (ЛОКАЛЬ): `--session-id <uuid>`, `--resume`, `--fork-session`, `--permission-mode
acceptEdits|auto|bypassPermissions|manual|dontAsk|plan`, `--permission-prompts host|none`, `--tools`, `--allowedTools`,
`--disallowedTools`, `--restricted`, `--system-prompt`, `--append-system-prompt`, `--model`, `--effort
low|medium|high|xhigh|max`, `--fallback-model`, `--max-budget-usd`, `--no-session-persistence`, `--add-dir`,
`--json-schema`, `--mcp-config`, `--strict-mcp-config`, `--setting-sources`, `--name`, `--safe-mode`.

stdout (JSONL):

- `{"type":"system","subtype":"init","session_id","model","cwd","tools","permissionMode","apiKeySource"}` —
  `apiKeySource:"none"` = подписка; `"ANTHROPIC_API_KEY"` = ключ.
- `{"type":"stream_event","event":{…},"session_id"}` — `event.type`: `message_start`, `content_block_start`,
  `content_block_delta` (`delta.type`: `text_delta`→`.text`, `thinking_delta`→`.thinking`, `signature_delta`,
  `input_json_delta`→`.partial_json`), `content_block_stop`, `message_delta`, `message_stop`.
- `{"type":"assistant","message":{"id","model","content":[{"type":"text"|"tool_use"|"thinking"}],"usage"}}`.
- `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id",…}]}}` — результаты инструментов.
- `{"type":"result","subtype":"success|error_during_execution|error_max_turns|error_max_budget_usd",…,"result","duration_ms",
  "num_turns","total_cost_usd","usage","permission_denials"}` — в streaming-input сессии cost/usage — бегущие итоги.
- `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed|allowed_warning|rejected","utilization","resetsAt",
  "rateLimitType":"five_hour|seven_day"}}` — окно квоты для UI.

Ход пользователя на stdin: `{"type":"user","session_id":"","message":{"role":"user","content":[{"type":"text","text":"…"}]},"parent_tool_use_id":null}`.

Разрешения: запрос snake_case, ответ camelCase.

```json
← {"type":"control_request","request_id":"req_1","request":{"subtype":"can_use_tool","tool_name":"Bash",
   "input":{"command":"npm test"},"tool_use_id":"toolu_1","permission_suggestions":[…],"title":"…","description":"…"}}
→ {"type":"control_response","response":{"subtype":"success","request_id":"req_1",
   "response":{"behavior":"allow","updatedInput":{"command":"npm test"},"updatedPermissions":[],"toolUseID":"toolu_1"}}}
→ {"type":"control_response","response":{"subtype":"success","request_id":"req_1",
   "response":{"behavior":"deny","message":"Declined","interrupt":false}}}
```

`updatedInput` обязателен на allow (полный ввод инструмента). SDK сначала шлёт `initialize` control_request — повторяем.
`AskUserQuestion` приходит как `can_use_tool` с этим `tool_name`. При `--permission-prompts none` ожидающие
разрешения действия отклоняются автоматически (для фоновых рутин).

## Codex 0.174.0 — поток

`codex exec --json --color never [-C dir] [-m model] [-s read-only|workspace-write|danger-full-access] [--ephemeral]
[--ignore-user-config] [-o file] [prompt|-]`; продолжение: `codex exec resume <thread_id>`; `--skip-git-repo-check`.

- `{"type":"thread.started","thread_id"}` — первый элемент.
- `{"type":"turn.started"}` → `{"type":"turn.completed","usage":{"input_tokens","cached_input_tokens","output_tokens",
  "reasoning_output_tokens"}}` | `{"type":"turn.failed","error":{"message"}}` | `{"type":"error","message"}`.
- `{"type":"item.started|item.updated|item.completed","item":{…}}`, `item.type`:
  `agent_message {id,text}`, `reasoning {id,text}`, `web_search {id,query}`, `error {id,message}`,
  `todo_list {id,items}`, `command_execution {id,command,aggregated_output,exit_code,status}`,
  `file_change {id,changes:[{path,kind}],status}`, `mcp_tool_call {id,server,tool,arguments,result,error,status}`.
- В неинтерактивном `exec` действие, требующее нового разрешения, падает. Интерактивные одобрения — только через
  `codex app-server` (экспериментальный JSON-RPC по stdio): `initialize` → `initialized` → `thread/start` →
  `turn/start {threadId,input:[{type:"text",text}]}`; запросы сервера `item/commandExecution/requestApproval`,
  `item/fileChange/requestApproval`, `item/tool/requestUserInput`; решения `accept|acceptForSession|decline|cancel`;
  события `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`, `turn/completed`; квота
  `account/rateLimits/updated {primary:{usedPercent,resetsAt,windowDurationMins},planType}`.

`codex login status` (ЛОКАЛЬ): код 0, «Logged in using ChatGPT».

## Gemini CLI 0.33.0 — поток

`gemini -p "<prompt>" -o stream-json [-m model] [--approval-mode default|auto_edit|yolo|plan] [-s]
[--include-directories a,b] [-r latest|<index>|<uuid>]`; `--list-sessions`.

- `{"type":"init","timestamp","session_id","model"}`
- `{"type":"message","timestamp","role":"assistant","content":"<дельта>","delta":true}`
- `{"type":"tool_use","timestamp","tool_name","tool_id","parameters":{}}`, `{"type":"tool_result","tool_id","status",
  "output","error"}`
- `{"type":"error","timestamp","severity","message"}`
- `{"type":"result","timestamp","status","error","stats":{"total_tokens","input_tokens","output_tokens","cached",
  "duration_ms","tool_calls"}}`

Мыслей в потоке нет. Сессии — в `~/.gemini/tmp/<hash проекта>/chats/`.

## Прямые API (кратко)

- Anthropic Messages: `POST /v1/messages`, `x-api-key`, `anthropic-version`; события `message_start`,
  `content_block_delta` (`text_delta`, `thinking_delta`, `input_json_delta`), `message_delta`, `message_stop`.
  Модели на 12.2026: `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`.
- OpenAI: Responses `POST /v1/responses` (`response.output_text.delta`, `response.completed`); модели `gpt-6.2-astra`,
  `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`; `reasoning_effort` до `max`.
- Gemini: `POST /v1beta/models/{m}:streamGenerateContent?alt=sse`, `x-goog-api-key`; модели `gemini-4-neon`,
  `gemini-4-hydrogen`.
- OpenRouter: комментарий `:` — keep-alive; `delta.reasoning`; финальный чанк с usage несёт `cost`;
  `plugins:[{id:"web"}]` ≈ суффикс `:online`.
- DeepSeek: `delta.reasoning_content` рядом с `content`. Ollama `localhost:11434/v1`, LM Studio `localhost:1234/v1`.
- models.dev (`https://models.dev/api.json`): MIT, обновляется ежедневно, 327 провайдеров — каталог, не истина.
- AI SDK 7.1 для нашего рантайма не нужен: у нас уже нормализованы три CLI-протокола.

## UX подключения (что перенимаем)

- Один экран «Подключить»: выбрал провайдера → ввёл креды → выбрал модель (opencode `/connect` → `/models`).
- Подпись источника: модели по подписке показывают «без платы за токены».
- Статус входа ≠ статус рантайма: «вход есть, но CLI не установлен» — отдельное состояние.
- Проверка соединения — настоящий запрос, с пометкой, что он расходует лимит; по кнопке, не автоматически.
- Окна квот (5 ч / 7 дней, проценты и время сброса) — показываем.
- Секреты — только в защищённые поля и Связку ключей; в чате и аргументах команд их нет.
- Ручной провайдер: предзаполненный base URL, кнопка «загрузить модели», кнопка «проверить».
