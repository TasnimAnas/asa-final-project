// Planner wrapper with multiple modes. The agent can continue with BFS fallback
// when the planner is disabled, unreachable, or returns no plan.
import { normalizeStep } from "./pddlToActions.js";
import { onlineSolver } from "./onlineSolver.js";

// The online solver polls planning.domains in an unbounded loop. Cap it so a
// queued/overloaded server cannot hang the agent tick forever (http mode already
// uses AbortSignal.timeout; online mode needs the same guarantee).
const ONLINE_TIMEOUT_MS = 8000;

const withTimeout = (promise, ms) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`online_planner_timeout_${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

export class PddlPlanner {
  /**
   * Create a PDDL planner adapter.
   *
   * Inputs: planner mode (`disabled`, `http`, `online`, `local`), optional URL,
   * and logger.
   * Output: `PddlPlanner` instance.
   * Purpose: isolate external planner calls, timeouts, response parsing, and
   * circuit-breaker fallback from the agent control loop.
   */
  constructor({ mode = "disabled", url, logger } = {}) {
    this.mode = mode;
    this.url = url;
    this.logger = logger;
    // Circuit breaker: a dead external planner (wrong URL, no service running)
    // would otherwise cost ~8s per plan build (the fetch timeout) on every tick.
    // After a few consecutive failures we "open" the breaker and fall straight to
    // BFS for a cooldown window, so one misconfiguration cannot cripple the agent.
    this._consecutiveFailures = 0;
    this._breakerOpenUntil = 0;
    this._failureThreshold = 3;
    this._cooldownMs = 30_000;
  }

  _breakerOpen(now) {
    return now < this._breakerOpenUntil;
  }

  _recordPlannerResult(ok, now) {
    if (ok) {
      this._consecutiveFailures = 0;
      this._breakerOpenUntil = 0;
      return;
    }
    this._consecutiveFailures += 1;
    if (this._consecutiveFailures >= this._failureThreshold) {
      this._breakerOpenUntil = now + this._cooldownMs;
      this.logger?.warn?.("pddl_planner_circuit_open", {
        failures: this._consecutiveFailures,
        cooldownMs: this._cooldownMs,
      });
      this._consecutiveFailures = 0;
    }
  }

  /**
   * Try to solve one PDDL domain/problem pair.
   *
   * Inputs: domain PDDL string and problem PDDL string.
   * Output: `{ ok: true, actions }` or `{ ok: false, reason }`.
   */
  async plan(domainPddl, problemPddl) {
    // Disabled mode is the default for development, making planner integration
    // optional until a local or online solver is available.
    if (this.mode === "disabled") return { ok: false, reason: "planner_disabled" };
    if (this.mode === "local") return { ok: false, reason: "local_planner_not_configured" };
    if (this.mode !== "http" && this.mode !== "online") {
      return { ok: false, reason: `unknown_planner_mode_${this.mode}` };
    }

    // Skip the (slow, failing) external call while the breaker is open.
    const now = Date.now();
    if (this._breakerOpen(now)) return { ok: false, reason: "planner_circuit_open" };

    const result =
      this.mode === "http"
        ? await this.planViaHttp(domainPddl, problemPddl)
        : await this.planViaCourseClient(domainPddl, problemPddl);

    // Only network/planner unavailability trips the breaker; a solvable-but-empty
    // plan (reason "empty_plan") is a normal BFS-fallback case, not an outage.
    const isOutage = !result.ok && result.reason !== "empty_plan";
    this._recordPlannerResult(!isOutage, now);
    return result;
  }

  /**
   * Call an HTTP planner service.
   *
   * Inputs: domain and problem PDDL strings.
   * Output: normalized planner result.
   */
  async planViaHttp(domainPddl, problemPddl) {
    if (!this.url) return { ok: false, reason: "missing_planner_url" };
    try {
      const response = await fetch(this.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: domainPddl, problem: problemPddl }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return { ok: false, reason: `http_${response.status}`, details: await response.text() };
      const json = await response.json();
      // Different planner services return different JSON shapes; parsing is
      // normalized here so the agents only see symbolic action objects.
      const actions = parsePlannerResponse(json);
      return actions.length > 0 ? { ok: true, actions } : { ok: false, reason: "empty_plan" };
    } catch (err) {
      // Network errors, timeouts, and bad JSON must not propagate: the caller
      // falls back to BFS, which is the documented graceful-degradation path.
      return { ok: false, reason: `http_error:${err.message}` };
    }
  }

  /**
   * Call the course online solver client with a timeout.
   *
   * Inputs: domain and problem PDDL strings.
   * Output: normalized planner result.
   */
  async planViaCourseClient(domainPddl, problemPddl) {
    try {
      const plan = await withTimeout(onlineSolver(domainPddl, problemPddl), ONLINE_TIMEOUT_MS);
      const actions = (plan ?? []).map(normalizeStep);
      return actions.length > 0 ? { ok: true, actions } : { ok: false, reason: "empty_plan" };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }
}

/**
 * Normalize several planner JSON response shapes into symbolic actions.
 *
 * Inputs: parsed planner JSON.
 * Output: normalized action array.
 */
export const parsePlannerResponse = (json) => {
  if (Array.isArray(json)) return json.map(normalizeStep);
  if (Array.isArray(json?.actions)) return json.actions.map(normalizeStep);
  if (Array.isArray(json?.plan)) return json.plan.map(normalizeStep);
  if (typeof json?.plan === "string") return parsePlanText(json.plan);
  if (typeof json?.result?.plan === "string") return parsePlanText(json.result.plan);
  if (typeof json?.result?.output?.plan === "string") return parsePlanText(json.result.output.plan);
  return [];
};

/**
 * Parse textual PDDL plans into symbolic action objects.
 *
 * Inputs: planner text output.
 * Output: `{ name, args }` array.
 */
export const parsePlanText = (text) => {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^\d+:\s*/, "").replace(/\[[^\]]+\]$/, "").trim())
    .map((line) => line.replace(/^\(/, "").replace(/\)$/, "").trim())
    .map((line) => line.split(/\s+/))
    .filter((parts) => parts.length > 0)
    .map(([name, ...args]) => ({ name: name.toLowerCase(), args }));
};
