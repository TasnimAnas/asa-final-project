// Tool registry used by the LLM agent. The model can request tool names, but
// only registered JavaScript functions are executed.
export class ToolRegistry {
  constructor() {
    this.tools = new Map();
  }

  register(tool) {
    if (!tool?.name || typeof tool.execute !== "function") {
      throw new Error("Invalid tool registration");
    }
    this.tools.set(tool.name, tool);
    return this;
  }

  listForPrompt() {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema ?? {},
    }));
  }

  // OpenAI function-calling specs. The registered `inputSchema` is a loose
  // { field: "type hint" } map; we turn it into a JSON-Schema object so the
  // model knows which arguments each tool accepts. Properties are optional by
  // default (the agent fills in what it has).
  functionSpecs() {
    return [...this.tools.values()].map((tool) => toFunctionSpec(tool));
  }

  async call(name, input = {}) {
    const tool = this.tools.get(name);
    if (!tool) return { ok: false, reason: `unknown_tool_${name}` };
    try {
      return await tool.execute(input ?? {});
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }
}

// Map a loose { field: "hint" } schema to an OpenAI function definition. Hints
// like "number" become number type, "number[]" becomes array of numbers, arrays
// of strings become string arrays, everything else is treated as a string.
const toFunctionSpec = (tool) => {
  const entries = Object.entries(tool.inputSchema ?? {});
  const properties = {};
  const required = [];
  for (const [field, hint] of entries) {
    properties[field] = hintToProperty(hint);
    // Hints that do not start with "optional" declare a required argument, so
    // the model is told e.g. that goto needs x and y instead of being free to
    // omit them (which previously produced malformed, silently-succeeding calls).
    if (!/^optional/i.test(String(hint ?? "").trim())) required.push(field);
  }
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description ?? tool.name,
      parameters: {
        type: "object",
        properties,
        required,
      },
    },
  };
};

const hintToProperty = (hint) => {
  const h = String(hint ?? "string").toLowerCase();
  if (h.includes("number[]") || h.includes("array of number")) return { type: "array", items: { type: "number" } };
  if (h.includes("string[]") || h.includes("array of string")) return { type: "array", items: { type: "string" } };
  if (h.includes("number")) return { type: "number" };
  if (h.includes("object")) return { type: "object" };
  if (h.includes("array")) return { type: "array" };
  if (h.includes("boolean") || h.includes("bool")) return { type: "boolean" };
  return { type: "string" };
};
