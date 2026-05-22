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
