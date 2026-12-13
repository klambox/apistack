/**
 * A payload is a file the AI can read, so a request that holds something like a password is asked about before it is written there.
 * The same words the Watch panel goes by.
 */
import { confirmRemove } from "./modal.js";

const SECRET = /pass(word|wd)?|token|secret|authorization|api[-_]?key|cookie|credential|session/i;
const holds = (v, isSecret) => !!v && typeof v === "object" && Object.entries(v).some(([k, x]) => ((SECRET.test(k) || isSecret(k)) && x !== "" && x !== null) || holds(x, isSecret));

/** Resolves true when the request may be saved. `isSecret` adds the fields an endpoint declares as secret under other names. */
export const mayKeep = (request, isSecret = () => false) => (!holds(request, isSecret) ? Promise.resolve(true) : new Promise((resolve) => confirmRemove({
  title: "Save a secret in the workspace?", action: "Save", keep: "Cancel",
  text: "This request holds a field that reads like a password or a token. A payload is saved exactly as written, in your workspace files, and your AI can read the file.",
  run: () => resolve(true), onKeep: () => resolve(false),
})));
