// Small belief-revision helpers: normalize positions, infer movement direction,
// and decay confidence for stale percepts.
export const inferMove = (previous, next) => {
  if (!previous || !next) return "none";
  if (next.x === previous.x + 1 && next.y === previous.y) return "right";
  if (next.x === previous.x - 1 && next.y === previous.y) return "left";
  if (next.x === previous.x && next.y === previous.y + 1) return "up";
  if (next.x === previous.x && next.y === previous.y - 1) return "down";
  return "none";
};

export const decayConfidence = (confidence, amount) => {
  const value = Number(confidence) - Number(amount);
  // A non-numeric confidence would otherwise become NaN, which compares false to
  // both the removal (<= 0) and availability (> 0.2) thresholds. Coerce to 0.
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Number(value.toFixed(3)));
};

export const normalizePoint = (entity) => {
  return { ...entity, x: Math.round(entity.x), y: Math.round(entity.y) };
};
