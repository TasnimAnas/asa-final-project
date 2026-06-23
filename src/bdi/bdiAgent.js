// Agent A: BDI control loop. Each tick revises beliefs, generates options,
// commits to an intention, builds a plan, and executes one primitive action.
import { sleep } from "../core/time.js";
import { generateOptions } from "./desires.js";
import { intentionKey, reviseIntentions } from "./intentions.js";
import { executePlanStep, PlanLibrary } from "./planLibrary.js";

export class BDIAgent {
  /**
   * Create the BDI controller.
   *
   * Inputs: socket, action adapter, belief base, planner, coordinator, logger,
   * loop interval, and agent name.
   * Output: `BDIAgent` instance with no loop started yet.
   * Purpose: store all dependencies needed for the repeated
   * belief-desire-intention-plan-execute cycle.
   */
  constructor({
    socket,
    actions,
    beliefs,
    planner,
    coordinator,
    logger = console,
    loopMs = 150,
    agentName = beliefs?.agentName ?? "BDI",
  }) {
    this.socket = socket;
    this.actions = actions;
    this.beliefs = beliefs;
    this.planner = planner;
    this.coordinator = coordinator;
    this.logger = logger;
    this.loopMs = loopMs;
    this.agentName = agentName;
    this.currentIntention = null;
    this.currentPlan = [];
    this.emptyPlanIntentionKey = null;
    this.running = false;
    this.planLibrary = new PlanLibrary({ beliefs, planner, logger });
  }

  /**
   * Run the BDI loop until `stop()` is called.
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
   * Execute one complete BDI decision cycle.
   *
   * Inputs: none; reads and mutates the current belief/intention/plan state.
   * Output: none.
   * Sequence: decay stale beliefs -> generate options -> revise intention ->
   * replan if needed -> execute at most one primitive action.
   */
  async tick() {
    try {
      if (!this.beliefs.me || this.beliefs.map.graph.size === 0) return;

      // One BDI cycle: update stale beliefs, generate desires, revise intention,
      // then execute at most one primitive action to stay responsive to events.
      this.beliefs.decayUnseenBeliefs();
      const options = this.generateOptions();
      const newIntention = this.reviseIntentions(options);

      if (this.shouldReplan(newIntention)) {
        await this.commitIntention(newIntention);
      }

      await this.executeOneStep();
    } catch (err) {
      this.logger.error?.(err);
      this.currentPlan = [];
      this.currentIntention = null;
    }
  }

  /**
   * Convert current beliefs into ranked candidate desires.
   *
   * Inputs: none.
   * Output: sorted option list from `generateOptions`.
   */
  generateOptions() {
    return generateOptions({ beliefs: this.beliefs, coordinator: this.coordinator, agentName: this.agentName });
  }

  /**
   * Decide whether to keep the current intention or switch.
   *
   * Inputs: ranked option list.
   * Output: selected intention or `null`.
   */
  reviseIntentions(options) {
    return reviseIntentions({ currentIntention: this.currentIntention, options, beliefs: this.beliefs });
  }

  /**
   * Decide whether a selected intention needs a fresh plan.
   *
   * Inputs: newly selected intention.
   * Output: boolean.
   */
  shouldReplan(newIntention) {
    if (!newIntention) return false;
    const newKey = intentionKey(newIntention);
    if (this.emptyPlanIntentionKey === newKey) return false;
    if (!this.currentIntention) return true;
    if (newKey !== intentionKey(this.currentIntention)) return true;
    return this.currentPlan.length === 0;
  }

  /**
   * Commit to an intention and build its primitive action plan.
   *
   * Inputs: selected intention.
   * Output: none; updates current intention, reservations, and current plan.
   */
  async commitIntention(intention) {
    // Reservations are tied to the current commitment so the teammate avoids
    // chasing the same parcel while this agent is acting on it.
    this.releaseReservation(this.currentIntention);
    this.currentIntention = intention;
    this.reserveForIntention(intention);
    this.currentPlan = await this.planLibrary.buildPlan(intention);
    this.emptyPlanIntentionKey = this.currentPlan.length === 0 ? intentionKey(intention) : null;
    // A mission-assist intention that resolves to an empty plan (for example a
    // strategy-only task with no movement) is finished immediately: free the
    // teammate slot so the agent can resume normal parcel behavior instead of
    // looping on the same task every tick.
    if (intention?.type === "assist_mission" && this.currentPlan.length === 0) {
      this.coordinator?.completeTask?.(this.agentName);
      this.currentIntention = null;
      // Clear the empty-plan guard too: without this, a later assist task of the
      // same type (same intention key) would be blocked from replanning forever.
      this.emptyPlanIntentionKey = null;
    }
    this.logger.info?.("intention_selected", {
      intention,
      planLength: this.currentPlan.length,
    });
  }

  /**
   * Execute one action from the current plan.
   *
   * Inputs: none.
   * Output: none; updates beliefs/reservations and clears invalid plans.
   * Purpose: one-step execution keeps the agent reactive to new percepts between
   * moves instead of blindly executing a long stale path.
   */
  async executeOneStep() {
    if (!this.currentIntention || this.currentPlan.length === 0) return;
    // Refresh the parcel reservation while still walking toward it. Reservations
    // have a bounded TTL; a long pickup walk would otherwise let it expire so the
    // teammate could claim the same parcel. reserve() is an idempotent overwrite.
    this.reserveForIntention(this.currentIntention);
    const result = await executePlanStep({ plan: this.currentPlan, actions: this.actions });
    this.logger.debug?.("action_executed", result);

    // A failed move usually means another agent or a new constraint invalidated
    // the plan; clearing the plan forces replanning on the next tick.
    if (!result.ok) {
      if (result.action?.type === "move") this.beliefs.markMoveBlocked(result.action.direction);
      this.logger.warn?.("plan_step_failed", result);
      this.releaseReservation(this.currentIntention);
      this.currentPlan = [];
      this.currentIntention = null;
      this.emptyPlanIntentionKey = null;
      return;
    }

    if (result.action?.type === "pickup") {
      this.beliefs.markParcelsPickedUp(result.parcels);
    }
    if (result.action?.type === "putdown") {
      this.beliefs.markParcelsPutdown(result.dropped);
    }

    if (result.done && this.currentIntention?.type === "explore") {
      this.beliefs.markVisited(this.currentIntention.target);
    }

    if (result.action?.type === "putdown" || result.done) {
      this.releaseReservation(this.currentIntention);
      // Reporting completion of an assist mission frees the teammate task so the
      // coordinator does not keep re-issuing it (which would brick the agent).
      if (this.currentIntention?.type === "assist_mission") {
        this.coordinator?.completeTask?.(this.agentName);
      }
      this.currentIntention = null;
      this.emptyPlanIntentionKey = null;
    }
  }

  reserveForIntention(intention) {
    if (intention?.type !== "pickup_parcel") return;
    this.coordinator?.reserveParcel?.(intention.parcelId, this.agentName, "bdi_intention");
    this.beliefs.reservations.reserve({
      resourceType: "parcel",
      resourceId: intention.parcelId,
      reservedBy: this.agentName,
      reason: "bdi_intention",
    });
  }

  releaseReservation(intention) {
    if (intention?.type !== "pickup_parcel") return;
    this.beliefs.reservations.release("parcel", intention.parcelId, this.agentName);
  }
}
