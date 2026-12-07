/**
 * DP-111 (ADR-018 D6): business screens never name the system owner. Where a response shows who
 * did something, the owner's actions read "System" under a fixed nil id, the same rule the staff
 * screen follows for role grants (K2, SYSTEM_GRANTOR_LABEL). The owner's user id never leaves the
 * API in these fields; audit records keep the real actor.
 */
import { SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME } from "@dream/contracts";
import type { Db } from "./db.js";
import { loadSystemOwnerId } from "./repository.js";

/** The id that stands for the system owner in actor fields (the nil UUID: no user has it). */
export { SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME };

export interface ActorRef {
  id: string;
  name: string;
}

/** Shows one actor: the owner as "System", anyone else as given. */
export type ActorMask = (id: string, name: string) => ActorRef;

export function actorMask(ownerId: string | null): ActorMask {
  return (id, name) =>
    ownerId !== null && id === ownerId
      ? { id: SYSTEM_ACTOR_ID, name: SYSTEM_ACTOR_NAME }
      : { id, name };
}

/** The mask for the current system owner (none before the designation). */
export async function loadActorMask(db: Db): Promise<ActorMask> {
  return actorMask(await loadSystemOwnerId(db));
}
