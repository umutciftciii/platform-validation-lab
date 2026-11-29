// CRM R4 (DP-354, ADR-032 D19): the task contract's rules and the CRM's calendar days.
import {
  CrmNotificationReadInputSchema,
  CrmTaskCreateInputSchema,
  CrmTaskStatusInputSchema,
  CrmTaskUpdateInputSchema,
} from "@dream/contracts";
import { describe, expect, it } from "vitest";
import { crmDay, crmDayRange } from "../../../src/crm/crm-day.js";

const SITE = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const COMPANY = "33333333-3333-4333-8333-333333333333";

const base = {
  siteId: SITE,
  title: "  Send the price list  ",
  ownerUserId: USER,
  companyId: COMPANY,
  dueAt: "2027-03-01T16:00:00.000Z",
};

describe("CRM R4 task contract", () => {
  it("cleans the title, defaults priority and status, keeps optional fields null", () => {
    const v = CrmTaskCreateInputSchema.parse(base);
    expect(v).toMatchObject({
      title: "Send the price list",
      priority: "NORMAL",
      status: "TODO",
      description: null,
      personId: null,
      startsOn: null,
      remindAt: null,
    });
  });

  it("needs a company or a person, a reminder at or before the due time, a real day", () => {
    const issues = (input: unknown) =>
      CrmTaskCreateInputSchema.safeParse(input).error?.issues.map((i) => i.path.join(".")) ?? [];
    expect(issues({ ...base, companyId: null })).toEqual(["companyId"]);
    expect(issues({ ...base, remindAt: "2027-03-01T16:00:00.001Z" })).toEqual(["remindAt"]);
    expect(issues({ ...base, remindAt: "2027-03-01T16:00:00.000Z" })).toEqual([]);
    expect(issues({ ...base, startsOn: "2027-02-30" })).toEqual(["startsOn"]);
    expect(issues({ ...base, priority: "URGENT" })).toEqual(["priority"]);
    expect(issues({ ...base, status: "DONE" })).toEqual(["status"]);
    expect(issues({ ...base, title: "two\u0007lines" })).toEqual(["title"]);
    expect(issues({ ...base, dueAt: "1999-12-31T23:00:00.000Z" })).toEqual(["dueAt"]);
  });

  it("an update replaces every field and carries the version; no site, no status", () => {
    const rest: Omit<typeof base, "siteId"> & { siteId?: string } = { ...base };
    delete rest.siteId;
    expect(CrmTaskUpdateInputSchema.safeParse({ ...rest, version: 2 }).success).toBe(true);
    expect(CrmTaskUpdateInputSchema.safeParse({ ...rest }).success).toBe(false);
    expect(CrmTaskUpdateInputSchema.safeParse({ ...base, version: 2 }).success).toBe(false);
    expect(
      CrmTaskUpdateInputSchema.safeParse({ ...rest, version: 2, status: "DONE" }).success,
    ).toBe(false);
    expect(CrmTaskStatusInputSchema.parse({ version: 0, status: "DONE" }).status).toBe("DONE");
  });

  it("marks given notifications or all as read", () => {
    expect(CrmNotificationReadInputSchema.safeParse({ all: true }).success).toBe(true);
    expect(CrmNotificationReadInputSchema.safeParse({ ids: [SITE] }).success).toBe(true);
    expect(CrmNotificationReadInputSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(CrmNotificationReadInputSchema.safeParse({ all: false }).success).toBe(false);
  });
});

describe("CRM R4 calendar days (Europe/Amsterdam)", () => {
  it("knows the day of an instant in Amsterdam, not UTC", () => {
    expect(crmDay(new Date("2027-01-10T22:59:59.000Z"))).toBe("2027-01-10");
    expect(crmDay(new Date("2027-01-10T23:00:00.000Z"))).toBe("2027-01-11");
    expect(crmDay(new Date("2027-07-10T21:59:59.000Z"))).toBe("2027-07-10");
    expect(crmDay(new Date("2027-07-10T22:00:00.000Z"))).toBe("2027-07-11");
  });

  it("bounds a day in winter, in summer and on both changes of summer time", () => {
    expect(crmDayRange("2027-01-10")).toEqual({
      from: new Date("2027-01-09T23:00:00.000Z"),
      to: new Date("2027-01-10T23:00:00.000Z"),
    });
    expect(crmDayRange("2027-07-10")).toEqual({
      from: new Date("2027-07-09T22:00:00.000Z"),
      to: new Date("2027-07-10T22:00:00.000Z"),
    });
    // 28 March 2027: 23 hours; 31 October 2027: 25 hours.
    const spring = crmDayRange("2027-03-28");
    expect(spring.to.getTime() - spring.from.getTime()).toBe(23 * 3_600_000);
    const autumn = crmDayRange("2027-10-31");
    expect(autumn.to.getTime() - autumn.from.getTime()).toBe(25 * 3_600_000);
  });
});
