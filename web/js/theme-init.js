// Runs before first paint so a light-theme user never sees a dark flash. A separate file, not inline, so the page can
// forbid inline scripts in its Content-Security-Policy.
try { const t = JSON.parse(localStorage.getItem("apistack.theme")); if (t) document.documentElement.dataset.theme = t; } catch { /* storage blocked */ }
// The named theme ("matcha" is the default; "ocean", "honey", "mono" and "neon" are the others) is applied here for the same reason. "green" and "blue" were the preview names.
try { const k = JSON.parse(localStorage.getItem("apistack.skin")); document.documentElement.dataset.skin = k === "blue" ? "ocean" : ["ocean", "honey", "mono", "neon"].includes(k) ? k : "matcha"; } catch { document.documentElement.dataset.skin = "matcha"; }

// Text size (Settings, Appearance) is a multiplier the stylesheet reads as --fs; applied here for the same reason, so the page never repaints at another size.
// No saved value leaves the stylesheet's default, 120%.
try { const f = JSON.parse(localStorage.getItem("apistack.fontSize")); if (typeof f === "number" && f >= 90 && f <= 150) document.documentElement.style.setProperty("--fs", String(f / 100)); } catch { /* storage blocked */ }
