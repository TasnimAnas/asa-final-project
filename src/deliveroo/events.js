// Deliveroo event adapter. It translates raw socket events into belief-base
// updates so the agents do not depend on SDK event argument variations.
/**
 * Subscribe a belief base to Deliveroo server events.
 *
 * Inputs: SDK `socket`, mutable `BeliefBase`, optional logger.
 * Output: none; updates `beliefs` as events arrive.
 * Purpose: translate raw server events (`you`, `map`, `tile`, sensing variants)
 * into the internal belief-revision API used by BDI, LLM, BFS, and PDDL.
 */
export const attachEventHandlers = (socket, beliefs, logger = console) => {
  socket.on?.("connect", () => logger.info?.("deliveroo_connected"));
  socket.on?.("disconnect", (reason) => logger.warn?.("deliveroo_disconnected", { reason }));

  socket.on?.("you", (...args) => {
    const me = normalizeMe(args);
    beliefs.updateMe(me);
  });

  socket.on?.("map", (width, height, tiles) => {
    beliefs.updateMap(width, height, tiles);
    logger.info?.("belief_map_updated", {
      width,
      height,
      walkable: beliefs.map.walkableTiles.length,
      deliveries: beliefs.map.deliveryTiles.length,
    });
  });

  socket.on?.("tile", (...args) => {
    const tile = normalizeTile(args);
    if (tile) beliefs.updateTile(tile);
  });

  socket.on?.("sensing", (sensing) => {
    // Newer SDK versions group visible positions, agents, parcels, and crates
    // in one sensing event. Visible positions are updated first so parcel and
    // crate revision can distinguish "gone" from "out of view".
    if (Array.isArray(sensing?.positions)) beliefs.updateVisiblePositions(sensing.positions);
    if (Array.isArray(sensing?.agents)) beliefs.updateAgents(sensing.agents);
    if (Array.isArray(sensing?.parcels)) beliefs.updateParcels(sensing.parcels);
    if (Array.isArray(sensing?.crates)) beliefs.updateCrates(sensing.crates);
  });

  // Older examples used separate sensing event names; keep compatibility here.
  socket.on?.("agentsSensing", (agents) => beliefs.updateAgents(agents ?? []));
  socket.on?.("parcelsSensing", (parcels) => beliefs.updateParcels(parcels ?? []));
};

const normalizeMe = (args) => {
  if (args.length === 1 && typeof args[0] === "object") {
    const me = args[0];
    return {
      id: me.id,
      name: me.name,
      x: Math.round(me.x),
      y: Math.round(me.y),
      score: me.score ?? 0,
      penalty: me.penalty ?? 0,
      teamId: me.teamId,
      teamName: me.teamName,
    };
  }
  const [id, name, x, y, score, penalty] = args;
  return { id, name, x: Math.round(x), y: Math.round(y), score: score ?? 0, penalty: penalty ?? 0 };
};

const normalizeTile = (args) => {
  if (args.length === 1 && typeof args[0] === "object") return args[0];
  const [x, y, delivery] = args;
  if (typeof x !== "number" || typeof y !== "number") return null;
  return { x, y, type: delivery ? "2" : "3" };
};
