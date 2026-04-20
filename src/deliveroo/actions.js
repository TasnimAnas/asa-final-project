// Safe action adapter around Deliveroo socket commands. It converts SDK calls
// into uniform { ok, ... } results and retries movement failures.
import { sleep } from "../core/time.js";

export class ActionAdapter {
  /**
   * Create a safe wrapper around Deliveroo socket commands.
   *
   * Inputs: SDK socket, logger, and optional `{ maxRetries }`.
   * Output: `ActionAdapter` instance.
   * Purpose: convert SDK responses/errors into uniform `{ ok, ... }` results so
   * planning code can replan instead of handling SDK-specific failures.
   */
  constructor(socket, logger, options = {}) {
    this.socket = socket;
    this.logger = logger;
    this.maxRetries = options.maxRetries ?? 3;
  }

  /**
   * Try one primitive move, retrying short transient failures.
   *
   * Inputs: `direction` (`up|down|left|right`) and optional retry count.
   * Output: `{ ok: true, result }` or `{ ok: false, reason }`.
   */
  async move(direction, retries = this.maxRetries) {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const result = await this.socket.emitMove(direction);
        if (result) return { ok: true, result };
        this.logger?.warn?.("move_failed", { direction, attempt });
      } catch (err) {
        this.logger?.error?.("move_error", { direction, attempt, message: err.message });
      }
      // No point sleeping after the final attempt — we are about to give up.
      if (attempt < retries) await sleep(100 + attempt * 100);
    }
    return { ok: false, reason: `move_${direction}_failed` };
  }

  /**
   * Pick up parcels on the current tile.
   *
   * Inputs: none.
   * Output: `{ ok: true, parcels }` or `{ ok: false, reason }`.
   */
  async pickup() {
    try {
      const parcels = await this.socket.emitPickup();
      return { ok: true, parcels: parcels ?? [] };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  /**
   * Drop carried parcels, optionally limited to selected ids.
   *
   * Inputs: optional array of parcel ids.
   * Output: `{ ok: true, dropped }` or `{ ok: false, reason }`.
   */
  async putdown(parcelIds = undefined) {
    try {
      const dropped = await this.socket.emitPutdown(parcelIds);
      return { ok: true, dropped: dropped ?? [] };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  async say(toId, message) {
    if (typeof this.socket.emitSay !== "function") {
      return { ok: false, reason: "emitSay_not_available" };
    }
    const status = await this.socket.emitSay(toId, message);
    return { ok: status === "successful", status };
  }

  async shout(message) {
    if (typeof this.socket.emitShout !== "function") {
      return { ok: false, reason: "emitShout_not_available" };
    }
    const status = await this.socket.emitShout(message);
    // Match say(): only "successful" means the broadcast was delivered.
    return { ok: status === "successful", status };
  }
}

/**
 * Dispatch one primitive action object to an `ActionAdapter`.
 *
 * Inputs: action object (`move`, `pickup`, `putdown`, `wait`, `say`, `shout`)
 * and adapter instance.
 * Output: uniform action result.
 * Purpose: lets BDI, LLM tools, and PDDL translations share the same executor.
 */
export const executePrimitiveAction = async (action, actions) => {
  switch (action.type) {
    case "move":
      return actions.move(action.direction);
    case "pickup":
      return actions.pickup(action.parcelId);
    case "putdown":
      return actions.putdown(action.parcelIds);
    case "wait":
      await sleep(action.ms ?? 250);
      return { ok: true };
    case "shout":
      return actions.shout(action.message);
    case "say":
      return actions.say(action.toId, action.message);
    default:
      return { ok: false, reason: `unknown_action_${action.type}` };
  }
};
