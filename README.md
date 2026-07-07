# ASA Final Project

Deliveroo.js autonomous agent system with:

- Agent A: BDI parcel collection and delivery.
- Agent B: LLM mission parser and deterministic tool executor.
- Shared beliefs, pathfinding, strategy constraints, and coordination.
- PDDL problem generation with planner fallback to BFS.

## Documentation

| File | Purpose |
|---|---|
| `PROJECT_EXPLANATION.md` | Explains the game, objective, scoring, parcels, timing, and BDI/LLM/PDDL approach. |
| `CONTROL_FLOW.md` | Full runtime control flow for BDI, LLM, PDDL, event handling, planning, execution, and failure handling. |
| `oral.md` | Oral exam notes with design decisions, techniques, and implementation tradeoffs. |

## Setup

### 1. Start Deliveroo.js

Start the Deliveroo.js game server in a separate terminal first.

If the server repository is next to this project:

```bash
cd ../Deliveroo.js
npm install
npm run build
npm start
```

Then open:

```text
http://localhost:8080
```

Create two player tokens from the browser UI:

- one token for `BDI_Agent`
- one token for `LLM_Agent`

### 2. Configure this project

From this project folder:

```bash
cd asa-final-project
cp .env.example .env
```

Edit `.env` and fill in:

```env
DELIVEROO_HOST=http://localhost:8080
BDI_TOKEN=your_bdi_token
LLM_TOKEN=your_llm_token
BDI_NAME=BDI_Agent
LLM_NAME=LLM_Agent

OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_API_KEY=your_openai_api_key_here
OPENAI_MODEL=gpt-5.4-mini
```

Keep this default unless you have configured a PDDL planner service:

```env
PDDL_PLANNER_MODE=disabled
```

### 3. Install dependencies

```bash
npm install
```

### 4. Verify the code

```bash
npm run check
npm test
npm run planner:demo
```

Expected result:

- `npm run check` syntax-checks all source files.
- `npm test` runs the unit tests (44/44 passing).
- `npm run planner:demo` prints a generated Deliveroo PDDL domain/problem and translated primitive actions.

### 5. Run one agent

Run only the BDI agent:

```bash
npm run start:bdi
```

Run only the LLM mission agent:

```bash
npm run start:llm
```

### 6. Run the two-agent team

Run both agents together:

```bash
npm run start:team
```

Use this for the final two-agent behavior because both agents share the coordinator and reservation table in the same process.

The default planner mode is `disabled`, so the BDI agent falls back to BFS until a PDDL service is configured.

### 7. Run an agent with the PDDL planner enabled

By default the live agents plan with BFS. To have the BDI agent use the PDDL
planner for pickup-and-deliver plans, set the planner mode when launching. The
`online` mode uses the built-in `planning.domains` solver (needs network
access); if the planner is unreachable, times out, or returns no plan, the agent
falls back to BFS automatically, so it never stalls.

```bash
# Course online solver
PDDL_PLANNER_MODE=online npm run start:bdi
PDDL_PLANNER_MODE=online npm run start:team

# Local HTTP planner service included in this repo
npm run start:planner-http
PDDL_PLANNER_MODE=http PDDL_PLANNER_URL=http://localhost:5001/plan npm run start:bdi
```

You can also set `PDDL_PLANNER_MODE` in `.env` instead of on the command line.

### Map mechanics the agents handle

The agents are written for the full range of Deliveroo maps used in the course:

- **Walls (`0`)** and normal/spawn/delivery tiles (`3` / `1` / `2`).
- **Crates (`5` / `5!`)** — pushable obstacles. The agent routes around them and
  pushes only when the tile beyond is a free crate channel (matching the server).
- **One-way tiles (`↑ ↓ ← →`)** — the map graph is directed, so the agent never
  plans a move that enters a one-way tile against its arrow.

## Validation Status

Verified with `npm test` (44/44) and live runs against a local Deliveroo.js
server on the `crates_one_way` map:

| Check | Result |
|---|---|
| `npm run check` | source files syntax-checked |
| `npm test` | 44/44 unit tests passing |
| `npm run planner:demo` | Valid PDDL domain/problem + 6-step primitive plan |
| Solo BDI run (`start:bdi`) | Picks up and delivers on both crate and one-way maps |
| Team run (`start:team`) | BDI + LLM share one coordinator; delivers, no errors |
| Crate maps (`crates_one_way`) | Agent routes around crates and pushes them along `5` channels |
| One-way maps (`↑ ↓ ← →` tiles) | Directed map graph; move failures dropped from 164 to 2 |
| Level 2 strategy | Rule issued by the LLM agent propagates to the BDI agent |
| Assist missions | Completed and cleared, so the BDI loop never gets stuck |

To reproduce, start the Deliveroo.js server, create two player tokens, fill in
`.env`, then run `npm test` and `npm run start:team`.

## PDDL Planner Modes

The project includes PDDL integration even when no external planner is running.

Planner config is controlled by `.env`:

```env
PDDL_PLANNER_MODE=disabled
PDDL_PLANNER_URL=http://localhost:5001/plan
```

Supported modes:

| Mode | Meaning |
|---|---|
| `disabled` | Do not call an external planner. Generate PDDL-capable plans through BFS fallback. |
| `online` | Use the built-in `planning.domains` online solver. Requires network access. |
| `http` | POST `{ domain, problem }` to `PDDL_PLANNER_URL`. A local `/plan` service is included via `npm run start:planner-http`. |
| `local` | Placeholder mode; local binary integration is not configured. |

To test generated PDDL without a planner, `planner:demo` prints a synthetic
domain/problem and the translated primitive actions (it always uses a built-in
sample plan, so `PDDL_PLANNER_MODE` has no effect on it):

```bash
npm run planner:demo
```

To exercise a real planner, run a live agent with the mode set:

```bash
PDDL_PLANNER_MODE=online npm run start:bdi
```

Or run the local HTTP planner service and point an agent at it:

```bash
npm run start:planner-http
PDDL_PLANNER_MODE=http PDDL_PLANNER_URL=http://localhost:5001/plan npm run start:bdi
```

During normal agent runs, if the PDDL planner is unavailable or returns no plan, the agents continue with BFS fallback.

## Command Summary

| Command | Purpose |
|---|---|
| `npm run check` | Syntax-check all JavaScript files. |
| `npm test` | Run unit tests. |
| `npm run planner:demo` | Show generated PDDL and primitive action translation. |
| `npm run start:planner-http` | Start the local HTTP `/plan` wrapper around the built-in online solver. |
| `npm run start:bdi` | Run Agent A only. |
| `npm run start:llm` | Run Agent B only. |
| `npm run start:team` | Run both agents together. |
