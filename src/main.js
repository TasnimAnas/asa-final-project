// Runtime factory module. It wires sockets, beliefs, actions, planner,
// coordinator, and agent objects without starting loops immediately.
import { config } from "./config.js";
import { createLogger } from "./core/logger.js";
import { Coordinator } from "./coordination/coordinator.js";
import { ReservationTable } from "./coordination/reservationTable.js";
import { ActionAdapter } from "./deliveroo/actions.js";
import { CommunicationAdapter } from "./deliveroo/communicationAdapter.js";
import { connectDeliveroo } from "./deliveroo/connect.js";
import { attachEventHandlers } from "./deliveroo/events.js";
import { BeliefBase } from "./world/beliefBase.js";
import { BDIAgent } from "./bdi/bdiAgent.js";
import { PddlPlanner } from "./pddl/pddlPlanner.js";
import { LlmClient } from "./llm/llmClient.js";
import { LlmAgent } from "./llm/llmAgent.js";

/**
 * Create infrastructure shared by both agents in team mode.
 *
 * Inputs: none; reads runtime/planner configuration from `config`.
 * Output: `{ logger, reservations, coordinator, planner }`.
 * Purpose: keeps reservations, mission coordination, and the PDDL planner common
 * so the BDI and LLM agents make decisions from compatible shared state.
 */
export const createSharedRuntime = () => {
  const logger = createLogger({ agent: "TEAM", level: config.runtime.logLevel });
  const reservations = new ReservationTable();
  const coordinator = new Coordinator({ reservationTable: reservations, logger });
  const planner = new PddlPlanner({ ...config.planner, logger });
  return { logger, reservations, coordinator, planner };
};

/**
 * Build Agent A's full runtime without starting its loop.
 *
 * Inputs: optional shared runtime from `createSharedRuntime`.
 * Output: socket, belief base, action/communication adapters, and `BDIAgent`.
 * Purpose: connect to Deliveroo, attach percept handlers, register shared
 * strategy updates, and prepare the BDI parcel-delivery controller.
 */
export const createBdiRuntime = (shared = createSharedRuntime()) => {
  const logger = shared.logger.child("BDI");
  const socket = connectDeliveroo({
    host: config.deliveroo.host,
    token: config.deliveroo.bdiToken,
    name: config.deliveroo.bdiName,
  });
  const beliefs = new BeliefBase({ agentName: "BDI", reservationTable: shared.reservations, maxPickupChain: config.runtime.maxPickupChain });
  // Subscribe this agent's beliefs to strategy broadcasts so Level 2 rules
  // issued by the LLM agent are adopted by the BDI agent as well.
  shared.coordinator.registerStrategyListener(beliefs);
  const actions = new ActionAdapter(socket, logger, { maxRetries: config.runtime.maxMoveRetries });
  const communication = new CommunicationAdapter({
    socket,
    actions,
    coordinator: shared.coordinator,
    agentName: "BDI",
    logger,
  });
  attachEventHandlers(socket, beliefs, logger);
  communication.attach();

  const agent = new BDIAgent({
    socket,
    actions,
    beliefs,
    planner: shared.planner,
    coordinator: shared.coordinator,
    logger,
    loopMs: config.runtime.loopMs,
  });

  return { ...shared, socket, beliefs, actions, communication, agent };
};

/**
 * Build Agent B's full runtime without starting its loop.
 *
 * Inputs: optional shared runtime from `createSharedRuntime`.
 * Output: socket, belief base, action/communication adapters, LLM client, and
 * `LlmAgent`.
 * Purpose: connect to Deliveroo, attach percept and chat handlers, register
 * shared strategy updates, and prepare the mission-capable controller.
 */
export const createLlmRuntime = (shared = createSharedRuntime()) => {
  const logger = shared.logger.child("LLM");
  const socket = connectDeliveroo({
    host: config.deliveroo.host,
    token: config.deliveroo.llmToken,
    name: config.deliveroo.llmName,
  });
  const beliefs = new BeliefBase({ agentName: "LLM", reservationTable: shared.reservations, maxPickupChain: config.runtime.maxPickupChain });
  shared.coordinator.registerStrategyListener(beliefs);
  const actions = new ActionAdapter(socket, logger, { maxRetries: config.runtime.maxMoveRetries });
  const communication = new CommunicationAdapter({
    socket,
    actions,
    coordinator: shared.coordinator,
    agentName: "LLM",
    logger,
  });
  const llm = new LlmClient(config.llm);
  attachEventHandlers(socket, beliefs, logger);
  communication.attach();

  const agent = new LlmAgent({
    socket,
    actions,
    beliefs,
    llm,
    planner: shared.planner,
    coordinator: shared.coordinator,
    communication,
    logger,
    loopMs: config.runtime.loopMs,
  });

  return { ...shared, socket, beliefs, actions, communication, llm, agent };
};

/**
 * Build both agents in one process with one coordinator and reservation table.
 *
 * Inputs: none.
 * Output: `{ shared, bdi, llm }` runtime object.
 * Purpose: final project mode where both agents coordinate locally while also
 * being connected to the Deliveroo server as separate players.
 */
export const createTeamRuntime = () => {
  const shared = createSharedRuntime();
  return {
    shared,
    bdi: createBdiRuntime(shared),
    llm: createLlmRuntime(shared),
  };
};

/**
 * Register SIGINT/SIGTERM shutdown hooks.
 *
 * Inputs: one or more runtime objects containing `agent` and `socket`.
 * Output: none.
 * Purpose: stop control loops and disconnect sockets cleanly when the process
 * is interrupted.
 */
export const stopOnSignals = (...agents) => {
  const stop = () => {
    for (const runtime of agents) {
      runtime.agent?.stop?.();
      runtime.socket?.disconnect?.();
    }
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
};
