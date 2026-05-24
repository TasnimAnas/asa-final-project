// Starts only Agent B. Use this when testing mission parsing and LLM tools alone.
import { createLlmRuntime, stopOnSignals } from "../src/main.js";

const runtime = createLlmRuntime();
stopOnSignals(runtime);
await runtime.agent.start();
