// GENERATED — DO NOT EDIT. Source: apps/cockpit/app/goose-theme.css
// Regenerate with `npm run theme:sync`; tests/auth-pages-theme-drift.test.mjs
// (CI-blocking) fails when this file is out of date with the source.
// T#######: auth-pages follows the Cockpit New UI (Goose) theme without a
// runtime CSS fetch from the Cockpit host.

/** `:root:has(.app-shell.goose)` tokens. */
export const GOOSE_DARK = {
  page: "#070707",
  bg2: "#121212",
  ink: "#f0f0f0",
  muted: "#b3b3b3",
  sub: "#989898",
  accent: "#7bafe9",
  accentInk: "#070707",
  link: "#7bafe9",
  menuBg: "#0f0f0f",
  warn: "#e0a35c",
  crit: "#e07070",
} as const;

/** `:root:has(.app-shell.goose[data-theme="light"])` tokens (dark values where light does not override). */
export const GOOSE_LIGHT = {
  page: "#fcfcfc",
  bg2: "#f1f1f1",
  ink: "#141414",
  muted: "#505050",
  sub: "#6c6c6c",
  accent: "#1f6bad",
  accentInk: "#fcfcfc",
  link: "#1f6bad",
  menuBg: "#ffffff",
  warn: "#8f5400",
  crit: "#b42318",
} as const;

/** Ink alphas: lines, strong lines (input borders), hover and active fills. */
export const GOOSE_ALPHA = {
  line: 0.12,
  lineStrong: 0.2,
  fillHover: 0.06,
  fillActive: 0.08,
} as const;

/** Primary font family (`--font`). */
export const GOOSE_FONT = "Inter";
