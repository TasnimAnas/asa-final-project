// Communication bridge for team messages and mission text. It supports both
// local coordinator delivery and Deliveroo chat/shout when available.
import { makeTeamMessage, parseTeamMessage } from "../coordination/messageSchemas.js";

export class CommunicationAdapter {
  /**
   * Create the team-message bridge for one socket.
   *
   * Inputs: socket, action adapter, coordinator, agent name, and logger.
   * Output: `CommunicationAdapter` instance.
   */
  constructor({ socket, actions, coordinator, agentName, logger }) {
    this.socket = socket;
    this.actions = actions;
    this.coordinator = coordinator;
    this.agentName = agentName;
    this.logger = logger;
  }

  /**
   * Subscribe to incoming Deliveroo chat/message events.
   *
   * Inputs: none.
   * Output: none.
   */
  attach() {
    if (typeof this.socket?.onMsg === "function") {
      this.socket.onMsg((id, name, msg, reply) => this.#handleIncoming(id, name, msg, reply));
    } else {
      this.socket?.on?.("msg", (id, name, msg, reply) => this.#handleIncoming(id, name, msg, reply));
    }
  }

  /**
   * Broadcast a structured team message.
   *
   * Inputs: message type, payload, and logical recipient.
   * Output: socket shout result.
   * Purpose: always updates the local coordinator first, then tries server chat
   * so same-process and multi-process teammates can both receive it.
   */
  async broadcast(type, payload, to = "ALL") {
    const message = makeTeamMessage({ type, from: this.agentName, to, payload });
    // Local delivery always happens through the shared coordinator; the socket
    // broadcast below only reaches teammates in a separate process.
    this.coordinator?.receive?.(message);
    const result = await this.actions?.shout?.(message);
    if (!result?.ok) this.logger?.warn?.("team_broadcast_failed", result);
    // Do not mask a missing shout as success: report it honestly so callers know
    // the socket broadcast did not go out (local coordinator delivery still ran).
    return result ?? { ok: false, reason: "shout_unavailable" };
  }

  async say(toId, type, payload, to = "MISSION_AGENT") {
    const message = makeTeamMessage({ type, from: this.agentName, to, payload });
    return this.actions.say(toId, message);
  }

  #handleIncoming(id, name, msg, reply) {
    const parsed = parseTeamMessage(msg);
    if (parsed.ok) {
      this.coordinator?.receive?.(parsed.message);
      this.logger?.info?.("team_message_received", { from: parsed.message.from, type: parsed.message.type });
      reply?.({ ok: true });
      return;
    }

    // Plain text is treated as a mission. The shared coordinator de-duplicates
    // so a broadcast that hits every agent socket is still handled once.
    this.coordinator?.receiveMissionText?.({
      fromId: id,
      fromName: name,
      rawText: typeof msg === "string" ? msg : JSON.stringify(msg),
      timestamp: Date.now(),
    });
    reply?.({ ok: true, received: "mission_text" });
  }
}
