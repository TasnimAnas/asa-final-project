import test from "node:test";
import assert from "node:assert/strict";
import { BeliefBase } from "../world/beliefBase.js";
import { Coordinator } from "../coordination/coordinator.js";
import { ToolRegistry } from "../llm/toolRegistry.js";
import { LlmAgent } from "../llm/llmAgent.js";
import { planMissionWithLlm, extractToolCalls, expandToolCalls } from "../llm/llmPlanner.js";
import { calculateExpression, createDefaultToolRegistry } from "../llm/tools.js";

const makeBeliefs = () => {
  const beliefs = new BeliefBase({ agentName: "LLM" });
  beliefs.updateMap(3, 3, [
    { x: 0, y: 0, type: "3" },
    { x: 1, y: 0, type: "3" },
    { x: 2, y: 0, type: "3" },
    { x: 0, y: 1, type: "3" },
    { x: 1, y: 1, type: "3" },
    { x: 2, y: 1, type: "2" },
    { x: 0, y: 2, type: "2" },
    { x: 1, y: 2, type: "3" },
    { x: 2, y: 2, type: "1" },
  ]);
  beliefs.updateMe({ id: "me", name: "LLM", x: 0, y: 0, score: 0 });
  return beliefs;
};

test("safe calculator handles precedence and parentheses", () => {
  assert.equal(calculateExpression("(5*(5+3)/2)+2"), 22);
  assert.equal(calculateExpression("4*2 + (1+3)*3"), 20);
});

test("coordinator de-duplicates a broadcast mission across agent sockets", () => {
  const coordinator = new Coordinator();
  const mission = { fromId: "admin", fromName: "god", rawText: "move to coordinate 0,0", timestamp: 1 };
  coordinator.receiveMissionText(mission);
  coordinator.receiveMissionText(mission);
  assert.equal(coordinator.latestMissions.length, 1);
});

test("tool registry exposes OpenAI function specs", () => {
  const registry = new ToolRegistry();
  registry.register({ name: "goto", description: "go to x,y", inputSchema: { x: "number", y: "number" }, execute: async () => ({ ok: true }) });
  registry.register({ name: "answer", description: "reply", inputSchema: { message: "string" }, execute: async () => ({ ok: true }) });
  const specs = registry.functionSpecs();
  assert.equal(specs.length, 2);
  assert.equal(specs[0].type, "function");
  assert.equal(specs[0].function.name, "goto");
  assert.equal(specs[0].function.parameters.properties.x.type, "number");
  assert.equal(specs[1].function.parameters.properties.message.type, "string");
});

test("extractToolCalls parses OpenAI tool_calls (arguments as JSON string)", () => {
  const calls = extractToolCalls([
    { id: "1", type: "function", function: { name: "goto", arguments: '{"x":5,"y":5}' } },
    { id: "2", type: "function", function: { name: "answer", arguments: '{"message":"Rome"}' } },
  ]);
  assert.deepEqual(calls, [
    { name: "goto", input: { x: 5, y: 5 } },
    { name: "answer", input: { message: "Rome" } },
  ]);
});

test("expandToolCalls turns a goto into one move per step", () => {
  const beliefs = makeBeliefs();
  const plan = expandToolCalls([{ name: "goto", input: { x: 0, y: 2 } }, { name: "putdown", input: {} }], beliefs);
  assert.deepEqual(plan.map((c) => c.name), ["move", "move", "putdown"]);
});

test("expandToolCalls keeps goto when no step path can be expanded", () => {
  const beliefs = makeBeliefs();
  const plan = expandToolCalls([{ name: "goto", input: { x: 99, y: 99 } }], beliefs);
  assert.deepEqual(plan, [{ name: "goto", input: { x: 99, y: 99 } }]);
});

test("planMissionWithLlm uses the LLM tool_calls and expands goto", async () => {
  const beliefs = makeBeliefs();
  const llm = {
    isConfigured: true,
    async chatWithTools() {
      return {
        content: "",
        tool_calls: [{ id: "1", type: "function", function: { name: "goto", arguments: '{"x":0,"y":2}' } }],
      };
    },
  };
  const registry = new ToolRegistry();
  registry.register({ name: "goto", description: "go", inputSchema: { x: "number", y: "number" }, execute: async () => ({ ok: true }) });
  registry.register({ name: "move", description: "step", inputSchema: { direction: "string" }, execute: async () => ({ ok: true }) });
  const plan = await planMissionWithLlm({ mission: { rawText: "move to 0,2" }, beliefs, llm, toolRegistry: registry });
  assert.deepEqual(plan.map((c) => c.name), ["move", "move"]);
});

test("planMissionWithLlm returns an empty plan when the model emits no tool calls", async () => {
  const llm = {
    isConfigured: true,
    async chatWithTools() {
      return { content: "I cannot do this", tool_calls: [] };
    },
  };
  const registry = new ToolRegistry();
  registry.register({ name: "goto", description: "go", inputSchema: {}, execute: async () => ({ ok: true }) });
  const plan = await planMissionWithLlm({ mission: { rawText: "???" }, beliefs: makeBeliefs(), llm, toolRegistry: registry });
  assert.deepEqual(plan, []);
});

test("tool plan prompt explicitly documents bare space-separated coordinates", async () => {
  const llm = {
    isConfigured: true,
    async chatWithTools(messages) {
      const systemPrompt = messages[0]?.content ?? "";
      assert.equal(systemPrompt.includes('"0 0"'), true);
      return { content: "", tool_calls: [] };
    },
  };
  const registry = new ToolRegistry();
  registry.register({ name: "goto", description: "go", inputSchema: { x: "number", y: "number" }, execute: async () => ({ ok: true }) });
  await planMissionWithLlm({
    mission: { rawText: "go to coordinate 0 0 immediately to receive 100 points" },
    beliefs: makeBeliefs(),
    llm,
    toolRegistry: registry,
  });
});

test("tool plan prompt requires coordinate_with_bdi goto targets to be concrete coordinates", async () => {
  const llm = {
    isConfigured: true,
    async chatWithTools(messages) {
      const systemPrompt = messages[0]?.content ?? "";
      assert.equal(systemPrompt.includes('task.target MUST be a concrete coordinate object'), true);
      assert.equal(systemPrompt.includes('never a phrase like "bottom right tile"'), true);
      return { content: "", tool_calls: [] };
    },
  };
  const registry = new ToolRegistry();
  registry.register({ name: "coordinate_with_bdi", description: "assign task", inputSchema: { task: "object" }, execute: async () => ({ ok: true }) });
  await planMissionWithLlm({
    mission: { rawText: "tell bdi to go to bottom right tile for 100 points" },
    beliefs: makeBeliefs(),
    llm,
    toolRegistry: registry,
  });
});

test("compactSummary exposes concrete map corners for symbolic goto missions", () => {
  const summary = makeBeliefs().compactSummary();
  assert.deepEqual(summary.mapBounds, { minX: 0, maxX: 2, minY: 0, maxY: 2 });
  assert.deepEqual(summary.mapCorners, {
    topLeft: { x: 0, y: 2 },
    topRight: { x: 2, y: 2 },
    bottomLeft: { x: 0, y: 0 },
    bottomRight: { x: 2, y: 0 },
  });
});

test("tool plan prompt documents that symbolic corners must use gameSummary.mapCorners", async () => {
  const llm = {
    isConfigured: true,
    async chatWithTools(messages) {
      const systemPrompt = messages[0]?.content ?? "";
      assert.equal(systemPrompt.includes("Use gameSummary.mapBounds and gameSummary.mapCorners"), true);
      assert.equal(systemPrompt.includes('For phrases like "top right", "top left", "bottom right", or "bottom left"'), true);
      return { content: "", tool_calls: [] };
    },
  };
  const registry = new ToolRegistry();
  registry.register({ name: "goto", description: "go", inputSchema: { x: "number", y: "number" }, execute: async () => ({ ok: true }) });
  await planMissionWithLlm({
    mission: { rawText: "go to top right coordinate for 200 pts" },
    beliefs: makeBeliefs(),
    llm,
    toolRegistry: registry,
  });
});

test("LlmAgent passes raw mission text to the LLM planner and executes the selected tool", async () => {
  const beliefs = makeBeliefs();
  const coordinator = new Coordinator();
  coordinator.receiveMissionText({ fromId: "admin", rawText: "What is the capital of Italy?" });

  const sent = [];
  const plannerInputs = [];
  const agent = new LlmAgent({
    actions: {
      say: async (toId, message) => {
        sent.push({ toId, message });
        return { ok: true };
      },
    },
    beliefs,
    coordinator,
    communication: null,
    llm: {
      isConfigured: true,
      async chatWithTools(messages) {
        plannerInputs.push(messages);
        return {
          content: "",
          tool_calls: [{ id: "1", type: "function", function: { name: "answer", arguments: '{"toId":"admin","message":"Rome"}' } }],
        };
      },
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    loopMs: 1,
  });

  await agent.tick();

  assert.equal(plannerInputs.length, 1);
  assert.equal(String(plannerInputs[0][1]?.content ?? "").includes("What is the capital of Italy?"), true);
  assert.deepEqual(sent, [{ toId: "admin", message: "Rome" }]);
});

test("LlmAgent sends a one-shot answer mission only once across ticks", async () => {
  const beliefs = makeBeliefs();
  const coordinator = new Coordinator();
  coordinator.receiveMissionText({ fromId: "admin", rawText: "what is the capital of Bangladesh?" });

  const sent = [];
  const agent = new LlmAgent({
    actions: {
      say: async (toId, message) => {
        sent.push({ toId, message });
        return { ok: true, status: "successful" };
      },
    },
    beliefs,
    coordinator,
    communication: null,
    llm: {
      isConfigured: true,
      async chatWithTools() {
        return {
          content: "",
          tool_calls: [{ id: "1", type: "function", function: { name: "answer", arguments: '{"toId":"admin","message":"Dhaka"}' } }],
        };
      },
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    loopMs: 1,
  });

  await agent.tick();
  await agent.tick();
  await agent.tick();

  assert.deepEqual(sent, [{ toId: "admin", message: "Dhaka" }]);
  assert.equal(agent.memory.activeMission, null);
});

test("LlmAgent keeps a mission active when LLM planning returns no tool calls", async () => {
  const beliefs = makeBeliefs();
  const coordinator = new Coordinator();
  coordinator.receiveMissionText({ fromId: "admin", rawText: "go to coordinate 0 0 immediately to receive 100 points" });

  const agent = new LlmAgent({
    actions: {
      move: async () => ({ ok: true }),
    },
    beliefs,
    coordinator,
    communication: null,
    llm: {
      isConfigured: true,
      async chatWithTools() {
        return { content: "", tool_calls: [] };
      },
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    loopMs: 1,
  });

  await agent.tick();
  await agent.tick();

  assert.equal(agent.memory.activeMission?.rawText, "go to coordinate 0 0 immediately to receive 100 points");
  assert.equal(agent.memory.failures, 2);
});

test("coordinate_with_bdi assigns the task internally and only shouts plain text", async () => {
  const beliefs = makeBeliefs();
  const coordinator = new Coordinator();
  const shouted = [];
  const communication = {
    actions: {
      shout: async (message) => {
        shouted.push(message);
        return { ok: true, status: "successful" };
      },
    },
  };
  const registry = createDefaultToolRegistry({
    beliefs,
    actions: {},
    planLibrary: { planGoTo: async () => [], planPickupThenMaybeDeliver: async () => [] },
    coordinator,
    communication,
  });

  const result = await registry.call("coordinate_with_bdi", {
    teammateName: "BDI",
    task: { type: "goto", target: { x: 0, y: 0 } },
    message: "BDI instructed to go to the bottom left tile.",
  });

  assert.equal(result.ok, true);
  assert.deepEqual(coordinator.getTaskFor("BDI"), { type: "goto", target: { x: 0, y: 0 } });
  assert.deepEqual(shouted, ["BDI instructed to go to the bottom left tile."]);
});
