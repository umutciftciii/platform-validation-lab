// LEGAL-STAGING-READINESS (DP-499): the publication card explains "System" (the system owner,
// DP-111 rule kept). One new English text, no change to an existing one.
const LSR_ADDED: ReadonlySet<string> = new Set(["content.editor.publication.systemPublisher"]);
export const lsrAdded = (k: string): boolean => LSR_ADDED.has(k);
