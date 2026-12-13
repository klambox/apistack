import type { Endpoint, Flow, LoadedWorkspace } from "../core/types.js";

/** Turns an external source (OpenAPI, HAR, curl, ...) into draft endpoints. Everything it makes has `status: draft`. */
export interface Importer {
  id: string;
  /** Short description shown in the UI and to the agent. */
  describe(): string;
  canHandle(input: { name: string; content: string }): boolean;
  import(input: { name: string; content: string }): { endpoints: Endpoint[]; warnings: string[] };
}

/** Produces an artifact from a flow, for example a JMeter .jmx plan. Secrets must be placeholders. */
export interface Exporter {
  id: string;
  describe(): string;
  export(args: { workspace: LoadedWorkspace; flow: Flow; options?: Record<string, unknown> }): { filename: string; content: string };
}
