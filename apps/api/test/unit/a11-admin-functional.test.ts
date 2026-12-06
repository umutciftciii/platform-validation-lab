// A1.1: the pure parts of DP-111 (the system owner reads "System" in actor fields) and DP-261
// (the export's column set and the language of a lead's newest form).
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/iam/http/api-error.js";
import { SYSTEM_ACTOR_ID, SYSTEM_ACTOR_NAME, actorMask } from "../../src/iam/system-actor.js";
import { exportColumnSet, newestLocales } from "../../src/leads/lead-export.service.js";

const OWNER = "0190f2a1-0000-7000-8000-00000000a001";
const STAFF = "0190f2a1-0000-7000-8000-00000000a002";

describe("DP-111 actor mask", () => {
  it("shows the owner as System under the nil id, anyone else as given", () => {
    const mask = actorMask(OWNER);
    expect(mask(OWNER, "Root Owner")).toEqual({ id: SYSTEM_ACTOR_ID, name: SYSTEM_ACTOR_NAME });
    expect(mask(STAFF, "Editor")).toEqual({ id: STAFF, name: "Editor" });
    expect(SYSTEM_ACTOR_ID).toBe("00000000-0000-0000-0000-000000000000");
    expect(SYSTEM_ACTOR_NAME).toBe("System");
  });

  it("masks nobody before the owner is designated", () => {
    expect(actorMask(null)(OWNER, "Root Owner")).toEqual({ id: OWNER, name: "Root Owner" });
  });
});

describe("DP-261 export column set", () => {
  it("defaults to v1 and accepts v2", () => {
    expect(exportColumnSet(undefined)).toBe("v1");
    expect(exportColumnSet("v1")).toBe("v1");
    expect(exportColumnSet("v2")).toBe("v2");
  });

  it.each(["v9", "", "V2", ["v2"]])("refuses %j with the columns rule", (raw) => {
    try {
      exportColumnSet(raw);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).code).toBe("VALIDATION_FAILED");
      expect((e as ApiError).details).toEqual([{ path: "columns", rule: "invalid" }]);
    }
  });

  it("takes the language of the newest form across messages and document requests", () => {
    const at = (d: number) => new Date(Date.UTC(2026, 10, d));
    const locales = newestLocales(
      [
        { leadId: "a", createdAt: at(3), locale: "nl" },
        { leadId: "a", createdAt: at(1), locale: "en" },
        { leadId: "b", createdAt: at(2), locale: null },
      ],
      [
        { leadId: "a", createdAt: at(2), locale: "tr" },
        { leadId: "c", createdAt: at(5), locale: "en" },
        { leadId: "b", createdAt: at(1), locale: "nl" },
      ],
    );
    expect(Object.fromEntries(locales)).toEqual({ a: "nl", b: null, c: "en" });
  });
});
