// Grid/map utilities shared by pathfinding, beliefs, PDDL generation, and tests.
export const tileKey = (x, y) => {
  if (typeof x === "object") return `${Math.round(x.x)},${Math.round(x.y)}`;
  return `${Math.round(x)},${Math.round(y)}`;
};

export const parseTileKey = (key) => {
  const [x, y] = String(key).split(",").map(Number);
  return { x, y };
};

export const isWalkableType = (type) => {
  return String(type) !== "0";
};

// One-way tiles carry an arrow. The server (Tile.allowsMovementFrom) forbids
// ENTERING a directional tile while moving opposite to its arrow. The vector is
// the allowed flow direction; entry is blocked only from the opposite side.
export const DIRECTIONAL_VECTORS = {
  "↑": { dx: 0, dy: 1 },
  "→": { dx: 1, dy: 0 },
  "↓": { dx: 0, dy: -1 },
  "←": { dx: -1, dy: 0 },
};

// Can an agent step from `fromTile` onto `toTile`? For a directional destination
// the move is rejected only when it enters against the arrow (the opposite of
// the tile's flow vector). Non-directional tiles allow entry from any side.
export const entryAllowed = (fromTile, toTile) => {
  const arrow = DIRECTIONAL_VECTORS[String(toTile.type)];
  if (!arrow) return true;
  const vx = Math.round(toTile.x) - Math.round(fromTile.x);
  const vy = Math.round(toTile.y) - Math.round(fromTile.y);
  return !(vx === -arrow.dx && vy === -arrow.dy);
};

export const manhattanDistance = (a, b) => {
  if (!a || !b) return Infinity;
  return Math.abs(Math.round(a.x) - Math.round(b.x)) + Math.abs(Math.round(a.y) - Math.round(b.y));
};

export const directionBetween = (a, b) => {
  if (b.x === a.x + 1 && b.y === a.y) return "right";
  if (b.x === a.x - 1 && b.y === a.y) return "left";
  if (b.x === a.x && b.y === a.y + 1) return "up";
  if (b.x === a.x && b.y === a.y - 1) return "down";
  throw new Error(`Tiles are not adjacent: ${JSON.stringify({ a, b })}`);
};

export const neighborCoords = (tile) => {
  return [
    { x: tile.x + 1, y: tile.y },
    { x: tile.x - 1, y: tile.y },
    { x: tile.x, y: tile.y + 1 },
    { x: tile.x, y: tile.y - 1 },
  ];
};

export const buildMapModel = (width, height, tiles, forbidden = new Set()) => {
  const tilesByKey = new Map();
  const deliveryTiles = [];
  const spawnTiles = [];
  const walkableTiles = [];

  for (const rawTile of tiles ?? []) {
    const tile = {
      ...rawTile,
      x: Math.round(rawTile.x),
      y: Math.round(rawTile.y),
      type: String(rawTile.type ?? (rawTile.delivery ? "2" : "3")),
    };
    const key = tileKey(tile);
    tilesByKey.set(key, tile);
    if (!isWalkableType(tile.type) || forbidden.has(key)) continue;
    walkableTiles.push(tile);
    if (tile.type === "2" || tile.delivery) deliveryTiles.push(tile);
    if (tile.type === "1" || tile.parcelSpawner) spawnTiles.push(tile);
  }

  const graph = buildGraph(tilesByKey, forbidden);
  return { width, height, tilesByKey, deliveryTiles, spawnTiles, walkableTiles, graph };
};

export const buildGraph = (tilesByKey, forbidden = new Set()) => {
  const graph = new Map();
  for (const [key, tile] of tilesByKey) {
    if (!isWalkableType(tile.type) || forbidden.has(key)) continue;
    const neighbors = [];
    for (const coord of neighborCoords(tile)) {
      const neighborKey = tileKey(coord);
      const neighbor = tilesByKey.get(neighborKey);
      if (!neighbor || !isWalkableType(neighbor.type) || forbidden.has(neighborKey)) continue;
      // Respect one-way tiles: an edge exists only if the server would allow
      // entering the neighbor from this tile. This makes the graph directed.
      if (!entryAllowed(tile, neighbor)) continue;
      neighbors.push(neighborKey);
    }
    graph.set(key, neighbors);
  }
  return graph;
};
