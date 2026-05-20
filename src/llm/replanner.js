// Helpers for executing LLM-selected tool plans one step at a time.
/**
 * Decide whether a mission tool result invalidates the current LLM plan.
 *
 * Inputs: tool execution result.
 * Output: boolean.
 */
export const shouldReplanAfterToolResult = (result) => {
  return !result?.ok;
};

// Expand a target into a sequence of single-step move tool calls. The path is
// recomputed from the current position when a move fails, so stale segments
// self-correct on the next planning pass.
/**
 * Convert a target coordinate into single-step `move` tool calls.
 *
 * Inputs: belief base and target coordinate.
 * Output: tool-call array.
 */
export const pathToMoves = (beliefs, target) => {
  if (!beliefs?.me || !target) return [];
  const path = beliefs.pathTo(target);
  return (path ?? []).map((direction) => ({ name: "move", input: { direction } }));
};
