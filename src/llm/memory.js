// Rolling memory for Agent B. It keeps only compact summaries and recent tool
// outputs so prompts stay short and useful.
const MAX_HISTORY = 50;

export class LlmMemory {
  constructor() {
    this.activeMission = null;
    this.missionHistory = [];
    this.currentPlan = [];
    this.toolOutputs = [];
    // Bounded retry counter for the active mission's tool plan.
    this.failures = 0;
  }

  setActiveMission(mission) {
    // A newly arriving mission supersedes any in-flight one. The previous mission
    // is recorded with a terminal status instead of being silently dropped.
    if (this.activeMission) {
      this.activeMission.status = this.activeMission.status ?? "superseded";
      this.#archive(this.activeMission);
    }
    this.activeMission = mission;
    this.currentPlan = [];
    this.failures = 0;
  }

  completeActiveMission(status = "completed") {
    if (this.activeMission) {
      this.activeMission.status = status;
      this.#archive(this.activeMission);
    }
    this.activeMission = null;
    this.currentPlan = [];
    this.failures = 0;
  }

  recordFailure() {
    this.failures += 1;
    return this.failures;
  }

  setPlan(toolCalls) {
    this.currentPlan = [...(toolCalls ?? [])];
  }

  nextToolCall() {
    return this.currentPlan.shift() ?? null;
  }

  addToolOutput(toolCall, result) {
    this.toolOutputs.push({ timestamp: Date.now(), toolCall, result });
    if (this.toolOutputs.length > 50) this.toolOutputs.shift();
  }

  #archive(mission) {
    this.missionHistory.push(mission);
    if (this.missionHistory.length > MAX_HISTORY) this.missionHistory.shift();
  }
}
