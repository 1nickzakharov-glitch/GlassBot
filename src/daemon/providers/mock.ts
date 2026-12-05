// Offline engine for tests and for `glasshouse --mock`. Never registered in a normal run.
import type { ModelInfo, ProviderInfo } from "../../shared/types.ts";
import { estimateTokens } from "../../shared/util.ts";
import type { ApprovalDecision, Provider, ProviderDef, ProviderEvent, ProviderResult, RunRequest } from "./types.ts";

export interface MockTurn {
  reasoning?: string;
  /** tool calls the mock model "makes" before answering */
  tools?: Array<{ name: string; args: Record<string, unknown>; result: string }>;
  text: string;
}

const SAMPLE = `## Заголовок ответа

Это ответ **тестовой модели**: она показывает, как выглядит стриминг, *курсив*, [ссылка](https://example.com) и список:

- первый пункт
- второй пункт

\`\`\`ts
const greet = (name: string) => \`Привет, \${name}!\`;
console.log(greet("мир"));
\`\`\`

| Колонка | Значение |
|---|---|
| Модель | mock-1 |
| История | {history} |

Вы написали: «{prompt}»`;

export class MockProvider implements Provider {
  readonly def: ProviderDef = {
    id: "mock",
    kind: "mock",
    name: "Тестовая модель",
    vendor: "GlassBot",
    agentic: true,
    supportsTools: true,
    supportsReasoning: true,
    supportsWeb: true,
  };
  calls: RunRequest[] = [];
  chunk = 6;
  delayMs = 8;

  async detect(): Promise<ProviderInfo> {
    const models: ModelInfo[] = [{ id: "mock-1", label: "Mock 1", contextWindow: 32_000, reasoning: true, tools: true }];
    return {
      id: "mock",
      kind: "mock",
      name: this.def.name,
      vendor: this.def.vendor,
      status: "ok",
      models,
      defaultModel: "mock-1",
      efforts: ["low", "medium", "high"],
      supportsTools: true,
      supportsReasoning: true,
      supportsWeb: true,
      agentic: true,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    return (await this.detect()).models;
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    return { ok: true, message: "Тестовая модель на месте" };
  }

  script(req: RunRequest): MockTurn {
    const prompt = req.prompt.replace(/\s+/g, " ").slice(0, 160);
    const text = SAMPLE.replace("{prompt}", prompt).replace("{history}", String(req.history.length));
    const tools = /инструмент|файл|список|покажи/i.test(req.prompt)
      ? [{ name: "list_dir", args: { path: "." }, result: "README.md\nsrc/\npackage.json" }]
      : undefined;
    return { reasoning: "Пользователь хочет увидеть демонстрацию. Отвечу примером разметки.", tools, text };
  }

  async *run(req: RunRequest): AsyncGenerator<ProviderEvent, ProviderResult, void> {
    this.calls.push(req);
    if (req.prompt === "/demo-approval") {
      let decision: ApprovalDecision | undefined;
      yield {
        type: "approval-request",
        request: {
          id: "demo",
          tool: "demo",
          title: "Generate a sample report",
          description: "Offline demonstration. No command or external action will run.",
          args: { action: "demo-report" },
        },
        respond: (value) => { decision = value; },
      };
      if (req.signal.aborted) return { finish: "aborted" };
      yield { type: "text", text: decision?.behavior === "allow" ? "Demo report approved." : "Demo report skipped." };
      return { finish: "stop" };
    }
    const turn = this.script(req);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    yield { type: "status", code: "context" };
    await sleep(this.delayMs * 6);
    if (req.signal.aborted) return { finish: "aborted" };
    if (turn.reasoning) {
      yield { type: "status", code: "reasoning" };
      for (let i = 0; i < turn.reasoning.length; i += this.chunk * 2) {
        yield { type: "reasoning", text: turn.reasoning.slice(i, i + this.chunk * 2) };
        await sleep(this.delayMs);
      }
    }
    for (const tool of turn.tools ?? []) {
      const id = `tool_${Math.random().toString(36).slice(2, 8)}`;
      yield { type: "status", code: "editing" };
      yield { type: "tool-start", id, name: tool.name, args: tool.args, summary: `Смотрит ${String(tool.args.path ?? "")}` };
      await sleep(this.delayMs * 10);
      if (req.signal.aborted) return { finish: "aborted" };
      yield { type: "tool-end", id, name: tool.name, result: tool.result, status: "done" };
    }
    yield { type: "status", code: "writing" };
    for (let i = 0; i < turn.text.length; i += this.chunk) {
      yield { type: "text", text: turn.text.slice(i, i + this.chunk) };
      await sleep(this.delayMs);
      if (req.signal.aborted) return { finish: "aborted" };
    }
    const input = estimateTokens(req.system + req.history.map((h) => ("text" in h ? h.text : h.content)).join("\n") + req.prompt);
    const output = estimateTokens(turn.text);
    yield { type: "usage", input, output };
    await sleep(this.delayMs * 2);
    return { finish: "stop", usage: { input, output } };
  }
}
