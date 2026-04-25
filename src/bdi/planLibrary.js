// Reusable BDI plan library. It turns intentions into primitive Deliveroo
// actions and tries PDDL first for pickup-delivery plans when configured.
import { executePrimitiveAction } from "../deliveroo/actions.js";
import { buildDeliverooDomain } from "../pddl/domainBuilder.js";
import { buildProblem } from "../pddl/problemBuilder.js";
import { pddlPlanToPrimitiveActions } from "../pddl/pddlToActions.js";
import { bfsPathWithDynamicFallback } from "../world/pathfinding.js";
import { tileKey } from "../world/mapGraph.js";
import { shouldDeliverNow } from "./strategies.js";

export class PlanLibrary {
  /**
   * Create a reusable intention-to-actions planner.
   *
   * Inputs: belief base, optional PDDL planner, and logger.
   * Output: `PlanLibrary` instance.
   */
  constructor({ beliefs, planner, logger } = {}) {
    this.beliefs = beliefs;
    this.planner = planner;
    this.logger = logger;
  }

  /**
   * Build a primitive action list for one intention.
   *
   * Inputs: intention object.
   * Output: array of primitive actions.
   */
  async buildPlan(intention) {
    if (!intention) return [];
    switch (intention.type) {
      case "pickup_parcel":
        return this.planPickupThenMaybeDeliver(intention.parcelId);
      case "deliver_carried":
        return this.planDeliverCarried();
      case "explore":
        return this.planGoTo(intention.target);
      case "assist_mission":
        return this.planMissionAssist(intention.task);
      default:
        return [];
    }
  }

  /**
   * Plan movement to a parcel, pickup, and optional delivery.
   *
   * Inputs: target parcel id.
   * Output: primitive action array.
   * Purpose: respects exact-stack strategy, tries PDDL for full
   * pickup-delivery plans, and falls back to BFS when needed.
   */
  async planPickupThenMaybeDeliver(parcelId) {
    const parcel = this.beliefs.parcels.get(parcelId);
    if (!parcel) return [];

    const virtualCarriedCount = this.beliefs.carriedCount() + 1;
    const exactStack = this.beliefs.strategy.stackExactSize;
    // Level 2 stack missions can delay delivery until the required count is met.
    const shouldDeliver = !exactStack || virtualCarriedCount >= exactStack || shouldDeliverNow(this.beliefs);

    const pickupActions = [...this.#movesFromTo(this.beliefs.me, parcel), { type: "pickup", parcelId }];
    if (!shouldDeliver) return pickupActions;

    // PDDL is the preferred low-level planner for the full pickup+deliver plan
    // when configured. If it cannot solve quickly or is disabled, fall back to BFS.
    const pddlPlan = await this.#tryPddlPickupDelivery(parcelId);
    if (pddlPlan.length > 0) return pddlPlan;

    const delivery = this.beliefs.bestDeliveryTile(parcel, Number(parcel.reward ?? 0));
    if (!delivery) return pickupActions;
    return [...pickupActions, ...this.#movesFromTo(parcel, delivery), { type: "putdown" }];
  }

  /**
   * Plan delivery for currently carried parcels.
   *
   * Inputs: none.
   * Output: primitive action array ending in `putdown`, or `[]` when delivery
   * should be delayed by strategy/scoring.
   */
  async planDeliverCarried() {
    // Respect active stack missions: do not deliver until the required stack
    // size is reached (or no more parcels can be collected).
    if (!shouldDeliverNow(this.beliefs)) return [];
    const delivery = this.beliefs.bestDeliveryTile(this.beliefs.me, this.beliefs.carriedReward());
    if (!delivery) return [];
    return [...this.#movesFromTo(this.beliefs.me, delivery), { type: "putdown" }];
  }

  /**
   * Plan a BFS path to a coordinate.
   *
   * Inputs: target coordinate.
   * Output: primitive move-action array.
   */
  async planGoTo(target) {
    if (!target) return [];
    return this.#movesFromTo(this.beliefs.me, target);
  }

  /**
   * Convert a teammate mission task into primitive actions.
   *
   * Inputs: task from the coordinator.
   * Output: primitive action array.
   */
  async planMissionAssist(task) {
    if (!task) return [];
    if (task.type === "goto") {
      return [...this.#movesFromTo(this.beliefs.me, task.target), { type: "wait", ms: task.waitMs ?? 500 }];
    }
    if (task.type === "pickup_parcel") return this.planPickupThenMaybeDeliver(task.parcelId);
    if (task.type === "deliver_carried") return this.planDeliverCarried();
    if (task.type === "wait") return [{ type: "wait", ms: task.ms ?? 500 }];
    // Untyped tasks that still carry a target are treated as a goto+wait so a
    // rendezvous-style mission reaches the meeting area.
    if (task.target) {
      return [...this.#movesFromTo(this.beliefs.me, task.target), { type: "wait", ms: task.waitMs ?? 500 }];
    }
    return [];
  }

  #movesFromTo(start, goal) {
    if (!start || !goal) return [];
    const path = bfsPathWithDynamicFallback({
      graph: this.beliefs.map.graph,
      start: tileKey(start),
      goal: tileKey(goal),
      forbidden: this.beliefs.planningForbiddenTileKeys(),
      occupied: this.beliefs.occupiedTileKeys(),
      crates: this.beliefs.crateTileKeys(),
      pushTargets: this.beliefs.cratePushTargetKeys(),
    });
    return (path ?? []).map((direction) => ({ type: "move", direction }));
  }

  async #tryPddlPickupDelivery(parcelId) {
    if (!this.planner || this.planner.mode === "disabled") return [];
    const parcel = this.beliefs.parcels.get(parcelId);
    if (!parcel || !this.beliefs.me || !this.beliefs.nearestDeliveryTile(parcel)) return [];

    try {
      const domain = buildDeliverooDomain();
      const problem = buildProblem({
        beliefs: this.beliefs,
        agentName: "agent_a",
        parcelId,
        goalType: "deliver_parcel",
        forbiddenTiles: this.beliefs.planningForbiddenTileKeys(),
      });
      const result = await this.planner.plan(domain, problem);
      if (result.ok) {
        this.logger?.info?.("pddl_plan_selected", { steps: result.actions.length });
        return pddlPlanToPrimitiveActions(result.actions);
      }
      this.logger?.warn?.("pddl_fallback_to_bfs", { reason: result.reason });
    } catch (err) {
      this.logger?.warn?.("pddl_fallback_to_bfs", { reason: err.message });
    }
    return [];
  }
}

/**
 * Execute and remove the next action from a mutable plan.
 *
 * Inputs: action array and `ActionAdapter`.
 * Output: action result enriched with `{ action, done }`.
 */
export const executePlanStep = async ({ plan, actions }) => {
  const next = plan.shift();
  if (!next) return { ok: true, done: true };
  const result = await executePrimitiveAction(next, actions);
  return { ...result, action: next, done: plan.length === 0 };
};
