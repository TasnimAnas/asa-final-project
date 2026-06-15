// In-process team coordinator. It stores reservations, mission assignments,
// strategy updates, and mission text received from chat/mission agents.
// Strategy updates are propagated to every subscribed belief base so that a
// Level 2 rule issued by the LLM agent is adopted by the BDI agent too.
import { EventEmitter } from "node:events";
import { ReservationTable } from "./reservationTable.js";

export class Coordinator extends EventEmitter {
  /**
   * Create the in-process coordination hub.
   *
   * Inputs: optional shared reservation table and logger.
   * Output: `Coordinator` instance.
   * Purpose: share reservations, tasks, natural-language missions, and strategy
   * updates between agents running in the same process.
   */
  constructor({ reservationTable = new ReservationTable(), logger } = {}) {
    super();
    this.reservations = reservationTable;
    this.logger = logger;
    this.tasksByAgent = new Map();
    this.latestMissions = [];
    this.recentMissionKeys = new Map();
    this.strategy = {};
    // Belief bases (or any object exposing applyStrategyUpdate) that should
    // receive strategy broadcasts. Both agents register at startup in team mode.
    this.strategyListeners = new Set();
  }

  // Register a belief base to receive future strategy broadcasts. Returns an
  // unsubscribe function so runtimes can clean up if needed.
  registerStrategyListener(listener) {
    if (!listener) return () => {};
    this.strategyListeners.add(listener);
    return () => this.strategyListeners.delete(listener);
  }

  // Apply a strategy update locally and broadcast it to every subscribed
  // belief base. This is the single source of truth for Level 2 rule sharing.
  applyStrategy(update) {
    if (!update) return;
    this.strategy = { ...this.strategy, ...update };
    for (const listener of this.strategyListeners) {
      try {
        listener.applyStrategyUpdate?.(update);
      } catch (err) {
        this.logger?.warn?.("strategy_listener_error", { message: err.message });
      }
    }
    this.emit("strategy_update", this.strategy);
  }

  /**
   * Apply one structured team message.
   *
   * Inputs: message produced by `makeTeamMessage`.
   * Output: none; mutates reservations/tasks/strategy as needed.
   */
  receive(message) {
    this.emit("message", message);
    if (message.type === "parcel_reserved") {
      this.reservations.reserve({
        resourceType: "parcel",
        resourceId: message.payload.parcelId,
        reservedBy: message.from,
        reason: message.payload.intention ?? "team_message",
      });
    }
    if (message.type === "parcel_released") {
      this.reservations.release("parcel", message.payload.parcelId, message.from);
    }
    if (message.type === "mission_assignment") {
      this.assignTask(message.payload.agent, message.payload.task);
    }
    if (message.type === "strategy_update") {
      this.applyStrategy(message.payload);
    }
  }

  /**
   * Queue a natural-language mission for the LLM agent.
   *
   * Inputs: mission metadata `{ fromId, fromName, rawText, timestamp }`.
   * Output: none.
   */
  receiveMissionText(mission) {
    if (!mission) return;
    // In team mode a broadcast mission reaches every agent socket, but there is
    // only one shared coordinator, so the same text would be enqueued (and
    // acted on) once per socket. De-duplicate by sender + text within a short
    // window so the LLM agent handles each mission exactly once.
    const key = `${mission.fromId ?? "anon"}:${mission.rawText ?? ""}`;
    const now = Date.now();
    for (const [k, expiresAt] of this.recentMissionKeys) {
      if (expiresAt <= now) this.recentMissionKeys.delete(k);
    }
    if (this.recentMissionKeys.has(key)) return;
    this.recentMissionKeys.set(key, now + 5000);
    this.latestMissions.push(mission);
    this.emit("mission_text", mission);
  }

  popMissionText() {
    return this.latestMissions.shift() ?? null;
  }

  assignTask(agentName, task) {
    if (!agentName || !task) return;
    this.tasksByAgent.set(agentName, task);
    this.emit("task_assigned", { agentName, task });
  }

  getTaskFor(agentName) {
    return this.tasksByAgent.get(agentName) ?? null;
  }

  // Called by an agent when it has finished an assigned task so the teammate
  // slot is freed and the agent can resume normal parcel behavior. Without this
  // call assist_mission intentions would loop forever on the same task.
  completeTask(agentName) {
    return this.tasksByAgent.delete(agentName);
  }

  reserveParcel(parcelId, agentName, reason = "parcel_target") {
    return this.reservations.reserve({
      resourceType: "parcel",
      resourceId: parcelId,
      reservedBy: agentName,
      reason,
    });
  }
}
