import { createHash } from "node:crypto";

/**
 * ML-ADMIN-C (DP-438): the id of a unit in the TRANSLATION task's input and answer: "u" and 12 hex
 * digits of the SHA-256 of its package key (AiTranslationUnitRefSchema). The key itself is not
 * sent: CMS keys carry section ids ("content.sections.@about-hero.title"), which the AI layer's
 * e-mail rule reads as an address and refuses the whole input (found in the staging acceptance),
 * and internal ids need not leave the platform.
 */
export function unitRef(key: string): string {
  return `u${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}
