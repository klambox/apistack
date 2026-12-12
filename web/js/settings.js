import { el, api, toast, envDot, icon, store, dot } from "./dom.js";
import { openModal, enterTakes } from "./modal.js";
import { selectField } from "./dropdown.js";
import { environmentsPanel } from "./env.js";
import { openLogin, statusKind, logout } from "./auth.js";
import { S, reload, refreshAll, counterMode, setCounterMode, colLabel } from "./state.js";
import { refreshLock } from "./lock.js";

// Sorted A to Z so a tab is where you expect it.
const TABS = [["appearance", "Appearance"], ["environments", "Environments"], ["tokens", "Tokens"], ["workspace", "Workspace"]];
const STATUS = { logged_in: "token ok", not_logged_in: "logged out", expired: "expired", no_credential_needed: "no login needed" };

/** Settings, as one dialog with a tab per topic. Per-user options live outside the workspace, so the agent cannot edit them. */
export function openSettings(tab = "appearance") {
  const panel = el("div", { class: "set-panel scroll" });
  const nav = el("div", { class: "set-nav", role: "tablist" });
  let current = tab;
  const show = async (id) => {
    current = id;
    nav.replaceChildren(...TABS.map(([t, label]) => el("button", { type: "button", role: "tab", "aria-selected": String(t === id), onclick: () => show(t) }, label)));
    panel.replaceChildren(el("div", { class: "hint" }, "Loading…"));
    const node = id === "environments" ? environmentsPanel() : id === "tokens" ? await tokensPanel(() => show("tokens")) : id === "appearance" ? appearancePanel() : await workspacePanel();
    if (current === id) panel.replaceChildren(node);
  };
  openModal({ title: "Settings", width: 780, height: 470, body: el("div", { class: "settings" }, nav, panel), actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Close")] });
  show(tab);
}

const row = (label, value, hint) => el("div", { class: "set-row" }, el("div", { class: "lbl" }, label), value, hint ? el("div", { class: "hint" }, hint) : null);
const pathText = (p) => el("div", { class: "mono ell path-line", title: p }, el("bdi", {}, p));   // paths are identified by their tail, so ellipsize from the start

/** The named theme is per browser, like the other UI state, so it is not part of the workspace. Dark and light stay a separate switch in the header. */
// Sorted A to Z. Neon is the default.
const THEMES = [
  ["honey", "Honey", "Warm amber-brown surfaces and a golden honey accent."],
  ["matcha", "Matcha", "Warm olive surfaces and a soft matcha-green accent."],
  ["mono", "Mono", "Pure greys: white on black in dark mode, black on white in light mode. Status colours keep a muted hue so they still mean something."],
  ["neon", "Neon", "Colourful and energetic: deep violet surfaces, full-saturation colours, and an accent and background you choose."],
  ["ocean", "Ocean", "Deep sea-blue surfaces and a clear ocean-blue accent."],
];
const T = () => window.apistackTheme;
const shaped = (v) => /^#[0-9a-f]{6}$/i.test(v);

/**
 * One colour setting: a "Default" chip, round swatches from the engine's preset table, and a hex box. `key` is the field in this theme's
 * look (accent, bgDark, bgLight). Typing a hex applies it live without redrawing, so the box keeps focus; a swatch click redraws.
 * `check` may refuse a typed colour (a background must suit the text), with `why` as the reason.
 */
function pickRow({ label, table, key, hint, check, why, redraw }) {
  const cur = () => T().look()[key];
  const note = el("span", { class: "hint" }, hint);
  const hex = el("input", { class: "acc-hex", placeholder: "#rrggbb", maxlength: "7", "aria-label": `${label} as hex`, spellcheck: "false", value: String(cur() ?? "").startsWith("#") ? cur() : "" });
  hex.addEventListener("input", () => {
    const v = (hex.value.startsWith("#") ? hex.value : "#" + hex.value).trim();
    const ok = shaped(v) && (!check || check(v));
    hex.classList.toggle("invalid", hex.value !== "" && !ok);
    note.textContent = shaped(v) && !ok ? why : hint;
    if (ok) { T().set({ [key]: v }); for (const b of group.querySelectorAll("button")) b.setAttribute("aria-pressed", "false"); }
  });
  const group = el("div", { class: "acc-grid", role: "group", "aria-label": label },
    el("button", { type: "button", class: "chip acc-def", "aria-pressed": String(!cur()), onclick: () => { T().set({ [key]: undefined }); redraw(); } }, "Default"),
    ...table.map(([id, name, hexv]) => el("button", { type: "button", class: "acc-sw", title: name, "aria-label": name, style: `background:${hexv}`, "aria-pressed": String(cur() === id), onclick: () => { T().set({ [key]: id }); redraw(); } })),
    hex);
  return row(label, group, note);
}

/** A slider with its value written beside it. It applies while dragging and saves on release; the panel is not redrawn, or the drag would break. */
function sliderRow({ label, key, min, max, fallback, fmt, hint }) {
  const start = T().look()[key] ?? fallback;
  const input = el("input", { type: "range", class: "rng", min: String(min), max: String(max), step: "1", value: String(start), "aria-label": label });
  const val = el("span", { class: "rng-val" }, fmt(start));
  input.addEventListener("input", () => { val.textContent = fmt(Number(input.value)); T().set({ [key]: Number(input.value) }, false); });
  input.addEventListener("change", () => T().save());
  return row(label, el("div", { class: "rng-row" }, input, val), hint);
}

function appearancePanel() {
  const current = () => THEMES.find((t) => t[0] === document.documentElement.dataset.skin)?.[0] ?? "neon";
  const box = el("div", { class: "set-list" });
  const draw = () => {
    const neon = current() === "neon", mono = current() === "mono";
    const pc = mono ? { ...T().PALETTE, ...T().PALETTE.mono } : T().PALETTE;
    // Text size: a percentage kept in localStorage, which prefs.js sends to the per-user appearance file. The stylesheet multiplies every text size by --fs.
    const FONT_DEFAULT = 120;   // the middle of 90 to 150
    const fontNow = () => { const v = store.get("fontSize", FONT_DEFAULT); return typeof v === "number" && v >= 90 && v <= 150 ? v : FONT_DEFAULT; };
    const setFont = (v) => { if (v === FONT_DEFAULT) { try { localStorage.removeItem("apistack.fontSize"); } catch { /* blocked */ } } else store.set("fontSize", v); document.documentElement.style.setProperty("--fs", String(v / 100)); };
    const fontInput = el("input", { type: "range", class: "rng", min: "90", max: "150", step: "5", value: String(fontNow()), "aria-label": "Font size" });
    const fontVal = el("span", { class: "rng-val" }, fontNow() + "%");
    fontInput.addEventListener("input", () => { fontVal.textContent = fontInput.value + "%"; setFont(Number(fontInput.value)); });
    fontInput.addEventListener("change", () => draw());   // redraw so Reset enables or disables
    box.replaceChildren(
      row("Theme", el("div", { class: "row", role: "group", "aria-label": "Theme" }, ...THEMES.map(([id, name]) =>
        el("button", { type: "button", class: "chip skin-opt", "aria-pressed": String(current() === id), onclick: () => { document.documentElement.dataset.skin = id; store.set("skin", id); draw(); } },
          el("span", { class: `skin-sw sw-${id}`, "aria-hidden": "true" }, el("i"), el("i"), el("i")), name))),
        THEMES.find((t) => t[0] === current())[2] + " Saved in this browser; dark or light is the sun/moon button in the header. Each theme keeps its own settings below."),
      ...(neon ? [pickRow({ label: "Accent", table: pc.accent, key: "accent", redraw: draw, hint: "Pick one, or type any hex colour. In light mode it is darkened for you so white text stays readable. Green and red sit close to the success and error colours." })] : []),
      pickRow({ label: "Dark background", table: pc.bgDark, key: "bgDark", redraw: draw, check: (v) => T().validBg(v, "dark") && (!mono || T().isNeutral(v)), why: mono ? "Mono needs a neutral grey, dark enough for the light text. Try #141414." : "That colour is too light for the light text in dark mode. Try a darker one.", hint: "Panels, borders and code boxes follow from it. Dark colours work best." }),
      pickRow({ label: "Light background", table: pc.bgLight, key: "bgLight", redraw: draw, check: (v) => T().validBg(v, "light") && (!mono || T().isNeutral(v)), why: mono ? "Mono needs a neutral grey, pale enough for the dark text. Try #ececec." : "That colour is too dark for the dark text in light mode. Try a paler one.", hint: "Panels, borders and code boxes follow from it. Pale colours work best." }),
      ...(neon
        ? [sliderRow({ label: "Glow", key: "glow", min: 0, max: 100, fallback: T().GLOW_DEFAULT, fmt: (v) => `${v}%`, hint: "How strongly the accent glows on the name, buttons, selected chips, tabs and focus. 0 turns it off." })]
        : [...(mono ? [sliderRow({ label: "Saturation", key: "sat", min: T().MONO_SAT_RANGE[0], max: T().MONO_SAT_RANGE[1], fallback: 0, fmt: (v) => `${v}`, hint: "0 is pure black and white. Raising it brings back the colour of success, error, warning and the code highlighting." })] : [sliderRow({ label: "Saturation", key: "sat", min: T().SAT_RANGE[0], max: T().SAT_RANGE[1], fallback: 0, fmt: (v) => (v > 0 ? "+" : "") + v, hint: "How vivid the accent, the syntax colours and the background tint are. Success, error and warning colours keep their meaning and are not changed." })]),
           sliderRow({ label: "Brightness", key: "bri", min: T().BRI_RANGE[0], max: T().BRI_RANGE[1], fallback: 0, fmt: (v) => (v > 0 ? "+" : "") + v, hint: "Moves the backgrounds and panels lighter or darker. Text stays readable: it will not go past the contrast limit." })]),
      row("Reset", el("button", { type: "button", class: "ghost", onclick: () => { T().reset(); draw(); } }, `Reset ${THEMES.find((t) => t[0] === current())[1]}`), "Puts this theme's colours back to its defaults."),
      row("Font size", el("div", { class: "rng-row" }, fontInput, fontVal, el("button", { type: "button", class: "ghost", disabled: fontNow() === FONT_DEFAULT ? true : null, onclick: () => { setFont(FONT_DEFAULT); draw(); } }, "Reset")),
        "How big the text is, from 90% to 150%; 120% in the middle is the default. It scales the whole interface's text; the buttons and rows keep their size. Saved with your appearance, so every workspace uses it."),
      row("Number on each row", el("div", { class: "row", role: "group", "aria-label": "Number on each row" }, ...[["history", "Run history"], ["items", "Items inside"]].map(([id, name]) =>
        el("button", { type: "button", class: "chip", "aria-pressed": String(counterMode() === id), onclick: () => { setCounterMode(id); draw(); } }, name))),
        "Run history counts the run results this browser holds: an endpoint's own, and a folder's total below it. Items inside counts the endpoints in a folder, subfolders included, and endpoints show no number. Saved in this browser."),
    );
  };
  draw();
  return box;
}

async function workspacePanel() {
  const s = await api("/api/ui/settings");
  const err = el("div", { class: "chip fail hidden", style: "height:auto;white-space:normal;border-radius:6px" });
  const input = el("input", { class: "mono-input", placeholder: "/path/to/workspace", "aria-label": "Workspace folder", autocomplete: "off", spellcheck: "false" });

  async function open(path, create = false) {
    err.classList.add("hidden");
    try {
      const r = await api("/api/ui/workspace/open", { path, create });
      if (r.status === "needs_create") return confirmCreate(r.path);
      if (r.status === "same") return toast("That is the workspace you already have open.");
      toast("Opening the workspace…", "ok");
      setTimeout(() => { location.href = r.url; }, 300);   // a new server with a new session token took over
    } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
  }
  const openTyped = () => input.value.trim() && open(input.value.trim());
  input.addEventListener("keydown", (e) => { if (enterTakes(e)) openTyped(); });
  const confirmCreate = (path) => openModal({
    title: "Create a workspace here?",
    body: el("p", {}, `${path} is empty. Create a workspace in it? This writes apistack.yaml with dev, staging and production environments, plus empty collections and inbox folders. Nothing else is touched.`),
    actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: () => { close(); open(path, true); } }, "Create and open")],
  });

  const KEEP = [[30, "30 days"], [90, "90 days"], [180, "6 months"], [365, "1 year"], [0, "Never delete"]];
  const known = KEEP.some(([d]) => d === s.history_keep_days) ? KEEP : [...KEEP, [s.history_keep_days, `${s.history_keep_days} days`]];
  const keep = selectField(known.map(([d, label]) => ({ value: String(d), label })), String(s.history_keep_days), async (value) => {
    try { await api("/api/ui/history-keep", { days: Number(value) }); await reload({ force: true }); toast("Saved", "ok"); }
    catch (e) { toast(e.message, "fail"); }
  });

  return el("div", { class: "set-body" },
    row("Current workspace", pathText(s.workspace), "Collections, endpoints, the inbox and the audit log live in this folder. It is plain files you can keep in git. Logins are never stored in it."),
    s.recent.length ? row("Recent", el("div", { class: "set-list" }, ...s.recent.map((p) => el("button", { type: "button", class: "ghost path-btn", title: `Open ${p}`, onclick: () => open(p) }, pathText(p)))), null) : null,
    row("Open another workspace", el("div", { class: "row nowrap" }, input, el("button", { type: "button", class: "primary", onclick: openTyped }, "Open")),
      "Type or paste a folder. An empty folder can be turned into a new workspace. Opening another one restarts the tool's server and reloads this page there; the old address stops working."),
    err,
    row("Keep history", keep.node, "What each run sent, kept under history/ in this workspace exactly as sent. It can hold passwords, so it is left out of git. Entries not used for this long are deleted. Deleted endpoints, payloads and history stay in .trash for 30 days at most."),
    row("Problems in the files", s.problems.length ? el("div", { class: "set-list" }, ...s.problems.map((p) => el("div", { class: "chip fail", style: "height:auto;white-space:normal;border-radius:6px" }, p))) : el("div", { class: "chip ok" }, "None"), null),
    // Not errors: the files load fine, they are just big enough to slow every request. Orange, the "differs from default" hue.
    s.warnings?.length ? row("Warnings", el("div", { class: "set-list" }, ...s.warnings.map((p) => el("div", { class: "chip warn", style: "height:auto;white-space:normal;border-radius:6px" }, p))), "These do not stop anything. Limits come from limits: in apistack.yaml.") : null);
}

async function tokensPanel(refresh) {
  const [rows, set] = await Promise.all([api("/api/ui/auth-status"), api("/api/ui/settings")]);
  const st = set.storage;
  const envName = (id) => S.envs.find((e) => e.id === id);
  const byCol = new Map();
  for (const r of rows) { const k = `${r.collection} · ${r.profile}`; (byCol.get(k) ?? byCol.set(k, []).get(k)).push(r); }
  const groups = [...byCol.entries()].map(([title, list]) => el("section", { class: "set-card" },
    el("h4", {}, title),
    el("div", { class: "tok-grid" }, ...list.map((r) => {
      const e = envName(r.env);
      const ok = r.status === "logged_in";
      const detail = r.from ? `uses the login of ${r.from.split("/")[0]}` : STATUS[r.status] + (r.expires_at && ok ? ` · until ${new Date(r.expires_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}` : "") + (r.shared_with ? ` · shared with ${r.shared_with.map(colLabel).join(", ")}` : "");
      const canAct = !r.from && r.status !== "no_credential_needed";
      return el("div", { class: "tok-row" },
        el("span", { class: "tok-env" }, envDot(e), el("span", { class: "ell" }, (e?.name ?? r.env) + (e?.hidden ? " (hidden)" : ""))),
        el("span", { class: "tok-state" }, dot(statusKind(r.status), detail), el("span", { class: "ell", title: detail }, detail)),
        el("span", { class: "tok-act" },
          canAct ? el("button", { type: "button", onclick: () => openLogin(r.collection, S.cols.find((c) => c.name === r.collection)?.profiles.find((p) => p.name === r.profile), { env: r.env, paste: true, onDone: refresh }) }, "Paste token") : null,
          ok && !r.from ? el("button", { type: "button", class: "ghost", onclick: () => logout(r.collection, { name: r.profile, shared_with: { [r.env]: r.shared_with } }, r.env, refresh) }, "Log out") : el("span")));
    }))));

  // ---- where tokens are kept ----
  const err = el("div", { class: "chip fail hidden", style: "height:auto;white-space:normal;border-radius:6px" });
  const fail = (m) => { err.textContent = m; err.classList.remove("hidden"); };
  const call = async (path, body, done) => { err.classList.add("hidden"); try { await api(path, body); if (done) toast(done, "ok"); await refreshLock(); refresh(); } catch (e) { fail(e.message); } };
  const LABEL = { keychain: "the system keychain", vault: "the encrypted file", memory: "session-only storage" };
  const choose = (kind) => {
    if (kind === st.kind) return;
    openModal({
      title: "Change where tokens are kept?",
      body: el("p", {}, `Switch to ${LABEL[kind]}? Logins saved in the current place stay there, untouched, but the tool stops using them, so you log in again here. Nothing is deleted.`),
      actions: ({ close }) => [el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: () => { close(); call("/api/ui/token-store/set", { kind }, "Token storage changed"); } }, "Switch")],
    });
  };
  // Green: kept safely between sessions (the system store, or a file locked with your passphrase). Orange: forgotten when the tool quits.
  const OPTIONS = [
    ["keychain", "ok", "System keychain", "macOS Keychain, Windows Credential Manager or Linux Secret Service. Windows limits each entry to about 2.5 KB, so a very long token may not fit. The tool never hands a token back out of it."],
    ["vault", "ok", "Encrypted file", "One file in your user settings folder, locked with a passphrase you type once per session. Works on any machine and long tokens are fine. You can choose to see a token in the request."],
    ["memory", "warn", "Session only", "Tokens live in the tool's memory and are forgotten when it quits. Nothing is written to disk. You can choose to see a token in the request."],
  ];
  const storeRow = el("div", { class: "set-list" },
    el("div", { class: "row", role: "group", "aria-label": "Where tokens are kept" }, ...OPTIONS.map(([kind, tone, title]) => el("button", { type: "button", class: `chip store-chip ${tone}`, "aria-pressed": String(st.kind === kind), disabled: st.can_switch ? null : true, onclick: () => choose(kind) }, title))),
    el("div", { class: "hint" }, OPTIONS.find(([k]) => k === st.kind)?.[3] ?? ""),
    st.can_switch ? null : el("div", { class: "hint" }, "This session was started with a fixed token store, so it cannot be changed here."));

  let vaultBlock = null;
  if (st.can_switch && st.kind === "vault") {
    const pass = el("input", { type: "password", autocomplete: "off", placeholder: "Passphrase", "aria-label": "Passphrase" });
    const again = el("input", { type: "password", autocomplete: "off", placeholder: "Type it again", "aria-label": "Passphrase again" });
    if (!st.vault_exists) {
      const create = () => { if (pass.value !== again.value) return fail("The two passphrases differ."); const v = pass.value; pass.value = again.value = ""; call("/api/ui/vault/create", { passphrase: v }, "Vault created and unlocked"); };
      for (const i of [pass, again]) i.addEventListener("keydown", (e) => { if (enterTakes(e) && pass.value && again.value) create(); });
      vaultBlock = el("div", { class: "set-list" }, el("div", { class: "hint" }, "No vault yet. Choose a passphrase of at least 8 characters. It is never stored: if you forget it, the saved tokens cannot be recovered and you log in again."), pass, again,
        el("div", { class: "row" }, el("button", { type: "button", class: "primary", onclick: create }, "Create vault")));
    } else if (st.locked) {
      pass.addEventListener("keydown", (e) => { if (enterTakes(e)) unlock(); });
      const unlock = () => { const v = pass.value; pass.value = ""; call("/api/ui/vault/unlock", { passphrase: v }, "Vault unlocked"); };
      vaultBlock = el("div", { class: "set-list" }, el("div", { class: "hint" }, "The vault is locked. While it is, nothing can use a saved token and the agent's runs that need a login report needs_login."), pass,
        el("div", { class: "row" }, el("button", { type: "button", class: "primary", onclick: unlock }, icon("lock"), "Unlock")));
    } else {
      vaultBlock = el("div", { class: "row" }, el("span", { class: "chip ok" }, "Unlocked for this session"), el("button", { type: "button", onclick: () => call("/api/ui/vault/lock", {}, "Vault locked") }, icon("lock"), "Lock now"));
    }
  }
  return el("div", { class: "set-body" },
    el("section", { class: "set-card" },
      el("h4", {}, "Where tokens are kept"), storeRow, vaultBlock, err,
      el("div", { class: "hint" }, "Either way the agent sees only whether you are logged in, never a token. The choice is saved in your user settings, outside every workspace, so nothing the agent edits can change it.")),
    el("div", { class: "lbl" }, "Logins"),
    ...(groups.length ? groups : [el("div", { class: "hint" }, "No collection has a login yet.")]),
    el("div", { class: "hint" }, el("strong", {}, "Not built yet: copy a token out. "), "It would be off by default, written to the clipboard by the tool, and logged every time. Showing the token in a request (eye button) is already there for the encrypted file and session-only storage."));
}
