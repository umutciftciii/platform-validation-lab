/**
 * CRM R2: the adapters of the configured transport. `off`: none; `fake`: both providers backed by
 * one in-process FakeCalendarServer; `live`: the real adapter of each configured OAuth application
 * (a provider without one is absent: "not configured").
 */
import type { CrmCalendarProvider } from "@dream/contracts";
import type { CalendarConfig } from "../config.js";
import { FakeCalendarAdapter, FakeCalendarServer } from "./fake.js";
import { GoogleCalendarAdapter } from "./google.js";
import { MicrosoftCalendarAdapter } from "./microsoft.js";
import type { CalendarProviderAdapter, FetchLike } from "./types.js";

export interface CalendarAdapters {
  get(provider: CrmCalendarProvider): CalendarProviderAdapter | null;
  /** The fake server (transport fake only). */
  fake: FakeCalendarServer | null;
}

export function createCalendarAdapters(
  config: CalendarConfig,
  fetchImpl: FetchLike = fetch,
): CalendarAdapters {
  if (config.transport === "off") return { get: () => null, fake: null };
  if (config.transport === "fake") {
    const server = new FakeCalendarServer();
    const google = new FakeCalendarAdapter("GOOGLE", server);
    const ms = new FakeCalendarAdapter("MICROSOFT", server);
    return { get: (p) => (p === "GOOGLE" ? google : ms), fake: server };
  }
  const google = config.google ? new GoogleCalendarAdapter(config.google, fetchImpl) : null;
  const ms = config.microsoft ? new MicrosoftCalendarAdapter(config.microsoft, fetchImpl) : null;
  return { get: (p) => (p === "GOOGLE" ? google : ms), fake: null };
}

/** Injection tokens (strings: the integration tests reach the fake server by name). */
export const CALENDAR_CONFIG = "DP_CALENDAR_CONFIG";
export const CALENDAR_ADAPTERS = "DP_CALENDAR_ADAPTERS";
