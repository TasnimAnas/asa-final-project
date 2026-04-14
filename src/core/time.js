// Small time helper used by loops and action retries.
// (Date.now() is used directly where a timestamp is needed; this module only
// exists to share the sleep promise across agents and tools.)
export const sleep = (ms) => {
  return new Promise((resolve) => setTimeout(resolve, ms));
};
