import { html, type TemplateResult } from "lit";

/**
 * This build's identity. It is a modified version of OpenFront, whose license
 * (AGPL v3 section 7 terms, see LICENSE) forbids using "OpenFront" as its
 * title but requires keeping the "© OpenFront and Contributors" notice
 * visible; the footer keeps that notice.
 */
export const GAME_NAME = "Globe Front";

/**
 * Where players can get this version's source code, which the AGPL requires
 * offering to everyone who plays it over a network. Set it to the URL of
 * this fork's repository before hosting the game publicly; the footer hides
 * the link while it is empty.
 */
export const SOURCE_CODE_URL = "";

/** The text logo shown in the menus, in place of OpenFront's artwork. */
export function brandLogo(size: "desktop" | "mobile" | "bar"): TemplateResult {
  const text =
    size === "desktop"
      ? "text-2xl"
      : size === "mobile"
        ? "text-3xl"
        : "text-xl leading-none";
  return html`<span
    class="brand-logo inline-flex items-center gap-2 font-black uppercase tracking-[0.12em] text-malibu-blue whitespace-nowrap ${text}"
    aria-label=${GAME_NAME}
    ><svg
      viewBox="0 0 24 24"
      class="h-[1.1em] w-[1.1em] shrink-0"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" />
      <ellipse cx="12" cy="12" rx="4.2" ry="9.5" />
      <path d="M2.8 9h18.4M2.8 15h18.4" /></svg
    >${GAME_NAME}</span
  >`;
}
