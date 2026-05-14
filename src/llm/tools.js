// Tool implementations for Agent B. These are the only operations the LLM
// agent is allowed to execute, avoiding arbitrary code execution.
import { sleep } from "../core/time.js";
import { executePrimitiveAction } from "../deliveroo/actions.js";
import { ToolRegistry } from "./toolRegistry.js";

/**
 * Build the bounded tool menu available to the LLM agent.
 *
 * Inputs: belief base, action adapter, plan library, coordinator, and
 * communication adapter.
 * Output: populated `ToolRegistry`.
 * Purpose: expose only safe, project-specific operations instead of arbitrary
 * code execution.
 */
export const createDefaultToolRegistry = ({ beliefs, actions, planLibrary, coordinator, communication }) => {
  const registry = new ToolRegistry();

  // These tools are deliberately narrow. The LLM chooses from this menu, but
  // every side effect is still implemented and checked in normal JavaScript.
  registry.register({
    name: "get_state",
    description: "Return compact game state for mission reasoning.",
    inputSchema: {},
    execute: async () => ({ ok: true, state: beliefs.compactSummary() }),
  });

  registry.register({
    name: "move",
    description: "Execute one primitive movement.",
    inputSchema: { direction: "up|down|left|right" },
    execute: async ({ direction }) => {
      const result = await actions.move(direction);
      // Learn transient obstacles during LLM missions too, so a blocked edge is
      // not re-attempted on every replan (matches the BDI / standard step path).
      if (!result.ok && direction) beliefs.markMoveBlocked(direction);
      return result;
    },
  });

  registry.register({
    name: "goto",
    description: "Plan and move to a coordinate using shared pathfinding.",
    inputSchema: { x: "number", y: "number" },
    execute: async ({ x, y }) => executeActionList(await planLibrary.planGoTo({ x, y }), actions, beliefs),
  });

  registry.register({
    name: "pickup",
    description: "Pick parcels on the current tile.",
    inputSchema: { parcelId: "optional string" },
    execute: async () => {
      const result = await actions.pickup();
      if (result.ok) beliefs.markParcelsPickedUp(result.parcels);
      return result;
    },
  });

  registry.register({
    name: "putdown",
    description: "Drop carried parcels, optionally selected by id.",
    inputSchema: { parcelIds: "optional string[]" },
    execute: async ({ parcelIds } = {}) => {
      const result = await actions.putdown(parcelIds);
      if (result.ok) beliefs.markParcelsPutdown(result.dropped);
      return result;
    },
  });

  registry.register({
    name: "answer",
    description: "Send an answer to a mission sender.",
    inputSchema: { toId: "optional string", message: "string" },
    execute: async ({ toId, message }) => {
      if (toId) return actions.say(toId, String(message));
      if (communication) return communication.broadcast("mission_status", { answer: message }, "MISSION_AGENT");
      return { ok: false, reason: "no_answer_route" };
    },
  });

  registry.register({
    name: "calculate",
    description: "Safely compute an arithmetic expression.",
    inputSchema: { expression: "string" },
    execute: async ({ expression }) => ({ ok: true, value: calculateExpression(expression) }),
  });

  registry.register({
    name: "set_strategy",
    description: "Update persistent strategy constraints shared by both agents.",
    inputSchema: { strategy: "object" },
    execute: async (input) => {
      const update = input.strategy ?? input;
      beliefs.applyStrategyUpdate(update);
      coordinator?.receive?.({ type: "strategy_update", from: beliefs.agentName, to: "ALL", timestamp: Date.now(), payload: update });
      return { ok: true, strategy: beliefs.compactSummary().strategy };
    },
  });

  registry.register({
    name: "avoid_tile",
    description: "Add a forbidden tile to pathfinding and strategy.",
    inputSchema: { x: "number", y: "number", penalty: "optional number" },
    execute: async ({ x, y, penalty = 0 }) => {
      beliefs.addForbiddenTile({ x, y }, penalty);
      return { ok: true, forbiddenTile: { x, y, penalty } };
    },
  });

  registry.register({
    name: "coordinate_with_bdi",
    description: "Assign a task or mission update to Agent A.",
    inputSchema: { task: "object", message: "optional string", teammateName: "optional string" },
    execute: async ({ task, message, teammateName = "BDI" }) => {
      const teammate = teammateName || "BDI";
      if (task) {
        // Reject natural-language coordinates early: a non-numeric target would
        // resolve to a NaN tile key and pin the BDI teammate in an empty-plan
        // assist loop. Coerce valid coordinates to numbers.
        if (task.target != null) {
          const tx = Number(task.target.x);
          const ty = Number(task.target.y);
          if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
            return { ok: false, reason: "task_target_not_coordinate" };
          }
          task = { ...task, target: { x: tx, y: ty } };
        }
        coordinator?.assignTask?.(teammate, task);
      }
      if (message && communication?.actions?.shout) await communication.actions.shout(String(message));
      return { ok: true };
    },
  });

  registry.register({
    name: "reserve_parcel",
    description: "Reserve a parcel so the other agent avoids it.",
    inputSchema: { parcelId: "string" },
    execute: async ({ parcelId }) => {
      beliefs.reservations.reserve({ resourceType: "parcel", resourceId: parcelId, reservedBy: beliefs.agentName, reason: "llm_tool" });
      coordinator?.reserveParcel?.(parcelId, beliefs.agentName, "llm_tool");
      return { ok: true, parcelId };
    },
  });

  registry.register({
    name: "wait",
    description: "Wait for a bounded duration.",
    inputSchema: { ms: "number" },
    execute: async ({ ms = 500 }) => {
      await sleep(ms);
      return { ok: true };
    },
  });

  registry.register({
    name: "use_pddl_plan",
    description: "Build and execute a PDDL-assisted plan for a parcel or coordinate.",
    inputSchema: { parcelId: "optional string", target: "optional coordinate" },
    execute: async ({ parcelId, target }) => {
      const plan = parcelId ? await planLibrary.planPickupThenMaybeDeliver(parcelId) : await planLibrary.planGoTo(target);
      return executeActionList(plan, actions, beliefs);
    },
  });

  return registry;
};

/**
 * Execute a full primitive action list for an LLM tool.
 *
 * Inputs: primitive plan, action adapter, optional belief base.
 * Output: `{ ok, ... }` result with failure action when applicable.
 */
export const executeActionList = async (plan, actions, beliefs = null) => {
  const steps = plan ?? [];
  // An empty plan means the target was unreachable or the inputs were malformed
  // (e.g. a goto to a coordinate outside the map). Reporting ok here would let
  // the mission end as "completed" without the agent moving, so fail explicitly.
  if (steps.length === 0) return { ok: false, reason: "empty_plan", steps: 0 };
  for (const action of steps) {
    const result = await executePrimitiveAction(action, actions);
    if (!result.ok) {
      if (beliefs && action.type === "move" && action.direction) beliefs.markMoveBlocked(action.direction);
      return { ...result, failedAction: action };
    }
    if (beliefs && action.type === "pickup") beliefs.markParcelsPickedUp(result.parcels);
    if (beliefs && action.type === "putdown") beliefs.markParcelsPutdown(result.dropped);
  }
  return { ok: true, steps: steps.length };
};

/**
 * Safely evaluate simple arithmetic used in missions.
 *
 * Inputs: arithmetic expression string.
 * Output: finite number.
 * Throws: on unsupported syntax or non-finite results.
 */
export const calculateExpression = (expression) => {
  // Mission arithmetic is parsed locally instead of using eval or trusting the
  // LLM. Only numbers, operators, and parentheses are accepted by the parser.
  const input = String(expression);
  let index = 0;

  const isAtEnd = () => index >= input.length;

  const skipWhitespace = () => {
    while (/\s/.test(input[index] ?? "")) index += 1;
  };

  const match = (char) => {
    if (input[index] !== char) return false;
    index += 1;
    return true;
  };

  const parseNumber = () => {
    skipWhitespace();
    const numberMatch = /^\d+(\.\d+)?/.exec(input.slice(index));
    if (!numberMatch) throw new Error(`Expected number at ${index}`);
    index += numberMatch[0].length;
    return Number(numberMatch[0]);
  };

  const parseFactor = () => {
    skipWhitespace();
    if (match("+")) return parseFactor();
    if (match("-")) return -parseFactor();
    if (match("(")) {
      const value = parseExpression();
      skipWhitespace();
      if (!match(")")) throw new Error("Missing closing parenthesis");
      return value;
    }
    return parseNumber();
  };

  const parseTerm = () => {
    let value = parseFactor();
    while (true) {
      skipWhitespace();
      if (match("*")) value *= parseFactor();
      else if (match("/")) value /= parseFactor();
      else return value;
    }
  };

  const parseExpression = () => {
    let value = parseTerm();
    while (true) {
      skipWhitespace();
      if (match("+")) value += parseTerm();
      else if (match("-")) value -= parseTerm();
      else return value;
    }
  };

  const value = parseExpression();
  skipWhitespace();
  if (!isAtEnd()) throw new Error(`Unexpected token at ${index}`);
  if (!Number.isFinite(value)) throw new Error("Calculation did not produce a finite number");
  return Number.isInteger(value) ? value : Number(value.toFixed(6));
};
