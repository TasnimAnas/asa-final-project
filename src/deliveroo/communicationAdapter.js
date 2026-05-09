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
