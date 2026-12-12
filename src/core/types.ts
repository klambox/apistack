export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export interface Endpoint {
  schema_version?: 1;
  id: string;
  method: Method;
  path: string;
  summary?: string;
  description?: string;
  tags?: string[];
  status?: "draft" | "verified" | "deprecated";
  requires_human: boolean;
  safety?: "read" | "write" | "destructive";
  /** Replaces the collection base_path for this endpoint. "" means none. */
  base_path?: string;
  role?: "login" | "refresh" | "logout";
  auth?: { profile?: string; none?: boolean };
  request?: Record<string, unknown>;
  responses?: Record<string, { description?: string; schema?: object; example?: unknown }>;
  examples?: object[];
  notes?: string;
  marks?: string[];
}

/** Where requests go. `id` is the stable key credentials are stored under; `name` is only a label and may change. */
export interface Environment {
  id: string;
  name: string;
  color?: string;
  url?: string;
  /** Hidden from the UI only. Data, credentials and agent access are unchanged. */
  hidden?: boolean;
  production?: boolean;
  variables?: Record<string, string>;
}

export interface WorkspaceMeta {
  schema_version: 1;
  name: string;
  description?: string;
  environments: Environment[];
  /** Size thresholds for warnings (never errors). */
  /** `chat: false` turns off approving from an MCP client's own dialog; approvals then wait for the web UI. On by default. */
  approvals?: { chat?: boolean };
  /** How long what each run sent is kept, in days; 0 keeps it. 90 when not set. */
  history?: { keep_days?: number };
  limits?: { endpoint_file_kb?: number; workspace_kb?: number; response_chars?: number };
}

export interface Collection {
  schema_version: 1;
  /** The folder name and the stable key for logins, flows, runs and approvals. Never changes. */
  name: string;
  /** The label people see; free text, can change anytime. Falls back to name. */
  title?: string;
  description?: string;
  /** Environment id this collection currently targets in the UI. */
  environment?: string;
  /** Appended to the environment URL, for example /v2. */
  base_path?: string;
  default_auth_profile?: string;
  /** Opt-in: share the default profile's login with collections that log in at the same address. */
  share_login?: boolean;
  order?: number;
  auth_profiles?: Record<string, { type: string; login_endpoint?: string; auth_from?: string; apply?: { in?: string; name?: string; prefix?: string } }>;
}

export interface Flow {
  schema_version: 1;
  id: string;
  name?: string;
  description?: string;
  status?: string;
  marks?: string[];
  /** Reserved: the flow design is not final (data sets are planned to live with the payloads). */
  dataset?: string;
  steps: {
    id: string;
    endpoint: string;
    with?: Record<string, unknown>;
    extract?: Record<string, string>;
    assert?: { status?: number; path?: string; equals?: unknown; exists?: boolean; max_ms?: number; schema?: boolean }[];
    cleanup?: boolean;
  }[];
}

export interface InboxItem {
  schema_version: 1;
  id: string;
  created_at: string;
  actor: "human" | "ai" | "system";
  kind: "notice" | "request";
  type: string;
  target?: { collection?: string; endpoint?: string; flow?: string };
  message?: string;
  payload?: object;
  status: "new" | "seen" | "done" | "dismissed" | "needs_human";
  resolution?: { at?: string; by?: string; note?: string };
}

export interface LoadedCollection {
  meta: Collection;
  /** With every schema $ref followed. Run, validate, learn, search and cards use these. */
  endpoints: Endpoint[];
  /** The same endpoints exactly as written in their files ($ref left in). Editing and promoting work on these. Keyed by id. */
  raw: Record<string, Endpoint>;
  /** Endpoint id -> folder under endpoints/ ("" for the top level, "auth/v2" for a nested one), taken from where the file sits. */
  folders: Record<string, string>;
  /** Every folder under endpoints/, empty ones included, as "a" and "a/b" paths, sorted. */
  folderList: string[];
}

export interface LoadedWorkspace {
  root: string;
  meta: WorkspaceMeta;
  collections: LoadedCollection[];
  flows: Flow[];
  inbox: InboxItem[];
  /** Validation problems. A workspace with problems is still returned so the UI can show them. */
  problems: string[];
  /** Not errors: size limits passed, and similar. Shown by `apistack info` and in Settings. */
  warnings: string[];
}
