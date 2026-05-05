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
