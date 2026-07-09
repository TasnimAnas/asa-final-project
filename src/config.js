// Central runtime configuration. Values come from .env when dotenv is installed,
// with a small fallback parser so tests can run even before npm install.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const loadEnvironment = async () => {
  try {
    await import("dotenv/config");
    return;
  } catch {
    loadLocalEnvFile();
  }
};

const loadLocalEnvFile = () => {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const envPath = path.resolve(__dirname, "../.env");
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
};

await loadEnvironment();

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
