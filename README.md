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
