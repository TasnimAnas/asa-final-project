// Starts both agents in one Node.js process with a shared in-memory coordinator.
import { createTeamRuntime, stopOnSignals } from "../src/main.js";

const runtime = createTeamRuntime();
stopOnSignals(runtime.bdi, runtime.llm);
await Promise.all([runtime.bdi.agent.start(), runtime.llm.agent.start()]);
