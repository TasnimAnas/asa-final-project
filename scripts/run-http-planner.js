import { createServer } from "node:http";
import { onlineSolver } from "../src/pddl/onlineSolver.js";

const port = Number(process.env.PDDL_HTTP_PORT || 5001);
const host = process.env.PDDL_HTTP_HOST || "127.0.0.1";
const timeoutMs = Number(process.env.PDDL_HTTP_TIMEOUT_MS || 15000);

const sendJson = (res, status, payload) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
};

const readJsonBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  return JSON.parse(raw);
};

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`planner_timeout_${ms}ms`)), ms)),
  ]);

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    sendJson(res, 200, { ok: true, status: "ready" });
    return;
  }

  if (req.method !== "POST" || req.url !== "/plan") {
    sendJson(res, 404, { ok: false, reason: "not_found" });
    return;
  }

  try {
    const { domain, problem } = await readJsonBody(req);
    if (typeof domain !== "string" || typeof problem !== "string" || !domain.trim() || !problem.trim()) {
      sendJson(res, 400, { ok: false, reason: "invalid_request", expected: { domain: "string", problem: "string" } });
      return;
    }

    const plan = await withTimeout(onlineSolver(domain, problem), timeoutMs);
    // An undefined plan means the solver output was unrecognized; report it as a
    // failure rather than an empty-but-successful plan.
    if (!Array.isArray(plan)) {
      sendJson(res, 200, { ok: false, reason: "unparseable_plan" });
      return;
    }
    sendJson(res, 200, { ok: true, actions: plan });
  } catch (err) {
    sendJson(res, 500, { ok: false, reason: err.message });
  }
});

server.listen(port, host, () => {
  console.log(`PDDL HTTP planner listening on http://${host}:${port}/plan`);
});
