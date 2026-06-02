// Unit tests for belief revision, BDI option generation, intention revision,
// and fallback plan construction.
import test from "node:test";
import assert from "node:assert/strict";
import { BeliefBase } from "../world/beliefBase.js";
import { generateOptions } from "../bdi/desires.js";
import { reviseIntentions, isStillValid } from "../bdi/intentions.js";
import { scoreParcel } from "../world/scoring.js";
import { BDIAgent } from "../bdi/bdiAgent.js";
import { PlanLibrary } from "../bdi/planLibrary.js";
import { LlmAgent } from "../llm/llmAgent.js";

test("belief revision normalizes self, indexes map, and decays unseen visible parcels", () => {
  const beliefs = makeBeliefs();
  beliefs.updateMe({ id: "me", name: "BDI", x: 0.4, y: 0.6, score: 0 });
  assert.deepEqual({ x: beliefs.me.x, y: beliefs.me.y }, { x: 0, y: 1 });
  assert.equal(beliefs.map.deliveryTiles.length, 1);
  assert.equal(beliefs.map.spawnTiles.length, 1);

  beliefs.updateParcels([{ id: "p1", x: 1, y: 1, reward: 10, carriedBy: null }]);
  beliefs.updateVisiblePositions([{ x: 1, y: 1 }]);
  beliefs.updateParcels([]);
  assert.equal(beliefs.parcels.get("p1").confidence, 0.5);
});

test("successful pickup and delivery update carried parcel beliefs", () => {
  const beliefs = makeBeliefs();
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 1, score: 0 });
  beliefs.updateParcels([{ id: "p1", x: 0, y: 1, reward: 20, carriedBy: null }]);

  beliefs.markParcelsPickedUp([{ id: "p1" }]);
  assert.equal(beliefs.carriedCount(), 1);
  assert.equal(beliefs.parcels.get("p1").carriedBy, "me");

  beliefs.updateMe({ id: "me", name: "BDI", x: 2, y: 1, score: 20 });
  beliefs.markParcelsPutdown([{ id: "p1" }]);
  assert.equal(beliefs.carriedCount(), 0);
  assert.equal(beliefs.parcels.has("p1"), false);
});

test("BDI options prefer parcel pickup, then revise when parcel disappears", () => {
  const beliefs = makeBeliefs();
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 0, score: 0 });
  beliefs.updateParcels([{ id: "p1", x: 0, y: 1, reward: 20, carriedBy: null }]);

  const options = generateOptions({ beliefs });
  assert.equal(options[0].type, "pickup_parcel");

  const current = options[0];
  beliefs.updateParcels([{ id: "p1", x: 0, y: 1, reward: 20, carriedBy: "other" }]);
  const revised = reviseIntentions({
    currentIntention: current,
    options: [{ type: "explore", target: { x: 1, y: 0 }, utility: 1 }],
    beliefs,
  });
  assert.equal(revised.type, "explore");
});

test("plan library builds pickup and delivery fallback plan", async () => {
  const beliefs = makeBeliefs();
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 0, score: 0 });
  beliefs.updateParcels([{ id: "p1", x: 0, y: 1, reward: 20, carriedBy: null }]);
  const library = new PlanLibrary({ beliefs, planner: { mode: "disabled" } });
  const plan = await library.planPickupThenMaybeDeliver("p1");
  assert.deepEqual(plan, [
    { type: "move", direction: "up" },
    { type: "pickup", parcelId: "p1" },
    { type: "move", direction: "right" },
    { type: "move", direction: "right" },
    { type: "putdown" },
  ]);
});

test("BDI does not repeatedly recommit the same empty exploration plan", async () => {
  const beliefs = makeBeliefs();
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 1, score: 0 });
  const agent = new BDIAgent({
    actions: {},
    beliefs,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    loopMs: 1,
  });

  await agent.commitIntention({ type: "explore", target: { x: 0, y: 1 }, utility: 1 });
  assert.equal(agent.currentPlan.length, 0);
  assert.equal(agent.shouldReplan({ type: "explore", target: { x: 0, y: 1 }, utility: 1 }), false);
  assert.equal(agent.shouldReplan({ type: "pickup_parcel", parcelId: "p-new", utility: 5 }), true);
});

test("exploration target avoids the current tile when another tile is reachable", () => {
  const beliefs = makeBeliefs();
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 1, score: 0 });

  const target = beliefs.bestExplorationTarget();

  assert.notDeepEqual({ x: target.x, y: target.y }, { x: 0, y: 1 });
  assert.equal(Number.isFinite(beliefs.distance(beliefs.me, target)), true);
});

test("BDI clears completed exploration intentions", async () => {
  const beliefs = makeBeliefs();
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 0, score: 0 });
  const agent = new BDIAgent({
    actions: { move: async () => ({ ok: true }) },
    beliefs,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    loopMs: 1,
  });

  await agent.commitIntention({ type: "explore", target: { x: 0, y: 1 }, utility: 1 });
  await agent.executeOneStep();

  assert.equal(agent.currentIntention, null);
  assert.equal(agent.emptyPlanIntentionKey, null);
  assert.equal(beliefs.exploration.lastVisitedByTile.has("0,1"), true);
});

test("LLM fallback delegates parcel behavior to the shared BDI loop (learns a blocked move)", async () => {
  const beliefs = makeBeliefs();
  beliefs.updateMe({ id: "me", name: "LLM", x: 0, y: 0, score: 0 });
  const agent = new LlmAgent({
    actions: { move: async () => ({ ok: false, reason: "blocked" }) },
    beliefs,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    loopMs: 1,
  });

  await agent.tick();

  // With no mission, Agent B runs the shared BDI parcel loop: a failed explore move
  // marks the target tile transiently blocked, and (seeing it) observed.
  assert.equal(beliefs.blockedTileKeys().has("0,1"), true);
  assert.equal(agent.parcelBrain.currentIntention, null);
});

test("plan library routes around transiently blocked move targets", async () => {
  const beliefs = new BeliefBase({ agentName: "BDI" });
  beliefs.updateMap(3, 3, [
    { x: 0, y: 0, type: "3" },
    { x: 1, y: 0, type: "3" },
    { x: 2, y: 0, type: "3" },
    { x: 0, y: 1, type: "3" },
    { x: 1, y: 1, type: "3" },
    { x: 2, y: 1, type: "3" },
    { x: 0, y: 2, type: "3" },
    { x: 1, y: 2, type: "1" },
    { x: 2, y: 2, type: "2" },
  ]);
  beliefs.updateMe({ id: "me", name: "BDI", x: 1, y: 0, score: 0 });
  beliefs.markMoveBlocked("up");
  const library = new PlanLibrary({ beliefs, planner: { mode: "disabled" } });

  const plan = await library.planGoTo({ x: 1, y: 2 });

  assert.deepEqual(plan, [
    { type: "move", direction: "right" },
    { type: "move", direction: "up" },
    { type: "move", direction: "up" },
    { type: "move", direction: "left" },
  ]);
});

test("pickup scoring prefers a cluster of parcels over an isolated equal-reward parcel", () => {
  const beliefs = new BeliefBase({ agentName: "BDI" });
  // 6x2 grid, delivery at (5,0). Three parcels cluster near the agent's corner;
  // one isolated parcel of equal reward sits alone by the far side.
  beliefs.updateMap(6, 2, [
    { x: 0, y: 0, type: "3" }, { x: 1, y: 0, type: "3" }, { x: 2, y: 0, type: "3" },
    { x: 3, y: 0, type: "3" }, { x: 4, y: 0, type: "3" }, { x: 5, y: 0, type: "2" },
    { x: 0, y: 1, type: "3" }, { x: 1, y: 1, type: "3" }, { x: 2, y: 1, type: "3" },
    { x: 3, y: 1, type: "3" }, { x: 4, y: 1, type: "3" }, { x: 5, y: 1, type: "3" },
  ]);
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 0, score: 0 });
  beliefs.updateParcels([
    { id: "c1", x: 1, y: 0, reward: 10, carriedBy: null },
    { id: "c2", x: 1, y: 1, reward: 10, carriedBy: null },
    { id: "c3", x: 2, y: 1, reward: 10, carriedBy: null },
    { id: "iso", x: 5, y: 1, reward: 10, carriedBy: null },
  ]);

  const c1 = beliefs.parcels.get("c1");
  const iso = beliefs.parcels.get("iso");
  // Chaining the cluster is worth more than the cluster head alone...
  assert.equal(beliefs.bestPickupChainValue(c1) > beliefs.bestPickupChainValue(c1, { maxChain: 1 }), true);
  // ...and the clustered head scores higher than the isolated parcel.
  assert.equal(scoreParcel(c1, beliefs) > scoreParcel(iso, beliefs), true);

  // The chain lookahead is bounded by maxPickupChain.
  const capped = new BeliefBase({ agentName: "BDI", maxPickupChain: 2 });
  capped.updateMap(6, 2, [...beliefs.map.tilesByKey.values()]);
  capped.updateMe({ id: "me", name: "BDI", x: 0, y: 0, score: 0 });
  capped.updateParcels([...beliefs.parcels.values()].map((p) => ({ ...p, carriedBy: null })));
  assert.equal(capped.maxPickupChain, 2);
});

test("a delivery whose net value has decayed to zero is abandoned for exploration", () => {
  const beliefs = new BeliefBase({ agentName: "BDI" });
  // 6x1 corridor, delivery at (0,0). Agent carries a low-reward parcel far away.
  beliefs.updateMap(6, 1, [
    { x: 0, y: 0, type: "2" }, { x: 1, y: 0, type: "3" }, { x: 2, y: 0, type: "3" },
    { x: 3, y: 0, type: "3" }, { x: 4, y: 0, type: "3" }, { x: 5, y: 0, type: "3" },
  ]);
  beliefs.updateMe({ id: "me", name: "BDI", x: 5, y: 0, score: 0 });
  beliefs.updateParcels([{ id: "low", x: 5, y: 0, reward: 3, carriedBy: null }]);
  beliefs.markParcelsPickedUp([{ id: "low" }]);

  // Reward 3, drop is 5 steps away → net value is negative.
  assert.equal(beliefs.deliverCarriedNetValue() <= 0, true);
  assert.equal(isStillValid({ type: "deliver_carried" }, beliefs), false);

  // With no worthwhile delivery and no other parcels, the agent explores instead
  // of committing to a zero-point delivery (the parcel stays carried).
  const options = generateOptions({ beliefs });
  assert.equal(options.some((o) => o.type === "explore"), true);
  assert.equal(beliefs.carriedCount(), 1);
});

test("a high-reward carried parcel near a delivery tile stays a valid delivery", () => {
  const beliefs = new BeliefBase({ agentName: "BDI" });
  beliefs.updateMap(6, 1, [
    { x: 0, y: 0, type: "2" }, { x: 1, y: 0, type: "3" }, { x: 2, y: 0, type: "3" },
    { x: 3, y: 0, type: "3" }, { x: 4, y: 0, type: "3" }, { x: 5, y: 0, type: "3" },
  ]);
  beliefs.updateMe({ id: "me", name: "BDI", x: 1, y: 0, score: 0 });
  beliefs.updateParcels([{ id: "hi", x: 1, y: 0, reward: 50, carriedBy: null }]);
  beliefs.markParcelsPickedUp([{ id: "hi" }]);

  // Reward 50, drop is 1 step away → strongly positive net value.
  assert.equal(beliefs.deliverCarriedNetValue() > 0, true);
  assert.equal(isStillValid({ type: "deliver_carried" }, beliefs), true);
});

test("carried-parcel decay is charged per parcel (a heavy load rejects a detour)", () => {
  const beliefs = new BeliefBase({ agentName: "BDI" });
  beliefs.updateMap(8, 1, [
    { x: 0, y: 0, type: "2" }, { x: 1, y: 0, type: "3" }, { x: 2, y: 0, type: "3" }, { x: 3, y: 0, type: "3" },
    { x: 4, y: 0, type: "3" }, { x: 5, y: 0, type: "3" }, { x: 6, y: 0, type: "3" }, { x: 7, y: 0, type: "3" },
  ]);
  beliefs.updateMe({ id: "me", name: "BDI", x: 1, y: 0, score: 0 });
  const carried = [];
  for (let i = 0; i < 10; i++) carried.push({ id: `c${i}`, x: 1, y: 0, reward: 5, carriedBy: null });
  beliefs.updateParcels([...carried, { id: "B", x: 4, y: 0, reward: 8, carriedBy: null }]);
  beliefs.markParcelsPickedUp(carried.map((p) => ({ id: p.id })));

  // Carrying 10 parcels (50 total), the drop is 1 step away: net = 50 - 10*1 = 40.
  assert.equal(beliefs.deliverCarriedNetValue(), 40);
  // Detouring 3 steps for B drags all 10 carried parcels farther, so the chain is
  // worth far less than delivering now — the per-parcel decay makes a heavy load
  // unwilling to detour.
  assert.equal(beliefs.deliverCarriedNetValue() > beliefs.bestPickupChainValue(beliefs.parcels.get("B")), true);

  // The same B is attractive when the hands are empty (only B's own decay applies).
  const light = new BeliefBase({ agentName: "BDI" });
  light.updateMap(8, 1, [...beliefs.map.tilesByKey.values()]);
  light.updateMe({ id: "me", name: "BDI", x: 1, y: 0, score: 0 });
  light.updateParcels([{ id: "B", x: 4, y: 0, reward: 8, carriedBy: null }]);
  assert.equal(light.bestPickupChainValue(light.parcels.get("B")) > 0, true);
});

test("distance memo reverts when a transient block expires", () => {
  let clock = 1000;
  const beliefs = new BeliefBase({ agentName: "BDI", now: () => clock });
  beliefs.updateMap(3, 2, [
    { x: 0, y: 0, type: "3" }, { x: 1, y: 0, type: "3" }, { x: 2, y: 0, type: "3" },
    { x: 0, y: 1, type: "3" }, { x: 1, y: 1, type: "3" }, { x: 2, y: 1, type: "3" },
  ]);
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 0, score: 0 });

  assert.equal(beliefs.distance({ x: 0, y: 0 }, { x: 2, y: 0 }), 2);
  beliefs.markMoveBlocked("right"); // blocks (1,0) → forces the (y=1) detour
  assert.equal(beliefs.distance({ x: 0, y: 0 }, { x: 2, y: 0 }), 4);
  clock += 3000; // past the 2.5s transient-block TTL
  // The cached "4" must not survive: pruning on read invalidates the memo.
  assert.equal(beliefs.distance({ x: 0, y: 0 }, { x: 2, y: 0 }), 2);
});

test("exploration heads to unseen tiles, not tiles already in view", () => {
  let clock = 100000;
  const beliefs = new BeliefBase({ agentName: "BDI", now: () => clock });
  const tiles = [];
  for (let x = 0; x < 11; x++) for (let y = 0; y < 11; y++) tiles.push({ x, y, type: x === 0 && y === 0 ? "2" : "1" });
  beliefs.updateMap(11, 11, tiles);
  beliefs.updateMe({ id: "me", name: "BDI", x: 5, y: 5, score: 0 });

  // The agent currently sees a 3x3 window around itself. Those tiles are observed,
  // so the exploration target must lie OUTSIDE the visible set (reveal the unseen).
  const visible = [];
  for (let x = 4; x <= 6; x++) for (let y = 4; y <= 6; y++) visible.push({ x, y });
  beliefs.updateVisiblePositions(visible);

  const target = beliefs.bestExplorationTarget();
  assert.notEqual(target, null);
  assert.equal(beliefs.visibleTiles.has(`${target.x},${target.y}`), false);
});

test("exploration commits to a multi-step frontier instead of crawling tile-by-tile", () => {
  let clock = 100000;
  const beliefs = new BeliefBase({ agentName: "BDI", now: () => clock });
  const tiles = [];
  for (let x = 0; x < 9; x++) for (let y = 0; y < 9; y++) tiles.push({ x, y, type: x === 0 && y === 0 ? "2" : "1" });
  beliefs.updateMap(9, 9, tiles);
  beliefs.updateMe({ id: "me", name: "BDI", x: 4, y: 4, score: 0 });

  // From the centre of an all-fresh map the chosen target should be a real journey
  // (a far frontier tile), not an adjacent tile — that is what stops the 1-step
  // lawn-mower loop over the spawn strip.
  const target = beliefs.bestExplorationTarget();
  assert.notEqual(target, null);
  const path = beliefs.pathTo(target) ?? [];
  assert.equal(path.length >= 2, true);
});

const makeBeliefs = () => {
  const beliefs = new BeliefBase({ agentName: "BDI" });
  beliefs.updateMap(3, 2, [
    { x: 0, y: 0, type: "3" },
    { x: 1, y: 0, type: "3" },
    { x: 2, y: 0, type: "3" },
    { x: 0, y: 1, type: "1" },
    { x: 1, y: 1, type: "3" },
    { x: 2, y: 1, type: "2" },
  ]);
  return beliefs;
};
