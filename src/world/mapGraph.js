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
