// Breadth-first search pathfinding over the current walkable map graph.
// BFS is enough for Deliveroo's uniform-cost grid movement.
//
// Crates are pushable obstacles. By default the search routes AROUND crate
// tiles; when `allowPush` is set it may also step onto a crate tile if the
// tile directly beyond it (in the direction of travel) is free, which models
// pushing the crate one cell forward. This is what unlocks the "one-way"
// crate corridors used by some maps.
import { directionBetween, parseTileKey, tileKey } from "./mapGraph.js";

/**
 * Find a shortest direction path on the current map graph.
 *
 * Inputs: graph, start, goal, forbidden/occupied/crate sets, optional push
 * target set, and push permission.
 * Output: direction array, empty array when already at goal, or `null`.
 */
export const bfsPath = ({
  graph,
  start,
  goal,
  forbidden = new Set(),
  occupied = new Set(),
  crates = new Set(),
  pushTargets = null,
  allowPush = false,
}) => {
  const startKey = typeof start === "string" ? start : tileKey(start);
  const goalKey = typeof goal === "string" ? goal : tileKey(goal);
  if (startKey === goalKey) return [];
  if (!graph?.has(startKey) || !graph?.has(goalKey)) return null;

  const queue = [startKey];
  const cameFrom = new Map([[startKey, null]]);

  const canPushThrough = (fromKey, crateKey) => {
    // The crate would be pushed to the tile beyond it, continuing in the same
    // direction. The server only allows this when that tile is a crate channel
    // (`pushTargets`, i.e. type starting with "5") that is currently free.
    const from = parseTileKey(fromKey);
    const crate = parseTileKey(crateKey);
    const beyond = { x: crate.x + (crate.x - from.x), y: crate.y + (crate.y - from.y) };
    const beyondKey = tileKey(beyond);
    if (pushTargets && !pushTargets.has(beyondKey)) return false;
    if (!pushTargets && !graph.has(beyondKey)) return false;
    if (forbidden.has(beyondKey) || occupied.has(beyondKey) || crates.has(beyondKey)) return false;
    return true;
  };

  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    for (const next of graph.get(current) ?? []) {
      if (cameFrom.has(next)) continue;
      if (forbidden.has(next)) continue;
      if (next !== goalKey && occupied.has(next)) continue;
      if (crates.has(next)) {
        // A crate blocks the tile. Route around it unless pushing is allowed
        // and the crate can actually be shoved forward.
        if (!allowPush || !canPushThrough(current, next)) continue;
      }
      cameFrom.set(next, current);
      if (next === goalKey) return reconstructDirections(cameFrom, startKey, goalKey);
      queue.push(next);
    }
  }

  return null;
};

/**
 * Find a path while relaxing dynamic obstacles in a safe preference order.
 *
 * Inputs: same map/path arguments as `bfsPath`.
 * Output: direction array or `null`.
 * Purpose: first avoids agents/crates, then relaxes occupancy, then allows crate
 * pushes only if necessary and legal.
 */
export const bfsPathWithDynamicFallback = ({ graph, start, goal, forbidden = new Set(), occupied = new Set(), crates = new Set(), pushTargets = null }) => {
  // Preference order: avoid crates and other agents, then relax dynamic
  // occupancy, then finally allow pushing crates when nothing else reaches.
  return (
    bfsPath({ graph, start, goal, forbidden, occupied, crates }) ??
    bfsPath({ graph, start, goal, forbidden, occupied: new Set(), crates }) ??
    bfsPath({ graph, start, goal, forbidden, occupied, crates, pushTargets, allowPush: true }) ??
    bfsPath({ graph, start, goal, forbidden, occupied: new Set(), crates, pushTargets, allowPush: true })
  );
};

/**
 * Return the length of a dynamically planned path.
 *
 * Inputs: pathfinding argument object.
 * Output: number of steps or `Infinity`.
 */
export const pathDistance = (args) => {
  const path = bfsPathWithDynamicFallback(args);
  return path ? path.length : Infinity;
};

// Single- or multi-source BFS that returns the graph distance from the source(s)
// to every reachable tile in ONE traversal. Use this instead of calling
// pathDistance once per tile (which re-runs a full BFS each time and stalls the
// agent during exploration on larger maps). `start` seeds a single source;
// `starts` seeds several (e.g. every delivery tile, to get distance-to-nearest-
// delivery for every tile). Crates and forbidden tiles are routed around; with
// `allowPush` the search may also step onto a crate tile when the tile beyond it
// is a free crate channel, mirroring bfsPath's push semantics so tiles gated
// behind a crate stay reachable (the movement planner will then push through).
/**
 * Compute shortest distances from one or many sources in one BFS traversal.
 *
 * Inputs: graph, `start` or `starts`, forbidden/crate sets, optional push data.
 * Output: `Map<tileKey, distance>`.
 */
export const bfsDistances = ({
  graph,
  start,
  starts,
  forbidden = new Set(),
  crates = new Set(),
  pushTargets = null,
  allowPush = false,
}) => {
  const distances = new Map();
  const queue = [];
  const seed = (origin) => {
    const key = typeof origin === "string" ? origin : tileKey(origin);
    if (graph?.has(key) && !forbidden.has(key) && !distances.has(key)) {
      distances.set(key, 0);
      queue.push(key);
    }
  };
  if (start != null) seed(start);
  for (const origin of starts ?? []) seed(origin);

  const canPushThrough = (fromKey, crateKey) => {
    const from = parseTileKey(fromKey);
    const crate = parseTileKey(crateKey);
    const beyond = { x: crate.x + (crate.x - from.x), y: crate.y + (crate.y - from.y) };
    const beyondKey = tileKey(beyond);
    if (pushTargets && !pushTargets.has(beyondKey)) return false;
    if (!pushTargets && !graph.has(beyondKey)) return false;
    if (forbidden.has(beyondKey) || crates.has(beyondKey)) return false;
    return true;
  };

  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    const distance = distances.get(current);
    for (const next of graph.get(current) ?? []) {
      if (distances.has(next)) continue;
      if (forbidden.has(next)) continue;
      if (crates.has(next)) {
        // A crate blocks the tile; route around it unless pushing is allowed and
        // the crate can actually be shoved onto a free channel beyond it.
        if (!allowPush || !canPushThrough(current, next)) continue;
      }
      distances.set(next, distance + 1);
      queue.push(next);
    }
  }
  return distances;
};

const reconstructDirections = (cameFrom, startKey, goalKey) => {
  const keys = [];
  let current = goalKey;
  while (current && current !== startKey) {
    keys.push(current);
    current = cameFrom.get(current);
  }
  keys.push(startKey);
  keys.reverse();

  const directions = [];
  for (let i = 0; i < keys.length - 1; i++) {
    directions.push(directionBetween(parseTileKey(keys[i]), parseTileKey(keys[i + 1])));
  }
  return directions;
};
