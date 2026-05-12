// Direct OpenAI HTTP client. It stays small so the project does not depend on
// SDK internals, while still using the official chat completions endpoint.
const REQUEST_TIMEOUT_MS = 8000;
const MAX_ATTEMPTS = 2;

export class LlmClient {
  constructor({ baseURL, apiKey, model, temperature = 0.1 } = {}) {
    this.baseURL = baseURL?.replace(/\/$/, "");
    this.apiKey = apiKey;
    this.model = model;
    this.temperature = temperature;
  }

  get isConfigured() {
    return Boolean(this.baseURL && this.apiKey && this.model);
  }

  // OpenAI function-calling: the model is given a menu of tools and may return
  // `tool_calls` (each { id, type: "function", function: { name, arguments } }).
  // Returns the full assistant message { content, tool_calls, raw } so callers
  // can either read tool_calls or fall back to content.
  async chatWithTools(messages, tools, options = {}) {
    if (!this.isConfigured) throw new Error("LLM client is not configured");
    const body = {
      model: options.model || this.model,
      messages,
      temperature: options.temperature ?? this.temperature,
    };
    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = options.tool_choice ?? "auto";
    }
    const message = await this.#complete(body.messages, {
      extra: { tools: body.tools, tool_choice: body.tool_choice },
    });
    return {
      content: message?.content ?? "",
      tool_calls: Array.isArray(message?.tool_calls) ? message.tool_calls : [],
      raw: message,
    };
  }

  // Shared request core with timeout + retry. `extra` is merged into the request
  // body (tools/tool_choice) when present.
  async #complete(messages, { temperature, extra } = {}) {
    const body = { model: this.model, messages, temperature };
    if (extra) Object.assign(body, extra);

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const response = await fetch(`${this.baseURL}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
          throw new Error(`LLM HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
        }
        const json = await response.json();
        return json.choices?.[0]?.message ?? null;
      } catch (err) {
        lastError = err;
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
        }
      }
    }
    throw lastError;
  }
}
