// BDI intention revision. It decides whether to keep the current commitment
// or switch to a better/valid new option.
import { scoreDeliverCarried, scoreParcel } from "../world/scoring.js";

/**
 * Select the next intention using validity checks and hysteresis.
 *
 * Inputs: current intention, sorted options, belief base, optional hysteresis.
 * Output: intention to pursue or `null`.
 * Purpose: switch immediately when the old intention is invalid, but require a
 * meaningful utility gain before abandoning a still-valid commitment.
 */
export const reviseIntentions = ({ currentIntention, options, beliefs, hysteresis = 10 }) => {
  const best = options[0] ?? null;
  if (!best) return null;
  if (!currentIntention) return best;
  if (!isStillValid(currentIntention, beliefs)) return best;

  const currentUtility = estimateIntentionUtility(currentIntention, beliefs);
  if (best.utility > currentUtility + hysteresis) return best;
  return currentIntention;
};

/**
 * Test whether an existing intention can still be pursued.
 *
 * Inputs: intention and current beliefs.
 * Output: boolean.
 */
export const isStillValid = (intention, beliefs) => {
  if (!intention) return false;
  if (intention.type === "deliver_carried") {
    // A delivery stays valid only while it still banks positive net value. Once
    // reward decay pushes the best-drop net value to <= 0, the delivery becomes
    // invalid so reviseIntentions switches to a better option (a fresh pickup or
    // exploration) instead of walking to the drop tile for zero points. The
    // parcel is kept in hand and delivered later if a drop becomes worthwhile.
    return beliefs.carriedCount() > 0 && beliefs.deliverCarriedNetValue() > 0;
  }
  if (intention.type === "pickup_parcel") {
    const parcel = beliefs.parcels.get(intention.parcelId);
    return Boolean(parcel && !parcel.carriedBy && parcel.confidence > 0.2);
  }
  if (intention.type === "explore") {
    const target = intention.target;
    return Boolean(target && beliefs.isTileWalkable(target.x, target.y));
  }
  if (intention.type === "assist_mission") return Boolean(intention.task);
  return false;
};

/**
 * Re-score an existing intention against the latest belief state.
 *
 * Inputs: intention and current beliefs.
 * Output: numeric utility, or `-Infinity` for unsupported/invalid cases.
 */
export const estimateIntentionUtility = (intention, beliefs) => {
  if (!intention) return -Infinity;
  if (intention.type === "deliver_carried") return scoreDeliverCarried(beliefs);
  if (intention.type === "pickup_parcel") return scoreParcel(beliefs.parcels.get(intention.parcelId), beliefs);
  if (intention.type === "explore") return 1;
  if (intention.type === "assist_mission") return intention.utility ?? intention.task?.utility ?? 999;
  return -Infinity;
};

/**
 * Produce a stable identity for an intention.
 *
 * Inputs: intention.
 * Output: string key.
 * Purpose: detects whether a selected desire is really a new commitment.
 */
export const intentionKey = (intention) => {
  if (!intention) return "none";
  if (intention.type === "pickup_parcel") return `pickup:${intention.parcelId}`;
  if (intention.type === "explore") return `explore:${intention.target?.x},${intention.target?.y}`;
  if (intention.type === "assist_mission") return `assist:${intention.task?.id ?? intention.task?.type ?? "task"}`;
  return intention.type;
};
