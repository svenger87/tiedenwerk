/**
 * Whether Home Assistant asks for a code before it carries out this service.
 *
 * Tiedenwerk sends none (RFC-008 §6). That does not make the control useless:
 * a default code can be saved on the entity in Home Assistant, which then
 * fills it in itself. The attributes read the same either way, so the control
 * stays usable, says what it depends on, and a refusal says why.
 */
export function serviceNeedsCode(
  domain: string,
  service: string,
  attributes: Record<string, unknown> | undefined,
): boolean {
  if (!attributes) return false;
  const hasFormat = typeof attributes.code_format === "string" && attributes.code_format !== "";
  if (domain === "lock") return hasFormat;
  if (domain !== "alarm_control_panel") return false;
  // Arming has a switch of its own; disarming goes by the format alone.
  return service === "alarm_disarm" ? hasFormat : attributes.code_arm_required === true;
}
