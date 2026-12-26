/**
 * Cockpit New UI ("Goose") look for the auth-pages edge UI (T#######).
 *
 * auth-pages is the last edge-function UI (sign-in, OAuth consent, PAT/token,
 * account/integrations, legal). It is restyled IN PLACE rather than ported to
 * apps/cockpit, so the OAuth `?authorization_id=` redirect target, the
 * sessionStorage token hand-off and every existing script on these pages stay
 * byte-for-byte what MCP clients already rely on. Only presentation changes.
 *
 * Look: the Cockpit New UI themes (T####### / T#######) from
 * apps/cockpit/app/goose-theme.css — `:root:has(.app-shell.goose)` and its
 * `[data-theme="light"]` variant: one ink colour over one flat page colour,
 * Inter, blue as the only hue. No green, no gradient.
 *
 * How: the pages are written in Tailwind (CDN) utility classes. Rather than
 * rewrite ~1,900 lines of markup, `THEME_HEAD` points the palette those
 * classes use (gray / indigo / emerald / red / amber / white / black) at CSS
 * variables holding RGB triplets, and sets those variables for dark (the
 * default) and for `html[data-theme="light"]`.
 *
 * Theme choice: the Cockpit preference is `user_metadata.cockpit_theme`
 * (black by default; resolveTheme in apps/cockpit/lib/navPrefs.ts). Sign-in
 * and the legal pages have no session, so they are always dark.
 * Session-bearing pages (consent, tokens, account, integrations) add
 * `THEME_SESSION_SCRIPT`: a separate, read-only script that decodes the
 * access token already in sessionStorage and switches to light when its
 * `user_metadata.cockpit_theme` is "light". It makes no network call and
 * touches none of the existing auth/consent scripts. Like Cockpit, the value
 * is a UI preference only and is never used for authorization.
 *
 * Tokens: one source, apps/cockpit/app/goose-theme.css (Cockpit imports it).
 * `npm run theme:sync` generates ./gooseTokens.generated.ts from it, and
 * tests/auth-pages-theme-drift.test.mjs fails CI when that file is stale.
 * This file holds no colour values of its own: everything below is a token
 * or a mix of two tokens. No runtime CSS fetch from the Cockpit host.
 */

import { GOOSE_ALPHA, GOOSE_DARK, GOOSE_FONT, GOOSE_LIGHT } from "./gooseTokens.generated.ts";

export { GOOSE_ALPHA, GOOSE_DARK, GOOSE_FONT, GOOSE_LIGHT };

type Tokens = { [K in keyof typeof GOOSE_DARK]: string };

function chan(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** "#7bafe9" -> "123 175 233" (Tailwind `rgb(var(--x) / <alpha-value>)`). */
function rgb(hex: string): string {
  return chan(hex).join(" ");
}

/** `a` mixed toward `b` by `t` (0..1), as an RGB triplet. */
function mix(a: string, b: string, t: number): string {
  const pa = chan(a);
  const pb = chan(b);
  return pa.map((v, i) => Math.max(0, Math.min(255, Math.round(v * (1 - t) + pb[i] * t)))).join(" ");
}

/**
 * Variable set for one theme. Every value is a Goose token or a mix of two
 * Goose tokens — no hand-picked colours, so a theme change in
 * apps/cockpit/app/goose-theme.css flows through `npm run theme:sync`.
 * The gray ramp keeps the old Tailwind roles: 950 page, 900 card (--bg2),
 * 800 raised fill, 700 strong rule, 500 --sub, 400 --muted, 100 --ink.
 * indigo (the old accent) and emerald (success) both become the Goose blue.
 */
function vars(t: Tokens): string {
  const a = GOOSE_ALPHA;
  const v: Record<string, string> = {
    "--cb-page": rgb(t.page),
    "--cb-bg2": rgb(t.bg2),
    "--cb-ink": rgb(t.ink),
    "--cb-g50": mix(t.ink, t.page, 0),
    "--cb-g200": mix(t.ink, t.page, 0.06),
    "--cb-g300": mix(t.ink, t.page, 0.14),
    "--cb-muted": rgb(t.muted),
    "--cb-sub": rgb(t.sub),
    "--cb-g600": mix(t.ink, t.page, 0.62),
    "--cb-g700": mix(t.page, t.ink, a.lineStrong),
    "--cb-g800": mix(t.page, t.ink, a.fillHover + a.fillActive),
    "--cb-accent": rgb(t.accent),
    "--cb-accent-hover": mix(t.accent, t.ink, 0.2),
    "--cb-accent-strong": mix(t.accent, t.page, 0.2),
    "--cb-accent-soft": mix(t.accent, t.ink, 0.35),
    "--cb-accent-dim": mix(t.page, t.accent, a.line),
    "--cb-accent-dim-strong": mix(t.page, t.accent, 0.35),
    "--cb-accent-ink": rgb(t.accentInk),
    "--cb-link": rgb(t.link),
    "--cb-warn": rgb(t.warn),
    "--cb-crit": rgb(t.crit),
    "--cb-crit-text": mix(t.crit, t.ink, 0.35),
    "--cb-crit-dim": mix(t.page, t.crit, a.line),
    "--cb-crit-dim-strong": mix(t.page, t.crit, 0.35),
    "--cb-menu": rgb(t.menuBg),
  };
  return Object.entries(v).map(([k, val]) => `${k}: ${val};`).join(" ");
}

const DARK_VARS = vars(GOOSE_DARK);
const LIGHT_VARS = vars(GOOSE_LIGHT);

const c = (name: string) => `rgb(var(${name}) / <alpha-value>)`;

/** Tailwind palette -> theme variables. */
const TAILWIND_CONFIG = {
  theme: {
    extend: {
      fontFamily: {
        sans: [`"${GOOSE_FONT}"`, "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ['"IBM Plex Mono"', "ui-monospace", "monospace"],
      },
      colors: {
        white: c("--cb-ink"),
        black: c("--cb-page"),
        gray: {
          50: c("--cb-g50"),
          100: c("--cb-ink"),
          200: c("--cb-g200"),
          300: c("--cb-g300"),
          400: c("--cb-muted"),
          500: c("--cb-sub"),
          600: c("--cb-g600"),
          700: c("--cb-g700"),
          800: c("--cb-g800"),
          900: c("--cb-bg2"),
          950: c("--cb-page"),
        },
        indigo: {
          300: c("--cb-accent-soft"),
          400: c("--cb-link"),
          500: c("--cb-accent-hover"),
          600: c("--cb-accent"),
          700: c("--cb-accent-strong"),
        },
        emerald: {
          300: c("--cb-accent-soft"),
          400: c("--cb-link"),
          800: c("--cb-accent-dim-strong"),
          900: c("--cb-accent-dim"),
        },
        red: {
          300: c("--cb-crit-text"),
          400: c("--cb-crit"),
          800: c("--cb-crit-dim-strong"),
          900: c("--cb-crit-dim"),
        },
        amber: {
          400: c("--cb-warn"),
        },
      },
      borderColor: {
        // Goose lines are ink at fixed alphas: 12% lines, 20% input borders.
        DEFAULT: `rgb(var(--cb-ink) / ${GOOSE_ALPHA.line})`,
        gray: {
          700: `rgb(var(--cb-ink) / ${GOOSE_ALPHA.lineStrong})`,
          800: `rgb(var(--cb-ink) / ${GOOSE_ALPHA.line})`,
        },
      },
      divideColor: {
        gray: {
          800: `rgb(var(--cb-ink) / ${GOOSE_ALPHA.line})`,
        },
      },
    },
  },
};

/**
 * The config as a JS literal. Pages are served as application/xhtml+xml, so
 * Tailwind's `<alpha-value>` placeholder is written as \u003c / \u003e escapes
 * (a raw `<` inside <script> breaks the XML parse).
 */
const TAILWIND_CONFIG_JS = JSON.stringify(TAILWIND_CONFIG)
  .replace(/</g, "\\u003c")
  .replace(/>/g, "\\u003e");

const THEME_CSS = `
  :root { ${DARK_VARS} color-scheme: dark; }
  html[data-theme="light"] { ${LIGHT_VARS} color-scheme: light; }
  html, body {
    font-family: "${GOOSE_FONT}", ui-sans-serif, system-ui, sans-serif;
    color: rgb(var(--cb-ink));
    -webkit-font-smoothing: antialiased;
  }
  /* Goose is a flat page: one colour, no gradient. */
  body { background: rgb(var(--cb-page)) !important; }
  /* Primary buttons: blue fill, page-coloured ink (Goose --accent-ink). */
  .bg-indigo-600, .bg-indigo-500 { color: rgb(var(--cb-accent-ink)) !important; }
  .bg-indigo-600 svg, .bg-indigo-500 svg { color: rgb(var(--cb-accent-ink)); }
  /* Header: flat page bar with a 12% ink rule, like the Goose shell. */
  header.cb-header {
    background: rgb(var(--cb-page));
    border-bottom: 1px solid rgb(var(--cb-ink) / ${GOOSE_ALPHA.line});
  }
  /* Brand: the Goose rail treatment (cloud glyph + "Cockpit"). */
  .cb-brand {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
    color: rgb(var(--cb-ink));
    font-size: 17px;
    font-weight: 650;
    letter-spacing: -0.04em;
    text-decoration: none;
    white-space: nowrap;
  }
  .cb-brand:hover { text-decoration: none; }
  .cb-brand svg { flex: none; }
  /* Goose cards are flat surfaces, not drop-shadowed. */
  .shadow-xl { box-shadow: none !important; }
  code, pre, kbd, .font-mono { font-family: "IBM Plex Mono", ui-monospace, monospace; }
  input::placeholder, textarea::placeholder { color: rgb(var(--cb-sub)); }
  :focus-visible { outline-color: rgb(var(--cb-accent)); }
  .prose a, a.underline { color: rgb(var(--cb-link)); }
  ::selection { background: rgb(var(--cb-accent) / 0.3); }
`;

const FONTS =
  `<link rel="preconnect" href="https://fonts.googleapis.com" />` +
  `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />` +
  `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${GOOSE_FONT.replace(/ /g, "+")}:wght@100..900&amp;family=IBM+Plex+Mono:wght@400;500&amp;display=swap" />`;

/**
 * Everything that goes in <head> in place of the old bare Tailwind tag:
 * Tailwind CDN, the palette remap (must follow the CDN script), the fonts,
 * and the theme CSS. Dark by default.
 */
export const THEME_HEAD = `<meta name="color-scheme" content="dark light" />
  <meta name="theme-color" content="${GOOSE_DARK.page}" />
  ${FONTS}
  <script src="https://cdn.tailwindcss.com"></script>
  <script>tailwind.config = ${TAILWIND_CONFIG_JS};</script>
  <style>${THEME_CSS}</style>`;

/**
 * Light-theme switch for pages that already hold a session (consent, tokens,
 * account, integrations). Read-only: decodes the JWT payload of the access
 * token the existing sign-in flow left in sessionStorage and looks at
 * `user_metadata.cockpit_theme`. No network call, no writes, and it never
 * touches the token. Any failure leaves the page dark.
 *
 * Served as application/xhtml+xml, so the body avoids raw `<` and `&`.
 */
export const THEME_SESSION_SCRIPT = `<script>(function () {
    try {
      var at = sessionStorage.getItem("access_token");
      if (!at) return;
      var part = at.split(".")[1];
      if (!part) return;
      var claims = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
      var meta = claims.user_metadata || {};
      if (meta.cockpit_theme !== "light") return;
      document.documentElement.setAttribute("data-theme", "light");
      var tc = document.querySelector('meta[name="theme-color"]');
      if (tc) tc.setAttribute("content", "${GOOSE_LIGHT.page}");
    } catch (e) { /* stay dark */ }
  })();</script>`;

/** THEME_HEAD plus the session light-theme switch. */
export const THEME_HEAD_SESSION = `${THEME_HEAD}
  ${THEME_SESSION_SCRIPT}`;

/** Goose brand glyph (gooseIcons.tsx IconCloud: 24px grid, 1.7 stroke). */
const LOGO_SVG =
  `<svg class="cb-brand-glyph" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">` +
  `<path d="M7 18.5h10.25a4.25 4.25 0 0 0 .6-8.46A6 6 0 0 0 6.3 11.1 3.75 3.75 0 0 0 7 18.5Z"/>` +
  `</svg>`;

/**
 * Top-left brand, same as the Goose sidebar (BrandMark.tsx): cloud glyph +
 * "Cockpit". `href` is optional so the brand can stay a plain label on pages
 * where a link would pull the user out of an OAuth flow.
 */
export function brand(href?: string): string {
  const inner = `${LOGO_SVG}Cockpit`;
  return href
    ? `<a href="${href}" class="cb-brand">${inner}</a>`
    : `<span class="cb-brand">${inner}</span>`;
}
