// Unit tests for grid helpers and BFS pathfinding behavior.
import test from "node:test";
import assert from "node:assert/strict";
import { buildMapModel, directionBetween, parseTileKey, tileKey } from "../world/mapGraph.js";
import { bfsPath, bfsPathWithDynamicFallback } from "../world/pathfinding.js";

test("tile keys and direction mapping are stable", () => {
  assert.equal(tileKey(2.2, 3.7), "2,4");
  assert.deepEqual(parseTileKey("2,4"), { x: 2, y: 4 });
  assert.equal(directionBetween({ x: 1, y: 1 }, { x: 2, y: 1 }), "right");
  assert.equal(directionBetween({ x: 1, y: 1 }, { x: 1, y: 2 }), "up");
});

test("BFS avoids forbidden tiles", () => {
  const tiles = [];
  for (let x = 0; x < 3; x++) {
    for (let y = 0; y < 3; y++) tiles.push({ x, y, type: "3" });
  }
  const forbidden = new Set(["1,1"]);
  const model = buildMapModel(3, 3, tiles, forbidden);
  const path = bfsPath({
    graph: model.graph,
    start: "0,1",
    goal: "2,1",
    forbidden,
  });

  assert.ok(path);
  let position = { x: 0, y: 1 };
  for (const direction of path) {
    position = move(position, direction);
    assert.notEqual(tileKey(position), "1,1");
  }
  assert.deepEqual(position, { x: 2, y: 1 });
});

test("directional tiles create one-way edges (cannot enter against the arrow)", () => {
  // A "→" tile at 1,0 may be entered from the left (0,0) but not from the right
  // (2,0), because entering from the right moves against the arrow.
  const tiles = [
    { x: 0, y: 0, type: "3" },
    { x: 1, y: 0, type: "→" },
    { x: 2, y: 0, type: "3" },
  ];
  const model = buildMapModel(3, 1, tiles);
  // From the left, 1,0 is reachable.
  assert.deepEqual(model.graph.get("0,0"), ["1,0"]);
  // From the right, there is no edge into 1,0 (entry against the arrow).
  assert.equal(model.graph.get("2,0").includes("1,0"), false);
  // So a path from 0,0 to 2,0 goes through the one-way tile.
  assert.deepEqual(bfsPath({ graph: model.graph, start: "0,0", goal: "2,0" }), ["right", "right"]);
  // But 2,0 -> 0,0 is impossible directly through 1,0.
  assert.equal(bfsPath({ graph: model.graph, start: "2,0", goal: "0,0" }), null);
});

