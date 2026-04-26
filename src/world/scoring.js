// Utility functions for ranking BDI options. Higher scores mean the agent
// should prefer that parcel or delivery target. (Exploration-target scoring is
// inlined in BeliefBase.bestExplorationTarget so it can reuse a single BFS.)
/**
 * Score a parcel as the first pickup in a possible pickup chain.
 *
 * Inputs: parcel belief and full belief base.
 * Output: numeric utility or `-Infinity`.
 */
export const scoreParcel = (parcel, beliefs) => {
  const me = beliefs.me;
  if (!me || !parcel) return -Infinity;
  if (beliefs.strategyPenaltyForParcel(parcel) >= 1000) return -Infinity;

  // Score the parcel as the head of the best pickup CHAIN (up to maxPickupChain
  // parcels) rather than in isolation. The chain value credits already-carried
  // reward and picks the delivered-value-maximizing prefix, so when several
  // parcels are clustered the agent prefers grabbing more before delivering. For
  // an empty-handed agent and a single reachable parcel this reduces to the old
  // "reward - (d_to_parcel + d_to_delivery)" behavior.
  const chainValue = beliefs.bestPickupChainValue(parcel);
  if (!Number.isFinite(chainValue)) return -Infinity;

  // Competition risk applies to the immediate (first) parcel we would race for.
  const risk = beliefs.competitionRisk(parcel);
  return chainValue - risk;
};

/**
 * Score the option of delivering currently carried parcels.
 *
 * Inputs: belief base.
 * Output: numeric utility or `-Infinity`.
 */
export const scoreDeliverCarried = (beliefs) => {
  const net = beliefs.deliverCarriedNetValue();
  if (!Number.isFinite(net)) return -Infinity;
  // Apply an active exact-stack reward bonus on top of the base net delivery value.
  const stackBonus = beliefs.strategy.stackExactSize === beliefs.carriedCount()
    ? (beliefs.strategy.stackRewardMultiplier ?? 1)
    : 1;
  return net * stackBonus;
};
