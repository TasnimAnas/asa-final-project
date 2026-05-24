// Builds a tiny synthetic Deliveroo planning problem and translates a sample PDDL plan.
// This is a local smoke test for the PDDL generation/translation pipeline.
import { BeliefBase } from "../src/world/beliefBase.js";
import { buildDeliverooDomain } from "../src/pddl/domainBuilder.js";
import { buildProblem } from "../src/pddl/problemBuilder.js";
import { parsePlanText } from "../src/pddl/pddlPlanner.js";
import { pddlPlanToPrimitiveActions } from "../src/pddl/pddlToActions.js";

const beliefs = new BeliefBase({ agentName: "BDI" });
beliefs.updateMe({ id: "agent", name: "BDI_Agent", x: 1, y: 1, score: 0 });
beliefs.updateMap(3, 3, [
  { x: 0, y: 0, type: "3" },
  { x: 1, y: 0, type: "3" },
  { x: 2, y: 0, type: "3" },
  { x: 0, y: 1, type: "3" },
  { x: 1, y: 1, type: "3" },
  { x: 2, y: 1, type: "3" },
  { x: 0, y: 2, type: "2" },
  { x: 1, y: 2, type: "3" },
  { x: 2, y: 2, type: "1" },
]);
beliefs.updateParcels([{ id: "p1", x: 2, y: 2, reward: 10, carriedBy: null }]);

const domain = buildDeliverooDomain();
const problem = buildProblem({ beliefs, parcelId: "p1" });
const samplePlan = parsePlanText(`
0: (move agent_agent_a t_1_1 t_1_2)
1: (move agent_agent_a t_1_2 t_2_2)
2: (pickup agent_agent_a parcel_p1 t_2_2)
3: (move agent_agent_a t_2_2 t_1_2)
4: (move agent_agent_a t_1_2 t_0_2)
5: (putdown agent_agent_a parcel_p1 t_0_2)
`);

console.log("DOMAIN\n", domain);
console.log("PROBLEM\n", problem);
console.log("PRIMITIVE ACTIONS\n", pddlPlanToPrimitiveActions(samplePlan));
