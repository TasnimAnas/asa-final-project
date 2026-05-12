// Prompt for LLM-driven tool selection (OpenAI function-calling). The model is
// given the mission, a compact game summary, and the tool menu (as function
// specs in the API call). It responds with tool_calls.
export const toolPlanPrompt = ({ mission, tools, gameSummary, teammateName = "BDI" }) => {
  return [
    {
      role: "system",
      content: `You are the mission executor for a Deliveroo.js autonomous agent.
You receive a mission written in natural language and must accomplish it by calling tools.
Call ONLY the tools provided. Use "goto" to travel to a coordinate; it is expanded into steps for you.
Coordinates use an x,y grid where +x is right and +y is up.
Treat coordinate phrases like "(0,0)", "0,0", "0 0", and "coordinate 0 0" as the same target location.
Use gameSummary.mapBounds and gameSummary.mapCorners to resolve symbolic map locations.
For phrases like "top right", "top left", "bottom right", or "bottom left", use the exact coordinate from gameSummary.mapCorners.
If the mission says to go, move, reach, or deliver at a coordinate, produce the necessary tool calls instead of returning no tools.
For questions or arithmetic, compute the answer yourself and reply with the "answer" tool (send it back to the sender).
For persistent strategy missions (e.g. "deliver stacks of exactly 3", "avoid tile (x,y)", "deliver in (x,y) for 5x"), use set_strategy and/or avoid_tile once; do not repeat it.
For missions needing the teammate (${teammateName}), use coordinate_with_bdi to assign it a task.
If coordinate_with_bdi assigns a goto task, task.target MUST be a concrete coordinate object like {"x":10,"y":4}, never a phrase like "bottom right tile".
Resolve symbolic location phrases yourself from the mission text and game summary before emitting coordinate_with_bdi.
Keep the plan minimal and correct. If a mission is impossible from the current state, return no tool calls.`,
    },
    {
      role: "user",
      content: JSON.stringify({
        missionText: mission?.rawText ?? mission,
        mission: mission ?? null,
        teammate: teammateName,
        gameSummary,
        availableTools: tools,
      }),
    },
  ];
};
