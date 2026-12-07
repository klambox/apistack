import type { Endpoint, Environment } from "./types.js";

export type GateDecision =
  | { allowed: true; needsApproval: boolean; reason: string }
  | { allowed: false; reason: string };

/**
 * Decides whether a run needs a human, and whether an AI agent may request it at all.
 *
 * Fail-closed: a missing or non-boolean requires_human counts as true.
 * Only reads in a non-production environment may skip approval.
 */
export function decide(endpoint: Pick<Endpoint, "requires_human" | "safety" | "role">, env: Pick<Environment, "production">): GateDecision {
  // Login endpoints are human-only, whatever their flags say.
  if (endpoint.role === "login") {
    return { allowed: false, reason: "Login endpoints can only be run by a human from the Auth page." };
  }
  if (env.production === true) {
    return { allowed: true, needsApproval: true, reason: "Production environment always needs approval." };
  }
  if (endpoint.requires_human !== false) {
    return { allowed: true, needsApproval: true, reason: "Endpoint requires a human." };
  }
  // requires_human is explicitly false: honour it only for declared reads.
  if (endpoint.safety !== "read") {
    return { allowed: true, needsApproval: true, reason: "requires_human is false but the endpoint is not declared as a read." };
  }
  return { allowed: true, needsApproval: false, reason: "Declared read in a non-production environment." };
}
