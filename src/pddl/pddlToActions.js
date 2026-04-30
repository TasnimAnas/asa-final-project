// Converts symbolic PDDL actions into primitive Deliveroo action objects.
// Only move/pickup/putdown are executed by the action adapter.
import { directionBetween } from "../world/mapGraph.js";

/**
 * Translate symbolic PDDL actions into Deliveroo primitive actions.
 *
 * Inputs: planner action array.
 * Output: primitive action array understood by `ActionAdapter`.
 */
export const pddlPlanToPrimitiveActions = (pddlActions) => {
  const actions = [];

  for (const rawStep of pddlActions ?? []) {
    const step = normalizeStep(rawStep);
    if (step.name === "move") {
      const from = tileNameToCoord(step.args[1]);
      const to = tileNameToCoord(step.args[2]);
      actions.push({ type: "move", direction: directionBetween(from, to) });
    } else if (step.name === "pickup") {
      actions.push({ type: "pickup" });
    } else if (step.name === "putdown") {
      actions.push({ type: "putdown" });
    }
  }

  return actions;
};

/**
 * Normalize one planner step into `{ name, args }`.
 *
 * Inputs: action object from a planner response.
 * Output: normalized action object.
 */
export const normalizeStep = (step) => {
  return {
    name: String(step.name ?? step.action ?? "").toLowerCase(),
    args: step.args ?? step.parameters ?? [],
  };
};

/**
 * Convert a PDDL tile object name back into coordinates.
 *
 * Inputs: string such as `t_3_4`.
 * Output: `{ x, y }`.
 */
export const tileNameToCoord = (name) => {
  const normalized = String(name ?? "").trim().toLowerCase();
  const match = /^t_(m?\d+)_(m?\d+)$/.exec(normalized);
  if (!match) throw new Error(`Invalid PDDL tile name: ${name}`);
  return { x: parseCoord(match[1]), y: parseCoord(match[2]) };
};

const parseCoord = (value) => {
  return value.startsWith("m") ? -Number(value.slice(1)) : Number(value);
};
