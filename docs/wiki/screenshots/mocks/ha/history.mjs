// The mock reports Europe/Berlin regardless of the Docker host's timezone.
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Berlin", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});

function reading(entity, base, date) {
  const [hours, minutes] = clock.format(date).split(":").map(Number);
  const hour = hours + minutes / 60;
  const sun = Math.PI * Math.min(1, Math.max(0, (hour - 6) / 12));
  const solar = /solar|pv/.test(entity.entity_id);

  // The canned kWh readings represent a typical day's yield. Random noise
  // on a cumulative meter looks like repeated resets, charging the family
  // for the same energy many times over. Only the daily PV meter resets.
  if (entity.attributes?.state_class === "total_increasing") {
    if (entity.attributes.unit_of_measurement !== "kWh") return base;
    if (solar) return base * (1 - Math.cos(sun)) / 2;
    // A fixed origin also makes overlapping history windows agree.
    const days = Math.floor(date.getTime() / 86400000);
    const remainder = date.getTime() - days * 86400000;
    return base * days + Math.round(base * remainder / 86400) / 1000;
  }
  if (solar) return base * Math.sin(sun);
  if (/battery_soc|batteriespeicher_ladezustand/.test(entity.entity_id)) {
    return Math.max(0, Math.min(100, base + 14 * Math.sin((hour - 10) * Math.PI / 12)));
  }
  return base * (1 + 0.08 * Math.sin(hour * Math.PI / 3));
}

export function generateHistory(entity, start, end) {
  const duration = end - start;
  if (!entity || !Number.isFinite(duration) || duration < 0) return [];

  // Use integer sample indices. An empty interval has one reading, and
  // sub-millisecond steps must never round back to the same loop counter.
  const steps = Math.min(144, duration);
  const base = Number.parseFloat(entity.state);
  return Array.from({ length: steps + 1 }, (_, index) => {
    const elapsed = steps ? Math.round(duration * index / steps) : 0;
    const date = new Date(start.getTime() + elapsed);
    const stamp = date.toISOString();
    return {
      entity_id: entity.entity_id,
      state: Number.isFinite(base)
        ? reading(entity, base, date).toFixed(3)
        : entity.state,
      attributes: entity.attributes,
      last_changed: stamp,
      last_updated: stamp,
    };
  });
}
