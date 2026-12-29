/** Visitor Verdict browser classes, phases and page-marker operators; nothing else is forwarded. */
const classes = ["human", "suspicious", "automated", "declared_agent"];
const phases = ["initial", "final", "agent"];
const agents = ["openai", "anthropic"];
/** `traffic_agent_claim` values; `fingerprint` is the probabilistic Meta Muse hint. */
export const trafficClaims = ["dom_marker", "dom_host", "fingerprint"];
/**
 * `traffic_class`, and `traffic_phase` only with a valid class, or nothing. `traffic_agent`
 * only with `declared_agent`, the only class the detector reports a declared operator with.
 * The one exception is the pair `meta` / `fingerprint` on `suspicious` or `automated`.
 * Each value must match its list exactly; an unknown one is dropped on its own.
 */
export function trafficFields(
  trafficClass: unknown,
  phase: unknown,
  agent?: unknown,
  claim?: unknown,
) {
  const fields: Record<string, string> = {};
  if (classes.includes(trafficClass as string)) {
    fields.traffic_class = trafficClass as string;
    if (phases.includes(phase as string)) fields.traffic_phase = phase as string;
    if (trafficClass === "declared_agent" && agents.includes(agent as string))
      fields.traffic_agent = agent as string;
    if (fields.traffic_agent && ["dom_marker", "dom_host"].includes(claim as string))
      fields.traffic_agent_claim = claim as string;
    if (
      (trafficClass === "suspicious" || trafficClass === "automated") &&
      agent === "meta" &&
      claim === "fingerprint"
    ) {
      fields.traffic_agent = agent;
      fields.traffic_agent_claim = claim;
    }
  }
  return fields;
}

/** Dedicated publications require a current phase; legacy detector events remain passive. */
export function trafficUpdateFields(params: unknown) {
  if (!params || typeof params !== "object" || Array.isArray(params)) return;
  const input = params as Record<string, unknown>;
  const fields = trafficFields(
    input.traffic_class,
    input.traffic_phase,
    input.traffic_agent,
    input.traffic_agent_claim,
  );
  if (!fields.traffic_class || !["final", "agent"].includes(fields.traffic_phase ?? "")) return;
  if (
    fields.traffic_phase === "agent" &&
    (fields.traffic_class !== "declared_agent" || !fields.traffic_agent)
  )
    return;
  if (["consent", "late"].includes(input.traffic_replay as string))
    fields.traffic_replay = input.traffic_replay as string;
  if (
    fields.traffic_replay === "late" &&
    (fields.traffic_phase !== "final" || fields.traffic_class !== "suspicious")
  )
    return;
  for (const key of ["page_location", "page_title", "page_referrer"])
    if (typeof input[key] === "string") fields[key] = input[key];
  return fields;
}
