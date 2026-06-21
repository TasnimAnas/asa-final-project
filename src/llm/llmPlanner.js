// LLM-driven mission planning via OpenAI function-calling. The model receives
// the natural-language mission plus the agent's tool menu and returns the tool
// calls it wants executed. Movement stays reactive: a `goto` tool call is
// expanded into one `move` tool call per step, so sensing and failures still
// influence the next tick.
import { toolPlanPrompt } from "./promptTemplates.js";
import { pathToMoves } from "./replanner.js";

// Ask the LLM how to accomplish a mission. Returns a tool-call plan
// ([{ name, input }, ...]) or [] if the model returned nothing usable.
/**
 * Ask the LLM to turn one mission into allowed tool calls.
 *
 * Inputs: mission object, belief base, configured LLM client, tool registry,
 * teammate name, and logger.
 * Output: expanded tool-call plan `[{ name, input }, ...]`.
 * Purpose: keep natural-language reasoning in the model while keeping all side
 * effects inside the explicit local tool registry.
 */
export const planMissionWithLlm = async ({ mission, beliefs, llm, toolRegistry, teammateName = "BDI", logger = console } = {}) => {
  if (!llm?.isConfigured || !toolRegistry || !mission) return [];

  const tools = toolRegistry.functionSpecs();
  if (tools.length === 0) return [];

  const gameSummary = beliefs?.compactSummary?.() ?? {};
  const messages = toolPlanPrompt({ mission, tools: toolRegistry.listForPrompt(), gameSummary, teammateName });

  let response;
  try {
    response = await llm.chatWithTools(messages, tools, { tool_choice: "auto", temperature: 0.1 });
  } catch (err) {
    logger?.warn?.("llm_tool_planning_failed", { reason: err.message });
    return [];
  }

  const toolCalls = extractToolCalls(response?.tool_calls);
  if (toolCalls.length === 0) {
    logger?.info?.("llm_tool_planning_no_tools", { content: (response?.content ?? "").slice(0, 120) });
    return [];
  }

  const plan = expandToolCalls(toolCalls, beliefs);
  logger?.info?.("llm_tool_plan_from_llm", { requested: toolCalls.map((c) => c.name), expanded: plan.length });
  return plan;
};

// Normalize OpenAI tool_calls into [{ name, input }]. `arguments` is a JSON
// string from the API; malformed arguments are dropped rather than crashing.
/**
 * Normalize OpenAI tool call payloads.
 *
 * Inputs: raw tool call list from the API.
 * Output: `{ name, input }` array; malformed arguments become `{}`.
 */
export const extractToolCalls = (toolCalls) => {
  const out = [];
  for (const call of toolCalls ?? []) {
    const fn = call?.function ?? call;
    const name = fn?.name;
    if (!name) continue;
    let input = {};
    if (typeof fn.arguments === "string" && fn.arguments.trim()) {
      try {
        input = JSON.parse(fn.arguments);
      } catch {
        input = {};
      }
    } else if (fn.arguments && typeof fn.arguments === "object") {
      input = fn.arguments;
    }
    out.push({ name, input });
  }
  return out;
};

// Expand multi-step tools into single-step moves so the plan executes one
// primitive action per tick. Only `goto` (and `use_pddl_plan` when it targets a
// coordinate) needs expanding; everything else runs as one tool call.
/**
 * Expand high-level tool calls into one-step executable calls when useful.
 *
 * Inputs: normalized tool calls and current beliefs.
 * Output: tool-call array.
 * Purpose: converts `goto` into individual `move` calls so the agent can revise
 * after each movement percept/failure.
 */
export const expandToolCalls = (toolCalls, beliefs) => {
  const plan = [];
  for (const call of toolCalls) {
    if (call.name === "goto" && call.input) {
      // Coerce to numbers so a model that returns {"x":"5","y":"4"} still expands
      // into one move per tick instead of degrading to a blocking single-tick run.
      const x = Number(call.input.x);
      const y = Number(call.input.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const moves = pathToMoves(beliefs, { x, y });
        if (moves.length > 0) {
          plan.push(...moves);
        } else {
          // Keep the original goto so the runtime can still attempt the path via
          // PlanLibrary instead of silently dropping the mission plan.
          plan.push(call);
        }
        continue;
      }
    }
    plan.push(call);
  }
  return plan;
};
