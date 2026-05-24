// Starts only Agent A. Use this when testing the BDI parcel loop by itself.
import { createBdiRuntime, stopOnSignals } from "../src/main.js";

const runtime = createBdiRuntime();
stopOnSignals(runtime);
await runtime.agent.start();
