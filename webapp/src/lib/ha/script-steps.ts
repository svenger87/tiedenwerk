/**
 * The steps of a Home Assistant script, as far as a rule needs to know which
 * parts of its configuration are steps at all.
 */

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What is beside a script's steps, not among them: an event's own "action" field is no step. */
export const NOT_STEPS: ReadonlySet<string> = new Set([
  "trigger", "triggers", "wait_for_trigger", "condition", "conditions", "data", "data_template", "target",
  "event_data", "event_data_template", "variables", "trigger_variables", "fields", "metadata", "for_each",
]);

/** Services that hand something on without saying what happens then. */
const HANDS_ON = /^\s*(?:shell_command|rest_command|mqtt)\./i;

/**
 * Does this script run a shell or REST command, send something over MQTT or
 * fire an event? What follows is not in the script, so the settings point it
 * out for "Also ask for the PIN for…". A hint only: nothing asks because of it.
 */
export function hasBlindStep(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasBlindStep);
  if (!isObject(node) || node.enabled === false) return false;
  if ([node.action, node.service].some((name) => typeof name === "string" && HANDS_ON.test(name))) return true;
  // `{ event: "open_gate" }` fires one. As a trigger or condition it only waits.
  if (typeof node.event === "string") return true;
  return Object.entries(node).some(([key, value]) => !NOT_STEPS.has(key) && typeof value === "object" && hasBlindStep(value));
}
