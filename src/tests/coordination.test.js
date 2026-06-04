// Unit tests for the team coordinator, reservation table, and strategy
// propagation between agents.
import test from "node:test";
import assert from "node:assert/strict";
import { Coordinator } from "../coordination/coordinator.js";
import { ReservationTable } from "../coordination/reservationTable.js";
import { BeliefBase } from "../world/beliefBase.js";

test("coordinator propagates strategy updates to all subscribed belief bases", () => {
  const coordinator = new Coordinator();
  const bdiBeliefs = new BeliefBase({ agentName: "BDI" });
  const llmBeliefs = new BeliefBase({ agentName: "LLM" });
  coordinator.registerStrategyListener(bdiBeliefs);
  coordinator.registerStrategyListener(llmBeliefs);

  // A Level 2 rule issued by the LLM agent must reach the BDI agent too.
  coordinator.applyStrategy({ forbiddenTiles: [{ x: 5, y: 5, penalty: 50 }] });

  assert.equal(bdiBeliefs.isTileForbidden(5, 5), true);
  assert.equal(llmBeliefs.isTileForbidden(5, 5), true);
});

test("coordinator routes a strategy_update team message to listeners", () => {
  const coordinator = new Coordinator();
  const beliefs = new BeliefBase({ agentName: "BDI" });
  coordinator.registerStrategyListener(beliefs);

  coordinator.receive({
    type: "strategy_update",
    from: "LLM",
    to: "ALL",
    payload: { stackExactSize: 3, stackRewardMultiplier: 2, missionId: "m1" },
  });

  assert.equal(beliefs.strategy.stackExactSize, 3);
  assert.equal(beliefs.strategy.stackRewardMultiplier, 2);
});

test("assigned tasks are cleared by completeTask so assist missions terminate", () => {
  const coordinator = new Coordinator();
  coordinator.assignTask("BDI", { type: "goto", target: { x: 1, y: 1 } });
  assert.equal(coordinator.getTaskFor("BDI")?.type, "goto");

  assert.equal(coordinator.completeTask("BDI"), true);
  assert.equal(coordinator.getTaskFor("BDI"), null);
  // Completing again returns false (nothing to clear).
  assert.equal(coordinator.completeTask("BDI"), false);
});

test("reservation table excludes self-reservations and respects ownership on release", () => {
  const reservations = new ReservationTable();
  reservations.reserve({ resourceType: "parcel", resourceId: "p1", reservedBy: "BDI", reason: "test" });

  assert.equal(reservations.isReservedByOther("parcel", "p1", "LLM"), true);
  // The agent that holds the reservation is not blocked by it.
  assert.equal(reservations.isReservedByOther("parcel", "p1", "BDI"), false);
  // Only the owner can release.
  reservations.release("parcel", "p1", "LLM");
  assert.equal(reservations.isReservedByOther("parcel", "p1", "LLM"), true);
  reservations.release("parcel", "p1", "BDI");
  assert.equal(reservations.isReservedByOther("parcel", "p1", "LLM"), false);
});
