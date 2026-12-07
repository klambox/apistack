import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Per-user files (settings, appearance, watches, variables) go to a throwaway folder for every test file, never the real home.
process.env.APISTACK_CONFIG_DIR = mkdtempSync(join(tmpdir(), "apistack-test-cfg-"));
