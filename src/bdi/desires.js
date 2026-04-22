// BDI option/desire generation. It turns current beliefs into candidate goals
// such as deliver, pick a parcel, assist a mission, or explore.
import { scoreDeliverCarried, scoreParcel } from "../world/scoring.js";

/**
 * Rank all desires currently available to the BDI agent.
 *
 * Inputs: belief base, optional coordinator, and agent name.
 * Output: finite-utility options sorted descending.
 * Purpose: merge mission assists, delivery, parcel pickup, and exploration into
 * one comparable utility list for intention revision.
 */
export const generateOptions = ({ beliefs, coordinator, agentName = beliefs.agentName }) => {
  const options = [];
  const carried = beliefs.carriedCount();
  const exactStack = beliefs.strategy.stackExactSize;

  const missionTask = coordinator?.getTaskFor?.(agentName);
  if (missionTask) {
    options.push({ type: "assist_mission", task: missionTask, utility: missionTask.utility ?? 999 });
  }

  if (carried > 0) {
    const deliverUtility = scoreDeliverCarried(beliefs);
    const shouldWaitForStack = exactStack && carried < exactStack && beliefs.getAvailableParcels().length > 0;
    options.push({
      type: "deliver_carried",
      utility: shouldWaitForStack ? deliverUtility - 25 : deliverUtility,
    });
  }

  for (const parcel of beliefs.getAvailableParcels()) {
    options.push({
      type: "pickup_parcel",
      parcelId: parcel.id,
      utility: scoreParcel(parcel, beliefs),
    });
  }

  // Explore when there is nothing to do, OR when nothing is actually worth doing
  // (no option has positive utility). The latter covers the case where the agent
  // is carrying a parcel whose delivery has decayed to <= 0 value: without a
  // positive-utility fallback it would keep committing to a zero-point delivery.
  const hasPositiveOption = options.some((option) => Number.isFinite(option.utility) && option.utility > 0);
  if (!hasPositiveOption) {
    const target = beliefs.bestExplorationTarget();
    if (target) options.push({ type: "explore", target, utility: 1 });
  }

  return options
    .filter((option) => Number.isFinite(option.utility))
    .sort((a, b) => b.utility - a.utility);
};
