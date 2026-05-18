// Agent B: LLM-assisted mission agent. It sends raw mission text to the LLM,
// executes the returned tool calls, and falls back to normal parcel behavior.
import { sleep } from "../core/time.js";
import { BDIAgent } from "../bdi/bdiAgent.js";
import { PlanLibrary } from "../bdi/planLibrary.js";
import { LlmMemory } from "./memory.js";
import { createDefaultToolRegistry } from "./tools.js";
import { shouldReplanAfterToolResult } from "./replanner.js";
import { planMissionWithLlm } from "./llmPlanner.js";

export class LlmAgent {
  /**
   * Create Agent B, the mission-capable LLM controller.
   *
   * Inputs: socket, action adapter, belief base, LLM client, planner,
   * coordinator, communication adapter, logger, loop interval, and agent names.
   * Output: `LlmAgent` instance.
   * Purpose: handle natural-language missions with bounded tools while falling
   * back to the same BDI parcel loop when no mission is active.
   */
  constructor({
    socket,
    actions,
    beliefs,
    llm,
    planner,
    coordinator,
    communication,
    logger = console,
    loopMs = 150,
    agentName = beliefs?.agentName ?? "LLM",
    teammateName = "BDI",
  }) {
    this.socket = socket;
    this.actions = actions;
    this.beliefs = beliefs;
    this.llm = llm;
    this.planner = planner;
    this.coordinator = coordinator;
    this.communication = communication;
    this.logger = logger;
    this.loopMs = loopMs;
    this.agentName = agentName;
    this.teammateName = teammateName;
    this.running = false;

    this.memory = new LlmMemory();
    this.planLibrary = new PlanLibrary({ beliefs, planner, logger });
    this.toolRegistry = createDefaultToolRegistry({
      beliefs,
      actions,
      planLibrary: this.planLibrary,
      coordinator,
      communication,
    });
    // When no mission is active, Agent B behaves exactly like Agent A. Rather than
    // maintain a second, weaker copy of the option/intention/plan/reserve loop, it
    // delegates one standard step to a real BDIAgent sharing the same beliefs,
    // actions, planner and coordinator — so parcel scoring (chaining, per-parcel
    // decay), reservations, delivery-abandonment and exploration are identical.
    this.parcelBrain = new BDIAgent({
      socket,
      actions,
      beliefs,
      planner,
      coordinator,
      logger,
      loopMs,
      agentName,
    });
  }

  /**
   * Run the LLM agent loop until `stop()` is called.
   *
   * Inputs: none.
   * Output: resolves only after the loop stops.
   */
  async start() {
    this.running = true;
    while (this.running) {
      await this.tick();
      await sleep(this.loopMs);
    }
  }

  stop() {
    this.running = false;
  }

  /**
   * Execute one LLM-agent decision cycle.
   *
   * Inputs: none.
   * Output: none.
   * Sequence: decay stale beliefs -> load mission text -> either delegate to BDI
   * parcel behavior or plan/execute one mission tool call -> replan on failure.
   */
  async tick() {
    try {
      if (!this.beliefs.me || this.beliefs.map.graph.size === 0) return;
      this.beliefs.decayUnseenBeliefs();
      await this.#loadNewMissionIfAny();

      const mission = this.memory.activeMission;

      // With no active mission, Agent B behaves like a normal parcel agent so
      // it stays useful during Challenge 1 play.
      if (!mission) {
        await this.#standardParcelStep();
        return;
      }

      if (this.memory.currentPlan.length === 0) {
        if (!this.llm?.isConfigured) {
          this.logger.warn?.("llm_mission_skipped", { reason: "llm_unconfigured", mission: mission.rawText });
          this.memory.completeActiveMission("failed");
          return;
        }

        const toolCalls = await planMissionWithLlm({
          mission,
          beliefs: this.beliefs,
          llm: this.llm,
          toolRegistry: this.toolRegistry,
          teammateName: this.teammateName,
          logger: this.logger,
        });
        this.memory.setPlan(toolCalls);
        this.logger.info?.("llm_tool_plan_selected", {
          mission: mission.rawText,
          source: "llm",
          toolCalls,
        });
        if (toolCalls.length === 0) {
          const failures = this.memory.recordFailure();
          this.logger.warn?.("llm_tool_plan_empty", { mission: mission.rawText, failures });
          if (failures > 3) {
            this.memory.completeActiveMission("failed");
          }
          return;
        }
      }

      // Mission execution is one tool per tick. This gives sensing and failures
      // a chance to influence the next action.
      const toolCall = this.memory.nextToolCall();
      if (!toolCall) {
        this.memory.completeActiveMission("completed");
        return;
      }

      const result = await this.toolRegistry.call(toolCall.name, toolCall.input);
      this.memory.addToolOutput(toolCall, result);
      this.logger.info?.("llm_tool_executed", { toolCall, result });

      // A successful step means the mission is making progress, so reset the
      // consecutive-failure counter. Without this, a few transient move failures
      // (a blocked tile) plus a couple of empty replans could abort a healthy
      // mission that was otherwise advancing.
      if (result.ok) this.memory.failures = 0;

      if (shouldReplanAfterToolResult(result)) {
        const failures = this.memory.recordFailure();
        this.memory.setPlan([]);
        // A mission whose tools keep failing is aborted so the agent can fall
        // back to normal parcel behavior instead of looping on a broken tool.
        if (failures > 3) {
          this.logger.warn?.("llm_mission_aborted", { mission: mission.category, failures });
          this.memory.completeActiveMission("failed");
        }
        return;
      }

      if (this.memory.currentPlan.length === 0) {
        this.memory.completeActiveMission("completed");
      }
    } catch (err) {
      this.logger.error?.(err);
      this.memory.setPlan([]);
    }
  }

  async #loadNewMissionIfAny() {
    const missionText = this.coordinator?.popMissionText?.();
    if (!missionText) return;
    const mission = {
      id: `mission_${Date.now()}`,
      rawText: missionText.rawText,
      fromId: missionText.fromId,
      fromName: missionText.fromName,
      receivedAt: missionText.timestamp ?? Date.now(),
    };
    this.memory.setActiveMission(mission);
    this.logger.info?.("llm_mission_parsed", { mission });
  }

  async #standardParcelStep() {
    // Delegate to the shared BDI control loop: identical option generation, parcel
    // chaining, per-parcel-decay scoring, reservations, delivery abandonment and
    // exploration. One tick advances by exactly one primitive action, matching the
    // mission path's "one step per tick" cadence.
    await this.parcelBrain.tick();
  }
}
