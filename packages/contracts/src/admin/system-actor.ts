/**
 * DP-111 (ADR-018 D6): business screens never name the system owner. Where a response shows who
 * did something, the owner's actions read "System" under this fixed nil id (no user has it); the
 * audit log keeps the real actor. Shared so the admin can explain the label (DP-499).
 */
export const SYSTEM_ACTOR_ID = "00000000-0000-0000-0000-000000000000";
export const SYSTEM_ACTOR_NAME = "System";

/** Whether an actor field stands for the system owner (shown as "System"). */
export function isSystemActor(actor: { id: string } | null | undefined): boolean {
  return actor?.id === SYSTEM_ACTOR_ID;
}
