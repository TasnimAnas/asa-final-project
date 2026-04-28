// Builds a STRIPS-compatible PDDL problem from the current Deliveroo beliefs.
// Forbidden tiles are omitted so the planner cannot route through them.
import { entryAllowed, isWalkableType, neighborCoords, tileKey } from "../world/mapGraph.js";

/**
 * Build a STRIPS PDDL problem from the current belief state.
 *
 * Inputs: belief base, agent name, optional parcel id, goal type/target, and
 * forbidden tiles.
 * Output: PDDL problem string.
 * Purpose: expose only current known walkable tiles, directed adjacency,
 * delivery markers, self position, and target parcel facts to the planner.
 */
export const buildProblem = ({
  beliefs,
  agentName = "agent_a",
  parcelId,
  goalType = "deliver_parcel",
  target,
  forbiddenTiles = new Set(),
}) => {
  const forbidden = normalizeForbidden(forbiddenTiles);
  const walkableTiles = beliefs.map.walkableTiles.filter((tile) => !forbidden.has(tileKey(tile)));
  const parcel = parcelId ? beliefs.parcels.get(parcelId) : null;
  const parcelName = parcel ? safeObjectName("parcel", parcel.id) : null;
  const agentObject = safeObjectName("agent", agentName);

  // The agent and the target parcel always sit on a tile. If that tile was
  // filtered out (e.g. it is on a strategy-forbidden cell), re-add it as a
  // walkable object so the (at ...)/(parcel-at ...) facts reference a declared
  // object and the generated PDDL stays valid.
  const ensureTile = (coord) => {
    if (!coord) return;
    const tile = beliefs.map.tilesByKey.get(tileKey(coord));
    if (!tile || !isWalkableType(tile.type)) return;
    if (!walkableTiles.some((existing) => tileKey(existing) === tileKey(tile))) walkableTiles.push(tile);
  };
  ensureTile(beliefs.me);
  if (parcel && !parcel.carriedBy) ensureTile(parcel);

  const tileNames = walkableTiles.map((tile) => tileObjectName(tile));

  const init = [];
  if (beliefs.me) init.push(`    (at ${agentObject} ${tileObjectName(beliefs.me)})`);
  if (parcel && !parcel.carriedBy) init.push(`    (parcel-at ${parcelName} ${tileObjectName(parcel)})`);
  if (parcel && parcel.carriedBy === beliefs.me?.id) init.push(`    (carrying ${agentObject} ${parcelName})`);

  // PDDL state is intentionally small and STRIPS-friendly: known walkable tiles,
  // delivery markers, free tiles, current agent position, and parcel facts.
  for (const tile of walkableTiles) {
    const name = tileObjectName(tile);
    init.push(`    (walkable ${name})`);
    if (String(tile.type) === "2" || tile.delivery) init.push(`    (delivery ${name})`);
    if (tileKey(tile) !== tileKey(beliefs.me ?? {})) init.push(`    (free ${name})`);
  }

  // Adjacency mirrors the (directed) map graph: an edge A -> B exists only when
  // the server would accept a move from A into B, so one-way tiles are honored.
  const walkableByKey = new Map(walkableTiles.map((tile) => [tileKey(tile), tile]));
  for (const tile of walkableTiles) {
    for (const next of neighborCoords(tile)) {
      const neighbor = walkableByKey.get(tileKey(next));
      if (!neighbor || !isWalkableType(neighbor.type)) continue;
      if (!entryAllowed(tile, neighbor)) continue;
      init.push(`    (adjacent ${tileObjectName(tile)} ${tileObjectName(neighbor)})`);
    }
  }

  const objects = [
    `    ${agentObject} - agent`,
    parcelName ? `    ${parcelName} - parcel` : null,
    `    ${tileNames.join(" ")} - tile`,
  ].filter(Boolean);

  return `(define (problem deliveroo-problem)
  (:domain deliveroo)
  (:objects
${objects.join("\n")}
  )
  (:init
${init.join("\n")}
  )
  (:goal
    (and ${buildGoal({ goalType, parcelName, agentObject, target })})
  )
)`;
};

const buildGoal = ({ goalType, parcelName, agentObject, target }) => {
  if (goalType === "go_to" && target) return `(at ${agentObject} ${tileObjectName(target)})`;
  if (parcelName) return `(delivered ${parcelName})`;
  if (target) return `(at ${agentObject} ${tileObjectName(target)})`;
  return `(at ${agentObject} ${tileObjectName({ x: 0, y: 0 })})`;
};

/**
 * Convert a coordinate into a valid PDDL tile object name.
 *
 * Inputs: tile coordinate.
 * Output: string such as `t_3_4` or `t_m1_2`.
 */
export const tileObjectName = (tile) => {
  const x = Number(tile.x) < 0 ? `m${Math.abs(Number(tile.x))}` : Number(tile.x);
  const y = Number(tile.y) < 0 ? `m${Math.abs(Number(tile.y))}` : Number(tile.y);
  return `t_${x}_${y}`;
};

/**
 * Convert arbitrary ids into valid PDDL object names.
 *
 * Inputs: object prefix and raw id/value.
 * Output: lower-case safe object name.
 */
export const safeObjectName = (prefix, value) => {
  return `${prefix}_${String(value).toLowerCase().replace(/[^a-z0-9_]/g, "_")}`;
};

const normalizeForbidden = (forbiddenTiles) => {
  if (forbiddenTiles instanceof Set) return forbiddenTiles;
  return new Set((forbiddenTiles ?? []).map((tile) => (typeof tile === "string" ? tile : tileKey(tile))));
};
