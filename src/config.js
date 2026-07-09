// Central runtime configuration. dotenv loads variables from .env into process.env.
import "dotenv/config";

export const config = {
  deliveroo: {
    host: process.env.DELIVEROO_HOST || "http://localhost:8080",
    bdiToken: process.env.BDI_TOKEN,
    llmToken: process.env.LLM_TOKEN,
    bdiName: process.env.BDI_NAME || "BDI_Agent",
    llmName: process.env.LLM_NAME || "LLM_Agent",
  },
  llm: {
    baseURL: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
    apiKey: process.env.OPENAI_API_KEY,
    model: process.env.OPENAI_MODEL || "gpt-5.4-mini",
    temperature: Number(process.env.LLM_TEMPERATURE || 0.1),
  },
  planner: {
    mode: process.env.PDDL_PLANNER_MODE || "disabled",
    url: process.env.PDDL_PLANNER_URL || "http://localhost:5001/plan",
  },
  runtime: {
    loopMs: Number(process.env.AGENT_LOOP_MS || 150),
    maxMoveRetries: Number(process.env.MAX_MOVE_RETRIES || 3),
    logLevel: process.env.LOG_LEVEL || "info",
    // Max number of parcels the pickup-chain lookahead evaluates before delivery.
    maxPickupChain: Number(process.env.AGENT_MAX_CHAIN || 3),
  },
};
