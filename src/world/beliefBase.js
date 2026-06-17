// Central world model for both agents. It stores direct percepts, remembered
// entities, derived map structures, strategy constraints, and reservations.
import { ReservationTable } from "../coordination/reservationTable.js";
import { buildMapModel, isWalkableType, manhattanDistance, tileKey } from "./mapGraph.js";
import { bfsDistances, bfsPathWithDynamicFallback, pathDistance } from "./pathfinding.js";
import { decayConfidence, inferMove, normalizePoint } from "./beliefRevision.js";

export class BeliefBase {
  /**
   * Create the mutable world model for one agent.
   *
   * Inputs: agent name, shared reservation table, clock function, and maximum
   * pickup-chain lookahead length.
   * Output: `BeliefBase` instance.
   * Purpose: store self/map/parcel/agent/crate beliefs, strategy constraints,
   * exploration memory, and cached graph distances used by decision making.
   */
  constructor({ agentName, reservationTable = new ReservationTable(), now = () => Date.now(), maxPickupChain = 3 } = {}) {
    this.agentName = agentName;
    this.now = now;
    // Upper bound on how many parcels the pickup-chain lookahead evaluates.
    this.maxPickupChain = Number.isFinite(maxPickupChain) && maxPickupChain > 0 ? Math.floor(maxPickupChain) : 3;
    // Direct self-belief from the latest "you" event.
    this.me = null;
    // Static and derived map structures. graph is rebuilt when tiles/forbidden
    // constraints change, so BFS and PDDL see the same walkability rules.
    this.map = {
      width: 0,
      height: 0,
      tilesByKey: new Map(),
      deliveryTiles: [],
      spawnTiles: [],
      walkableTiles: [],
      graph: new Map(),
    };
    this.parcels = new Map();
    this.agents = new Map();
    this.carriedParcels = new Map();
    // Pushable crates sensed on the map, keyed by tile. They are dynamic
    // obstacles: pathfinding routes around them and only pushes as a fallback.
    this.crates = new Map();
    this.reservations = reservationTable;
    // Runtime strategy constraints, especially from Level 2 missions.
    this.forbiddenTiles = new Set();
    this.transientBlockedTiles = new Map();
    this.visibleTiles = new Set();
    this.exploration = { lastVisitedByTile: new Map(), spawnTileScores: new Map() };
    this.strategy = createStrategyState();
    this.lastUpdated = this.now();
    // Memo for graph distances within a stable map state. distance(a,b) is a full
    // BFS; the chain lookahead asks for the same parcel->delivery distances many
    // times per tick, so caching by (start,goal) collapses that to one BFS each.
    // Cleared whenever something that affects pathing changes (graph / crates /
    // transient blocked tiles). It does NOT depend on the agent's position or on
    // parcel sensing, so it survives across ticks while the map is stable.
    this._distanceCache = new Map();
  }

  _invalidateDistanceCache() {
    this._distanceCache.clear();
  }

  /**
   * Revise self-position belief from the server `you` event.
   *
   * Inputs: normalized self object.
   * Output: none.
   */
  updateMe(me) {
    this.me = normalizePoint(me);
    this.markVisited(this.me);
    this.lastUpdated = this.now();
  }

  /**
   * Replace the known map from the server `map` event.
   *
   * Inputs: map width, height, and tile list.
   * Output: none; rebuilds derived graph/delivery/spawn structures.
   */
  updateMap(width, height, tiles) {
    this.map = buildMapModel(width, height, tiles, this.forbiddenTiles);
    this._invalidateDistanceCache();
    this.lastUpdated = this.now();
  }

  /**
   * Revise one changed tile from a server `tile` event.
   *
   * Inputs: tile object.
   * Output: none; rebuilds graph because walkability may have changed.
   */
  updateTile(tile) {
    const normalized = {
      ...tile,
      x: Math.round(tile.x),
      y: Math.round(tile.y),
      type: String(tile.type ?? (tile.delivery ? "2" : "3")),
    };
    this.map.tilesByKey.set(tileKey(normalized), normalized);
    this.rebuildGraph();
  }

  rebuildGraph() {
    const tiles = [...this.map.tilesByKey.values()];
    const model = buildMapModel(this.map.width, this.map.height, tiles, this.forbiddenTiles);
    this.map = model;
    this._invalidateDistanceCache();
  }

  /**
   * Record the set of coordinates currently visible to the agent.
   *
   * Inputs: visible position list from sensing.
   * Output: none.
   * Purpose: distinguishes "parcel disappeared from a visible tile" from
   * "parcel is merely outside the current sensing range".
   */
  updateVisiblePositions(positions) {
    this.visibleTiles = new Set((positions ?? []).map((position) => tileKey(position)));
    // Seeing a tile counts as observing it: exploration wants to reveal the
    // UNSEEN, so any tile currently in view is marked freshly observed. Without
    // this, "staleness" tracked only tiles physically stepped on, so the agent
    // kept walking onto spawn tiles it could already see just to refresh them.
    const timestamp = this.now();
    for (const key of this.visibleTiles) this.exploration.lastVisitedByTile.set(key, timestamp);
  }

  /**
   * Revise parcel beliefs from the latest sensing event.
   *
   * Inputs: visible parcel list.
   * Output: none.
   * Purpose: direct percepts reset confidence to 1; unobserved parcels decay and
   * are removed only when confidence or reward reaches zero.
   */
  updateParcels(parcels) {
    const seen = new Set();
    const timestamp = this.now();

    // Current percepts overwrite older memory because direct sensing is the
    // most reliable source available to the agent.
    for (const rawParcel of parcels ?? []) {
      if (!rawParcel?.id) continue;
      const parcel = normalizePoint(rawParcel);
      seen.add(parcel.id);
      const previous = this.parcels.get(parcel.id);
      const belief = {
        ...previous,
        ...parcel,
        reward: Number(parcel.reward ?? previous?.reward ?? 0),
        // Preserve a previously known carrier when the percept omits the field;
        // forcing null here would silently drop carried cargo from memory.
        carriedBy: parcel.carriedBy ?? previous?.carriedBy ?? null,
        firstSeenAt: previous?.firstSeenAt ?? timestamp,
        lastSeenAt: timestamp,
        confidence: 1,
        reservedBy: previous?.reservedBy ?? null,
      };
      this.parcels.set(parcel.id, belief);
      if (this.me?.id && belief.carriedBy === this.me.id) this.carriedParcels.set(parcel.id, belief);
      else this.carriedParcels.delete(parcel.id);
    }

    // Missing parcels are not immediately deleted. Limited sensing means an
    // unseen parcel may simply be outside the field of view, so confidence decays.
    for (const [id, belief] of this.parcels) {
      if (seen.has(id)) continue;
      // Parcels currently carried by me stay certain: the server keeps reporting
      // them, and a missed sensing tick should not make the agent drop its cargo.
      if (this.me?.id && belief.carriedBy === this.me.id) continue;
      const visibleAndEmpty = this.visibleTiles.has(tileKey(belief)) && !belief.carriedBy;
      belief.confidence = decayConfidence(belief.confidence, visibleAndEmpty ? 0.5 : 0.05);
      if (belief.confidence <= 0 || belief.reward <= 0) {
        this.parcels.delete(id);
        this.carriedParcels.delete(id);
        // Scope the release to this agent: both agents share one reservation
        // table, so an unscoped release could delete the teammate's live
        // reservation on the same parcel.
        this.reservations.release("parcel", id, this.agentName);
      }
    }
    this.lastUpdated = timestamp;
  }

  /**
   * Revise beliefs about other agents.
   *
   * Inputs: visible agent list.
   * Output: none.
   * Purpose: stores position, score, confidence, and inferred last move for
   * competition and dynamic-obstacle reasoning.
   */
  updateAgents(agents) {
    const timestamp = this.now();
    for (const rawAgent of agents ?? []) {
      if (!rawAgent?.id || rawAgent.id === this.me?.id) continue;
      const agent = normalizePoint(rawAgent);
      const previous = this.agents.get(agent.id);
      // Movement direction is a derived belief used later for risk/blocking
      // reasoning; it is inferred from consecutive observed positions.
      this.agents.set(agent.id, {
        ...previous,
        ...agent,
        score: agent.score ?? previous?.score ?? 0,
        lastSeenAt: timestamp,
        confidence: 1,
        lastMove: inferMove(previous, agent),
      });
    }
    this.lastUpdated = timestamp;
  }

  /**
   * Revise pushable crate beliefs from sensing.
   *
   * Inputs: visible crate list.
   * Output: none.
   */
  updateCrates(crates) {
    // Sensing gives the full set of currently visible crates. Crates on tiles
    // that are now visible but empty have been pushed away, so we only keep
    // crates that are still reported (plus remembered ones outside the view).
    const timestamp = this.now();
    const seen = new Set();
    for (const rawCrate of crates ?? []) {
      if (rawCrate?.x == null || rawCrate?.y == null) continue;
      const crate = normalizePoint(rawCrate);
      const key = tileKey(crate);
      seen.add(key);
      this.crates.set(key, { ...crate, lastSeenAt: timestamp });
    }
    // Drop remembered crates whose tile is currently visible but no longer
    // reports a crate (it was pushed or removed).
    for (const [key, crate] of this.crates) {
      if (seen.has(key)) continue;
      if (this.visibleTiles.has(key)) this.crates.delete(key);
      else if (timestamp - crate.lastSeenAt > 15_000) this.crates.delete(key);
    }
    // Crate positions feed into distance()'s obstacle set, so invalidate the memo.
    this._invalidateDistanceCache();
  }

  crateTileKeys() {
    // A crate on the agent's own tile is not an obstacle to itself.
    const meKey = this.me ? tileKey(this.me) : null;
    const keys = new Set(this.crates.keys());
    if (meKey) keys.delete(meKey);
    return keys;
  }

  // Tiles a crate can be pushed onto: the server only allows pushing a crate
  // onto a tile whose type starts with "5" (a crate channel) that currently
  // holds no other crate. Matching this rule keeps generated push moves valid.
  cratePushTargetKeys() {
    const targets = new Set();
    const occupiedByCrate = new Set(this.crates.keys());
    for (const [key, tile] of this.map.tilesByKey) {
      if (String(tile.type).startsWith("5") && !occupiedByCrate.has(key)) targets.add(key);
    }
    return targets;
  }

  markParcelsPickedUp(parcels = []) {
    if (!this.me) return;
    const timestamp = this.now();
    for (const picked of parcels ?? []) {
      if (!picked?.id) continue;
      const previous = this.parcels.get(picked.id);
      const belief = {
        ...previous,
        ...picked,
        x: this.me.x,
        y: this.me.y,
        reward: Number(picked.reward ?? previous?.reward ?? 0),
        carriedBy: this.me.id,
        firstSeenAt: previous?.firstSeenAt ?? timestamp,
        lastSeenAt: timestamp,
        confidence: 1,
      };
      this.parcels.set(picked.id, belief);
      this.carriedParcels.set(picked.id, belief);
    }
  }

  markParcelsPutdown(dropped = []) {
    if (!this.me) return;
    const droppedIds = (dropped ?? []).map((parcel) => parcel?.id).filter(Boolean);
    const ids = droppedIds.length > 0 ? droppedIds : [...this.carriedParcels.keys()];
    const onDeliveryTile = this.map.deliveryTiles.some((tile) => tileKey(tile) === tileKey(this.me));

    for (const id of ids) {
      const previous = this.parcels.get(id) ?? this.carriedParcels.get(id);
      this.carriedParcels.delete(id);
      this.reservations.release("parcel", id, this.agentName);

      if (onDeliveryTile) {
        this.parcels.delete(id);
      } else if (previous) {
        this.parcels.set(id, {
          ...previous,
          x: this.me.x,
          y: this.me.y,
          carriedBy: null,
          lastSeenAt: this.now(),
          confidence: 1,
        });
      }
    }
  }

  decayUnseenBeliefs() {
    const timestamp = this.now();
    for (const [id, parcel] of this.parcels) {
      const age = timestamp - parcel.lastSeenAt;
      if (age > 1000 && !parcel.carriedBy) parcel.confidence = decayConfidence(parcel.confidence, 0.02);
      if (parcel.confidence <= 0) {
        // Keep the two removal paths consistent: releasing the reservation and
        // clearing carried memory here matches what updateParcels does. The
        // release is owner-scoped because the reservation table is shared.
        this.parcels.delete(id);
        this.carriedParcels.delete(id);
        this.reservations.release("parcel", id, this.agentName);
      }
    }
    for (const [id, agent] of this.agents) {
      const age = timestamp - agent.lastSeenAt;
      if (age > 1000) agent.confidence = decayConfidence(agent.confidence, 0.03);
      if (agent.confidence <= 0) this.agents.delete(id);
    }
    this.reservations.pruneExpired(timestamp);
  }

  isCarryingAny() {
    return this.carriedCount() > 0;
  }

  carriedCount() {
    return this.carriedParcels.size;
  }

  carriedReward() {
    return [...this.carriedParcels.values()].reduce((sum, parcel) => sum + Number(parcel.reward ?? 0), 0);
  }

  /**
   * Return parcels that this agent is allowed to consider picking up.
   *
   * Inputs: none.
   * Output: filtered parcel-belief array.
   */
  getAvailableParcels() {
    // This is the BDI-facing parcel list: already carried, low-confidence,
    // reserved-by-other, or strategy-forbidden parcels are filtered out here.
    return [...this.parcels.values()].filter((parcel) => {
      if (parcel.carriedBy) return false;
      if (parcel.confidence <= 0.2) return false;
      if (this.reservations.isReservedByOther("parcel", parcel.id, this.agentName)) return false;
      if (this.strategy.maxParcelRewardAllowed != null && parcel.reward > this.strategy.maxParcelRewardAllowed) return false;
      return true;
    });
  }

  nearestDeliveryTile(from) {
    const banned = new Set((this.strategy.bannedDeliveryTiles ?? []).map((tile) => tileKey(tile)));
    // Preferred tiles only count if they are actually delivery tiles; a
    // walkable-but-not-delivery preferred coordinate must not become a target.
    const deliveryKeys = new Set(this.map.deliveryTiles.map((tile) => tileKey(tile)));
    const preferred = (this.strategy.preferredDeliveryTiles ?? []).filter(
      (tile) => deliveryKeys.has(tileKey(tile)) && this.isTileWalkable(tile.x, tile.y),
    );
    // Preferred tiles are a subset of delivery tiles, so exclude them from the
    // base list to avoid scoring the same tile twice.
    const preferredKeys = new Set(preferred.map((tile) => tileKey(tile)));
    const candidates = [...preferred, ...this.map.deliveryTiles.filter((tile) => !preferredKeys.has(tileKey(tile)))].filter(
      (tile) => !banned.has(tileKey(tile)) && !this.isTileForbidden(tile.x, tile.y),
    );

    return candidates
      .map((tile) => ({ tile, distance: this.distance(from, tile) }))
      .filter((entry) => Number.isFinite(entry.distance))
      .sort((a, b) => a.distance - b.distance)[0]?.tile ?? null;
  }

  // Choose the delivery tile that maximizes delivered value, accounting for
  // preferred-tile reward multipliers (e.g. "deliver in (x,y) for 2x reward")
  // and banned tiles. `reward` is the reward that would be delivered.
  /**
   * Choose the best reachable delivery tile for a reward amount.
   *
   * Inputs: start coordinate and reward to deliver.
   * Output: delivery tile or `null`.
   * Purpose: incorporates preferred/banned delivery strategy and travel cost.
   */
  bestDeliveryTile(from, reward = 0) {
    const banned = new Set((this.strategy.bannedDeliveryTiles ?? []).map((tile) => tileKey(tile)));
    const preferredByKey = new Map((this.strategy.preferredDeliveryTiles ?? []).map((tile) => [tileKey(tile), tile]));
    const candidates = this.map.deliveryTiles.filter(
      (tile) => !banned.has(tileKey(tile)) && !this.isTileForbidden(tile.x, tile.y),
    );
    return candidates
      .map((tile) => {
        const multiplier = preferredByKey.get(tileKey(tile))?.multiplier ?? 1;
        const distance = this.distance(from, tile);
        // Value = reward delivered here (scaled by multiplier) minus travel cost.
        const value = reward * multiplier - (Number.isFinite(distance) ? distance : Infinity);
        return { tile: { ...tile, multiplier }, distance, value };
      })
      .filter((entry) => Number.isFinite(entry.distance))
      .sort((a, b) => b.value - a.value)[0]?.tile ?? null;
  }

  estimatedRewardAtArrival(parcel, steps = undefined) {
    const travelSteps = steps ?? this.distance(this.me, parcel);
    return Math.max(0, Number(parcel.reward ?? 0) - (Number.isFinite(travelSteps) ? travelSteps : 0));
  }

  // Net value of delivering the currently carried parcels right now: the reward
  // banked at the best drop tile minus the decay cost to reach it. Reward decays
  // ~1 point per step FOR EACH carried parcel, so N parcels carried `distance`
  // steps cost N*distance of decay (consistent with bestPickupChainValue). Returns
  // -Infinity when not carrying or no drop tile is reachable. This is the single
  // source of truth for "is delivering now still worth it?" and is used both to
  // score the deliver option and to abandon a decayed delivery.
  /**
   * Estimate the net value of delivering current carried parcels now.
   *
   * Inputs: none.
   * Output: numeric value or `-Infinity`.
   */
  deliverCarriedNetValue() {
    const count = this.carriedCount();
    if (!this.me || count === 0) return -Infinity;
    const carriedReward = this.carriedReward();
    const drop = this.bestDeliveryTile(this.me, carriedReward);
    if (!drop) return -Infinity;
    const distance = this.distance(this.me, drop);
    if (!Number.isFinite(distance)) return -Infinity;
    const multiplier = drop.multiplier ?? 1;
    return carriedReward * multiplier - count * distance;
  }

  // Best delivered value of a pickup CHAIN that starts at `firstParcel`, then greedily
  // appends the nearest still-available parcels (up to `maxChain` total), and finally
  // delivers everything (including whatever is already carried) at the best drop tile.
  //
  // Decay model: reward decays ~1 point per step, and EVERY parcel in the plan keeps
  // decaying from now until it is delivered — a still-on-the-ground parcel decays while
  // the agent walks to it, then keeps decaying while carried. Since all parcels are
  // dropped together at the end of the route, each of them decays by the full route
  // length from the agent (now) to the drop tile. So for a chain prefix of j parcels:
  //
  //   routeToDrop = dist(me,p1) + dist(p1,p2) + ... + dist(pj, drop)
  //   parcelsDelivered = alreadyCarriedCount + j
  //   value = (carriedReward + sum_{i<=j} reward_i) * dropMultiplier
  //           - parcelsDelivered * routeToDrop
  //
  // Charging the route once per delivered parcel is the key correction: hauling more
  // parcels means more total decay per step walked. For an empty-handed agent and a
  // single parcel this reduces to the classic "reward - (d_to_parcel + d_to_drop)".
  //
  // We return the MAX value over chain prefixes of length 1..k, so adding a parcel that
  // hurts total value is never chosen. The candidate set is capped to the few nearest
  // parcels (by cheap Manhattan distance) so this stays O(maxChain * candidates) BFS
  // calls per invocation instead of O(N^2) over every known parcel.
  /**
   * Estimate the best value of starting with one parcel and possibly chaining.
   *
   * Inputs: first parcel and optional max chain length.
   * Output: best delivered-value estimate or `-Infinity`.
   * Purpose: decides how many nearby parcels are worth collecting before
   * delivery by maximizing over chain prefixes, not by blindly taking all seen.
   */
  bestPickupChainValue(firstParcel, { maxChain = this.maxPickupChain } = {}) {
    if (!this.me || !firstParcel) return -Infinity;

    const CANDIDATE_LIMIT = 6;
    const others = this.getAvailableParcels()
      .filter((parcel) => parcel.id !== firstParcel.id)
      .map((parcel) => ({ parcel, approx: manhattanDistance(this.me, parcel) }))
      .sort((a, b) => a.approx - b.approx)
      .slice(0, CANDIDATE_LIMIT)
      .map((entry) => entry.parcel);

    const carriedCount = this.carriedCount();
    const carriedReward = this.carriedReward();
    const chainCap = Math.max(1, Math.min(maxChain, 1 + others.length));

    let bestValue = -Infinity;
    let current = this.me;
    let routeSoFar = 0;
    let accumulatedReward = carriedReward;
    const used = new Set();
    let next = firstParcel;

    for (let step = 0; step < chainCap; step++) {
      const legDistance = this.distance(current, next);
      if (!Number.isFinite(legDistance)) break; // unreachable — stop extending the chain
      routeSoFar += legDistance;
      accumulatedReward += Number(next.reward ?? 0);
      used.add(next.id);

      // Value if we deliver everything picked up so far at the best drop from `next`.
      const drop = this.bestDeliveryTile(next, accumulatedReward);
      if (drop) {
        const dropDistance = this.distance(next, drop);
        if (Number.isFinite(dropDistance)) {
          const multiplier = drop.multiplier ?? 1;
          const parcelsDelivered = carriedCount + (step + 1);
          const routeToDrop = routeSoFar + dropDistance;
          // Each delivered parcel decays over the whole route from now to the drop.
          const value = accumulatedReward * multiplier - parcelsDelivered * routeToDrop;
          if (value > bestValue) bestValue = value;
        }
      }

      // Choose the nearest not-yet-used candidate as the next pickup in the chain.
      current = next;
      next = null;
      let bestLeg = Infinity;
      for (const candidate of others) {
        if (used.has(candidate.id)) continue;
        const legToCandidate = this.distance(current, candidate);
        if (Number.isFinite(legToCandidate) && legToCandidate < bestLeg) {
          bestLeg = legToCandidate;
          next = candidate;
        }
      }
      if (!next) break; // no more reachable candidates
    }

    return bestValue;
  }

  isTileWalkable(x, y) {
    const key = tileKey(x, y);
    const tile = this.map.tilesByKey.get(key);
    return Boolean(tile && isWalkableType(tile.type) && !this.forbiddenTiles.has(key));
  }

  isTileForbidden(x, y) {
    return this.forbiddenTiles.has(tileKey(x, y));
  }

  occupiedTileKeys() {
    const occupied = new Set();
    for (const agent of this.agents.values()) {
      if (agent.confidence > 0.4) occupied.add(tileKey(agent));
    }
    return occupied;
  }

  /**
   * Return graph distance between two coordinates.
   *
   * Inputs: start and goal coordinates.
   * Output: shortest path length or `Infinity`.
   */
  distance(a, b) {
    if (!a || !b) return Infinity;
    const start = tileKey(a);
    const goal = tileKey(b);
    // Prefer actual graph distance when the map is known; Manhattan distance is
    // only a fallback for incomplete setup/testing contexts.
    if (this.map.graph.has(start) && this.map.graph.has(goal)) {
      // Prune expired transient blocks BEFORE reading the cache: expiry is
      // time-driven, and blockedTileKeys() invalidates the memo when a block
      // lapses, so a stale (start,goal) entry cannot survive past its TTL.
      const forbidden = this.planningForbiddenTileKeys();
      // Memoize within a stable map state. distance() ignores dynamic occupancy
      // (occupied is empty) and depends only on the graph + forbidden/blocked +
      // crate obstacle sets, all of which invalidate the cache when they change,
      // so a cached value is safe to reuse across the many chain-lookahead queries
      // in one tick (and across ticks while the map is stable).
      const cacheKey = `${start}|${goal}`;
      const cached = this._distanceCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const value = pathDistance({
        graph: this.map.graph,
        start,
        goal,
        forbidden,
        occupied: new Set(),
        crates: this.crateTileKeys(),
        pushTargets: this.cratePushTargetKeys(),
      });
      this._distanceCache.set(cacheKey, value);
      return value;
    }
    return manhattanDistance(a, b);
  }

  /**
   * Plan a direction list from the agent to a target coordinate.
   *
   * Inputs: target coordinate and optional occupancy avoidance flag.
   * Output: array of directions, or `null` if unreachable.
   */
  pathTo(target, { avoidOccupied = true } = {}) {
    if (!this.me || !target) return null;
    return bfsPathWithDynamicFallback({
      graph: this.map.graph,
      start: tileKey(this.me),
      goal: tileKey(target),
      forbidden: this.planningForbiddenTileKeys(),
      occupied: avoidOccupied ? this.occupiedTileKeys() : new Set(),
      crates: this.crateTileKeys(),
      pushTargets: this.cratePushTargetKeys(),
    });
  }

  competitionRisk(parcel) {
    let risk = 0;
    const myDistance = this.distance(this.me, parcel);
    for (const agent of this.agents.values()) {
      const theirDistance = this.distance(agent, parcel);
      if (theirDistance <= myDistance) risk += 2;
    }
    return risk;
  }

  strategyPenaltyForParcel(parcel) {
    if (this.strategy.maxParcelRewardAllowed != null && parcel.reward > this.strategy.maxParcelRewardAllowed) return 1000;
    return 0;
  }

  // Mark a tile as forbidden. In this project avoid_tile is a HARD forbid: the
  // tile is removed from the walkable graph so no plan routes through it (BFS is
  // unweighted, so there is no soft weighted detour to apply). The `penalty` is
  // retained on the strategy state as reported metadata only; it does not change
  // routing. This matches the parcel-scoring and PDDL-problem expectations.
  addForbiddenTile(tile, penalty = 0) {
    const key = tileKey(tile);
    this.forbiddenTiles.add(key);
    this.strategy.forbiddenTiles.set(key, { x: tile.x, y: tile.y, penalty: Number(penalty) || 0 });
    this.rebuildGraph();
  }

  markMoveBlocked(direction, ttlMs = 2500) {
    if (!this.me) return null;
    const deltas = {
      up: { x: 0, y: 1 },
      down: { x: 0, y: -1 },
      left: { x: -1, y: 0 },
      right: { x: 1, y: 0 },
    };
    const delta = deltas[direction];
    if (!delta) return null;
    const tile = { x: this.me.x + delta.x, y: this.me.y + delta.y };
    const key = tileKey(tile);
    this.transientBlockedTiles.set(key, this.now() + ttlMs);
    // A newly blocked tile changes what distance() routes around.
    this._invalidateDistanceCache();
    return tile;
  }

  blockedTileKeys() {
    const timestamp = this.now();
    let expired = false;
    for (const [key, expiresAt] of this.transientBlockedTiles) {
      if (expiresAt <= timestamp) {
        this.transientBlockedTiles.delete(key);
        expired = true;
      }
    }
    // Expiring a block shrinks the obstacle set, so distances may shorten.
    if (expired) this._invalidateDistanceCache();
    return new Set(this.transientBlockedTiles.keys());
  }

  planningForbiddenTileKeys() {
    return new Set([...this.forbiddenTiles, ...this.blockedTileKeys()]);
  }

  /**
   * Apply persistent strategy constraints from an LLM mission or coordinator.
   *
   * Inputs: strategy update object.
   * Output: none.
   */
  applyStrategyUpdate(update) {
    if (!update) return;
    if (Array.isArray(update.forbiddenTiles)) {
      for (const tile of update.forbiddenTiles) this.addForbiddenTile(tile, tile.penalty ?? 0);
    }
    if (Array.isArray(update.preferredDeliveryTiles)) {
      this.strategy.preferredDeliveryTiles = update.preferredDeliveryTiles;
    }
    if (Array.isArray(update.bannedDeliveryTiles)) {
      this.strategy.bannedDeliveryTiles = update.bannedDeliveryTiles;
    }
    // Numeric strategy fields are coerced and validated: a non-numeric value
    // (e.g. the LLM emitting "three") is ignored instead of becoming a NaN that
    // silently breaks shouldDeliverNow / scoring comparisons.
    for (const key of ["stackExactSize", "stackRewardMultiplier", "maxParcelRewardAllowed"]) {
      if (key in update) {
        const num = Number(update[key]);
        this.strategy[key] = Number.isFinite(num) ? num : null;
      }
    }
    if (update.missionId) this.strategy.activeMissionIds.add(update.missionId);
  }

  /**
   * Choose a useful exploration target when no positive parcel/delivery exists.
   *
   * Inputs: none.
   * Output: target tile or `null`.
   * Purpose: favors stale/unseen reachable areas, with spawn tiles preferred
   * because parcels appear there.
   */
  bestExplorationTarget() {
    const currentKey = this.me ? tileKey(this.me) : null;
    if (!this.me) return null;

    // Compute distances ONCE with single-/multi-source BFS instead of running a
    // full BFS per candidate tile. The per-tile approach was O(tiles x BFS) and
    // took 0.1-1.5+ s per tick on larger maps, which stalled exploration.
    const forbidden = this.planningForbiddenTileKeys();
    const crates = this.crateTileKeys();
    const pushTargets = this.cratePushTargetKeys();
    // Reachability from the agent must allow pushing crates, exactly like the
    // movement planner (bfsPathWithDynamicFallback). Otherwise tiles gated behind
    // a crate corridor read as unreachable, are never chosen as explore targets,
    // and the agent oscillates in a crate-enclosed pocket instead of pushing out.
    const distFromMe = bfsDistances({
      graph: this.map.graph,
      start: currentKey,
      forbidden,
      crates,
      pushTargets,
      allowPush: true,
    });
    // Delivery-closeness is only a soft scoring term, so route around crates here.
    const distFromDelivery = bfsDistances({
      graph: this.map.graph,
      starts: this.map.deliveryTiles.map((tile) => tileKey(tile)),
      forbidden,
      crates,
    });

    const scoreTile = (tile) => {
      const key = tileKey(tile);
      const distance = distFromMe.get(key);
      if (distance == null) return -Infinity; // unreachable from the agent
      const lastVisited = this.exploration.lastVisitedByTile.get(key) ?? 0;
      const age = Math.max(0, Math.min(60_000, this.now() - lastVisited)) / 1000;
      const deliveryDistance = distFromDelivery.get(key);
      const deliveryCloseness = deliveryDistance != null ? -0.1 * deliveryDistance : 0;
      // Staleness (age) dominates so the agent heads to the least-recently-seen
      // area. A small POSITIVE frontier bias on distance breaks ties toward far
      // tiles, so the chosen target is a real multi-step journey the intention can
      // commit to — instead of the nearest tile, which produced a 1-step plan every
      // tick and a tile-by-tile lawn-mower crawl over the spawn strip. The bias is
      // capped so it commits to a journey without always sprinting to the far corner.
      const frontierBias = 0.05 * Math.min(distance, 20);
      return age + frontierBias + deliveryCloseness;
    };

    const chooseBest = (tiles, { allowCurrent = false } = {}) => {
      return tiles
        .filter((tile) => !this.isTileForbidden(tile.x, tile.y))
        .filter((tile) => allowCurrent || tileKey(tile) !== currentKey)
        .map((tile) => ({ tile, score: scoreTile(tile) }))
        .filter((entry) => Number.isFinite(entry.score))
        .sort((a, b) => b.score - a.score)[0]?.tile ?? null;
    };

    return (
      chooseBest(this.map.spawnTiles) ??
      chooseBest(this.map.walkableTiles) ??
      chooseBest(this.map.spawnTiles, { allowCurrent: true }) ??
      chooseBest(this.map.walkableTiles, { allowCurrent: true })
    );
  }

  markVisited(tile) {
    if (!tile) return;
    this.exploration.lastVisitedByTile.set(tileKey(tile), this.now());
  }

  /**
   * Build the compact world summary sent to the LLM.
   *
   * Inputs: none.
   * Output: JSON-serializable state snapshot.
   * Purpose: expose enough state for mission reasoning without flooding the
   * model with every raw map/belief detail.
   */
  compactSummary() {
    // The LLM receives only compact state, not the full raw belief database.
    // This keeps prompts small and avoids exposing noisy stale beliefs.
    const knownTiles = [...this.map.tilesByKey.values()];
    const xValues = knownTiles.map((tile) => tile.x).filter(Number.isFinite);
    const yValues = knownTiles.map((tile) => tile.y).filter(Number.isFinite);
    const mapBounds =
      xValues.length > 0 && yValues.length > 0
        ? {
            minX: Math.min(...xValues),
            maxX: Math.max(...xValues),
            minY: Math.min(...yValues),
            maxY: Math.max(...yValues),
          }
        : null;
    const mapCorners = mapBounds
      ? {
          topLeft: { x: mapBounds.minX, y: mapBounds.maxY },
          topRight: { x: mapBounds.maxX, y: mapBounds.maxY },
          bottomLeft: { x: mapBounds.minX, y: mapBounds.minY },
          bottomRight: { x: mapBounds.maxX, y: mapBounds.minY },
        }
      : null;
    const deliveryTiles = this.map.deliveryTiles
      .map((tile) => ({ x: tile.x, y: tile.y, distance: this.me ? this.distance(this.me, tile) : null }))
      .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity))
      .slice(0, 8);
    const nearbyParcels = this.getAvailableParcels()
      .map((parcel) => ({ id: parcel.id, x: parcel.x, y: parcel.y, reward: parcel.reward, distance: this.distance(this.me, parcel) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 8);
    const knownAgents = [...this.agents.values()]
      .filter((agent) => agent.confidence > 0.3)
      .map((agent) => ({
        id: agent.id,
        name: agent.name,
        x: agent.x,
        y: agent.y,
        score: agent.score,
        confidence: agent.confidence,
      }))
      .slice(0, 6);

    return {
      me: this.me ? { ...this.me, carriedCount: this.carriedCount() } : null,
      mapBounds,
      mapCorners,
      nearbyParcels,
      knownAgents,
      deliveryTiles,
      forbiddenTiles: [...this.forbiddenTiles],
      strategy: strategyToJSON(this.strategy),
      reservations: this.reservations.toJSON(),
    };
  }
}

export const createStrategyState = () => {
  return {
    stackExactSize: null,
    stackRewardMultiplier: 1,
    preferredDeliveryTiles: [],
    bannedDeliveryTiles: [],
    forbiddenTiles: new Map(),
    maxParcelRewardAllowed: null,
    activeMissionIds: new Set(),
  };
};

export const strategyToJSON = (strategy) => {
  return {
    ...strategy,
    forbiddenTiles: [...strategy.forbiddenTiles.values()],
    activeMissionIds: [...strategy.activeMissionIds],
  };
};
