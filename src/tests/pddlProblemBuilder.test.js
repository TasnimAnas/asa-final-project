// Unit tests for PDDL problem generation and symbolic plan translation.
import test from "node:test";
import assert from "node:assert/strict";
import { BeliefBase } from "../world/beliefBase.js";
import { buildProblem } from "../pddl/problemBuilder.js";
import { parsePlanText } from "../pddl/pddlPlanner.js";
import { pddlPlanToPrimitiveActions } from "../pddl/pddlToActions.js";

test("PDDL problem generation excludes forbidden walkable tiles", () => {
  const beliefs = makeBeliefs();
  beliefs.addForbiddenTile({ x: 1, y: 0 }, 50);
  const problem = buildProblem({ beliefs, parcelId: "p1" });

  assert.match(problem, /\(parcel-at parcel_p1 t_2_0\)/);
  assert.doesNotMatch(problem, /\(walkable t_1_0\)/);
  assert.doesNotMatch(problem, /\(adjacent t_0_0 t_1_0\)/);
});

test("PDDL text plans translate to primitive Deliveroo actions", () => {
  const parsed = parsePlanText(`
0: (move agent_a t_0_0 t_0_1)
1: (pickup agent_a parcel_p1 t_0_1)
2: (move agent_a t_0_1 t_1_1)
3: (putdown agent_a parcel_p1 t_1_1)
`);
  assert.deepEqual(pddlPlanToPrimitiveActions(parsed), [
    { type: "move", direction: "up" },
    { type: "pickup" },
    { type: "move", direction: "right" },
    { type: "putdown" },
  ]);
});

test("PDDL text plans accept uppercase tile names from the solver", () => {
  const parsed = parsePlanText(`
0: (MOVE AGENT_A T_0_0 T_0_1)
1: (PICKUP AGENT_A PARCEL_P1 T_0_1)
2: (MOVE AGENT_A T_0_1 T_1_1)
3: (PUTDOWN AGENT_A PARCEL_P1 T_1_1)
`);
  assert.deepEqual(pddlPlanToPrimitiveActions(parsed), [
    { type: "move", direction: "up" },
    { type: "pickup" },
    { type: "move", direction: "right" },
    { type: "putdown" },
  ]);
});

const makeBeliefs = () => {
  const beliefs = new BeliefBase({ agentName: "BDI" });
  beliefs.updateMe({ id: "me", name: "BDI", x: 0, y: 0, score: 0 });
  beliefs.updateMap(3, 2, [
    { x: 0, y: 0, type: "3" },
    { x: 1, y: 0, type: "3" },
    { x: 2, y: 0, type: "1" },
    { x: 0, y: 1, type: "3" },
    { x: 1, y: 1, type: "3" },
    { x: 2, y: 1, type: "2" },
  ]);
  beliefs.updateParcels([{ id: "p1", x: 2, y: 0, reward: 10, carriedBy: null }]);
  return beliefs;
};
