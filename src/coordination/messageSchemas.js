// Defines the JSON protocol used when the two agents coordinate through
// the in-memory coordinator or Deliveroo chat messages.
const TEAM_MESSAGE_TYPES = new Set([
  "belief_update",
  "parcel_reserved",
  "parcel_released",
  "intention_commitment",
  "mission_received",
  "mission_assignment",
  "mission_status",
  "arrived",
  "help_request",
  "strategy_update",
]);

export const makeTeamMessage = ({ type, from, to = "ALL", payload = {}, timestamp = Date.now() }) => {
  if (!TEAM_MESSAGE_TYPES.has(type)) throw new Error(`Unknown team message type: ${type}`);
  return { type, from, to, timestamp, payload };
};

export const parseTeamMessage = (raw) => {
  try {
    const message = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!message || !TEAM_MESSAGE_TYPES.has(message.type)) {
      return { ok: false, reason: "not_team_message" };
    }
    if (!message.from || !message.to) return { ok: false, reason: "missing_route" };
    return { ok: true, message };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
};
