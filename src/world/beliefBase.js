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
