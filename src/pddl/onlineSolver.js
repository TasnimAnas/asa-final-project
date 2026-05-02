import { sleep } from "../core/time.js";

const DEFAULT_PAAS_HOST = process.env.PAAS_HOST || "https://solver.planning.domains:5001";
const DEFAULT_PAAS_PATH = process.env.PAAS_PATH || "/package/dual-bfws-ffparser/solve";

const assertPddlString = (value, name) => {
  if (typeof value !== "string" && !(value instanceof String)) {
    throw new Error(`${name} is not a string`);
  }
};

export const onlineSolver = async (pddlDomain, pddlProblem, options = {}) => {
  const host = options.host || DEFAULT_PAAS_HOST;
  const path = options.path || DEFAULT_PAAS_PATH;
  const pollMs = Number(options.pollMs || 100);

  const responseCheckUrl = await postRequest(String(host), String(path), String(pddlDomain), String(pddlProblem));
  const json = await getResult(responseCheckUrl, pollMs);
  return parsePlan(json);
};

const postRequest = async (host, path, pddlDomain, pddlProblem) => {
  assertPddlString(pddlDomain, "pddlDomain");
  assertPddlString(pddlProblem, "pddlProblem");

  const res = await fetch(host + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ domain: pddlDomain, problem: pddlProblem, number_of_plans: "1" }),
  });

  if (res.status !== 200) {
    throw new Error(`Error at ${host + path} ${await res.text()}`);
  }

  const json = await res.json();
  if (!json?.result) throw new Error(`No value "result" from ${host + path}`);
  return host + json.result;
};

const getResult = async (responseCheckUrl, pollMs) => {
  while (true) {
    const res = await fetch(responseCheckUrl, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });

    if (res.status !== 200) {
      throw new Error(`Received HTTP error from ${responseCheckUrl} ${await res.text()}`);
    }

    const json = await res.json();
    if (json?.status === "PENDING") {
      await sleep(pollMs);
      continue;
    }

    if (json?.status !== "ok") throw new Error(`Invalid 'status' in response body from ${responseCheckUrl}`);
    if (!json?.result) throw new Error(`No 'result' in response body from ${responseCheckUrl}`);
    if (!("stdout" in json.result)) throw new Error(`No 'result.stdout' in response from ${responseCheckUrl}`);
    return json;
  }
};

export const parsePlan = (json) => {
  let lines = json?.result?.output?.plan ? json.result.output.plan.split("\n") : [];

  if (json?.result?.stdout?.split("\n").includes(" --- OK.")) {
    lines = lines.map((line) => line.replace("(", "").replace(")", "").split(" ")).slice(0, -1);
  } else if (json?.result?.call?.split(" ").includes("delfi") && json?.result?.stdout?.split("\n").includes("Solution found.")) {
    lines = lines.map((line) => line.replace("(", "").replace(")", "").split(" ")).slice(0, -1);
  } else if (lines.includes("Problem Solved")) {
    const startIndex = lines.indexOf("Problem Solved") + 1;
    const endIndex = lines.findIndex((line) => line.includes("Plan-Length"));
    lines = lines.slice(startIndex, endIndex).map((line) => line.replace("(", "").replace(")", "").split(" ").slice(1));
  } else if (json?.result?.call?.split(" ").includes("optic") && lines.includes(";;;; Solution Found")) {
    const startIndex = lines.indexOf(";;;; Solution Found") + 1;
    lines = lines.slice(startIndex + 3).map((line) => line.replace("(", "").replace(")", "").split(" ").slice(1, -1)).slice(0, -1);
  } else if (json?.result?.call?.split(" ").includes("lama-first") && json?.result?.stdout?.split("\n").includes("Solution found.")) {
    const sas = json.result.output?.sas_plan;
    if (typeof sas !== "string") return undefined;
    lines = sas.split(";")[0].split("\n").map((line) => line.replace("(", "").replace(")", "").split(" ")).slice(0, -1);
  } else {
    return undefined;
  }

  const plan = [];
  for (const line of lines) {
    let [action = "", ...args] = line;
    // Some planners prefix each action with a timestep token like "0" or "0:";
    // drop it so the first token is the action name (move/pickup/putdown).
    if (/^\d+:?$/.test(action)) [action = "", ...args] = [args[0] ?? "", ...args.slice(1)];
    plan.push({ parallel: false, action, args });
  }
  return plan;
};
