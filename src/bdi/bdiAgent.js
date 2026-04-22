// Agent A: BDI control loop. Each tick revises beliefs, generates options,
// commits to an intention, builds a plan, and executes one primitive action.
import { sleep } from "../core/time.js";
import { generateOptions } from "./desires.js";
import { intentionKey, reviseIntentions } from "./intentions.js";
import { executePlanStep, PlanLibrary } from "./planLibrary.js";

export class BDIAgent {
  /**
   * Create the BDI controller.
   *
   * Inputs: socket, action adapter, belief base, planner, coordinator, logger,
   * loop interval, and agent name.
   * Output: `BDIAgent` instance with no loop started yet.
   * Purpose: store all dependencies needed for the repeated
   * belief-desire-intention-plan-execute cycle.
   */
  constructor({
    socket,
    actions,
    beliefs,
    planner,
    coordinator,
    logger = console,
    loopMs = 150,
    agentName = beliefs?.agentName ?? "BDI",
  }) {
    this.socket = socket;
    this.actions = actions;
    this.beliefs = beliefs;
    this.planner = planner;
    this.coordinator = coordinator;
    this.logger = logger;
    this.loopMs = loopMs;
    this.agentName = agentName;
    this.currentIntention = null;
    this.currentPlan = [];
    this.emptyPlanIntentionKey = null;
    this.running = false;
    this.planLibrary = new PlanLibrary({ beliefs, planner, logger });
  }

  /**
   * Run the BDI loop until `stop()` is called.
   *
   * Inputs: none.
   * Output: resolves only after the loop stops.
   */
  async start() {
    this.running = true;
    while (this.running) {
      await this.tick();
      await sleep(this.loopMs);
    }
  }

  stop() {
    this.running = false;
  }

  /**
   * Execute one complete BDI decision cycle.
   *
   * Inputs: none; reads and mutates the current belief/intention/plan state.
   * Output: none.
   * Sequence: decay stale beliefs -> generate options -> revise intention ->
   * replan if needed -> execute at most one primitive action.
   */
  async tick() {
    try {
      if (!this.beliefs.me || this.beliefs.map.graph.size === 0) return;

      // One BDI cycle: update stale beliefs, generate desires, revise intention,
      // then execute at most one primitive action to stay responsive to events.
      this.beliefs.decayUnseenBeliefs();
      const options = this.generateOptions();
      const newIntention = this.reviseIntentions(options);

      if (this.shouldReplan(newIntention)) {
        await this.commitIntention(newIntention);
      }

      await this.executeOneStep();
    } catch (err) {
      this.logger.error?.(err);
      this.currentPlan = [];
      this.currentIntention = null;
    }
  }

  /**
   * Convert current beliefs into ranked candidate desires.
   *
   * Inputs: none.
   * Output: sorted option list from `generateOptions`.
   */
  generateOptions() {
    return generateOptions({ beliefs: this.beliefs, coordinator: this.coordinator, agentName: this.agentName });
  }

  /**
   * Decide whether to keep the current intention or switch.
   *
   * Inputs: ranked option list.
   * Output: selected intention or `null`.
   */
  reviseIntentions(options) {
    return reviseIntentions({ currentIntention: this.currentIntention, options, beliefs: this.beliefs });
  }

  /**
   * Decide whether a selected intention needs a fresh plan.
