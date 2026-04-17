// Thin connection wrapper around the course SDK. Keeping it isolated means SDK
// import/signature changes only need to be fixed in this file.
import { DjsConnect } from "@unitn-asa/deliveroo-js-sdk/client";

/**
 * Open one Deliveroo.js socket connection through the course SDK.
 *
 * Inputs: server `host`, player `token`, and optional display `name`.
 * Output: connected SDK socket/client.
 * Purpose: centralizes host normalization and credential validation before the
 * rest of the runtime attaches event handlers and emits actions.
 */
export const connectDeliveroo = ({ host, token, name }) => {
  if (!host) throw new Error("Missing DELIVEROO_HOST");
  if (!token && !name) throw new Error("Missing Deliveroo token or name");
  return DjsConnect(normalizeHost(host), token, name);
};

/**
 * Convert bare host strings into HTTP URLs accepted by the SDK.
 *
 * Inputs: raw host string from configuration.
 * Output: URL string with `http://` added when no scheme is present.
 */
export const normalizeHost = (host) => {
  if (/^https?:\/\//i.test(host)) return host;
  return `http://${host}`;
};
