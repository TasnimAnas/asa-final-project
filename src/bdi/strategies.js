// Strategy helpers used when persistent missions change normal parcel behavior.
export const shouldDeliverNow = (beliefs) => {
  const exactStack = beliefs.strategy.stackExactSize;
  if (!exactStack) return beliefs.carriedCount() > 0;
  if (beliefs.carriedCount() >= exactStack) return true;
  return beliefs.getAvailableParcels().length === 0;
};
