// DP-404 (ADR-034): the notification center's contract, cursor, worker interval and the category
// rule shared by the contract and the migration.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_OF,
  NOTIFICATION_TYPES,
  NotificationItemSchema,
  NotificationPreferencesInputSchema,
  NotificationReadInputSchema,
  NotificationUnreadInputSchema,
} from "@dream/contracts";
import { describe, expect, it } from "vitest";
import {
  decodeCursor,
  encodeCursor,
} from "../../../src/notifications/notification-center.service.js";
import { NotificationRemindersService } from "../../../src/notifications/notification-reminders.service.js";

const ID = "0190e000-0000-7000-8000-000000000001";
const MIGRATION = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../prisma/migrations/20270109090000_dp_404_notification_center/migration.sql",
);

describe("DP-404 contract", () => {
  it("marks given ones or all up to a moment as read; unread needs ids", () => {
    expect(NotificationReadInputSchema.safeParse({ ids: [ID] }).success).toBe(true);
    expect(NotificationReadInputSchema.safeParse({ all: true }).success).toBe(true);
    expect(
      NotificationReadInputSchema.safeParse({ all: true, until: "2026-12-01T10:00:00.000Z" })
        .success,
    ).toBe(true);
    expect(NotificationReadInputSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(NotificationReadInputSchema.safeParse({ all: false }).success).toBe(false);
    expect(NotificationReadInputSchema.safeParse({ all: true, until: "soon" }).success).toBe(false);
    expect(NotificationUnreadInputSchema.safeParse({ ids: [ID] }).success).toBe(true);
    expect(NotificationUnreadInputSchema.safeParse({ all: true }).success).toBe(false);
  });

  it("changes at least one known category switch", () => {
    expect(
      NotificationPreferencesInputSchema.safeParse({ preferences: { EMAIL: false } }).success,
    ).toBe(true);
    expect(NotificationPreferencesInputSchema.safeParse({ preferences: {} }).success).toBe(false);
    expect(
      NotificationPreferencesInputSchema.safeParse({ preferences: { PUSH: true } }).success,
    ).toBe(false);
  });

  it("answers console paths only", () => {
    const item = {
      id: ID,
      category: "TASKS",
      type: "TASK_ASSIGNED",
      site: { id: ID, key: "BV", name: "Dream Petroleum BV" },
      href: "/crm/tasks/x",
      createdAt: "2026-12-01T10:00:00.000Z",
      readAt: null,
      title: null,
      secondary: null,
      params: { source: null, status: null, code: null, at: null },
    };
    expect(NotificationItemSchema.safeParse(item).success).toBe(true);
    expect(
      NotificationItemSchema.safeParse({ ...item, href: "https://evil.example" }).success,
    ).toBe(false);
  });

  it("gives every type one category, the same as the database", () => {
    expect(Object.keys(NOTIFICATION_CATEGORY_OF).sort()).toEqual([...NOTIFICATION_TYPES].sort());
    for (const c of Object.values(NOTIFICATION_CATEGORY_OF)) {
      expect(NOTIFICATION_CATEGORIES).toContain(c);
    }
    const sql = readFileSync(MIGRATION, "utf8");
    const body = sql.slice(sql.indexOf("CREATE FUNCTION notification_category_of"));
    for (const [type, category] of Object.entries(NOTIFICATION_CATEGORY_OF)) {
      if (category === "SYSTEM") {
        expect(body).not.toMatch(new RegExp(`WHEN '${type}' THEN`));
      } else {
        expect(body).toMatch(new RegExp(`WHEN '${type}' THEN '${category}'`));
      }
    }
    // The enums of the migration hold the same values.
    expect(sql).toContain(
      `CREATE TYPE "NotificationType" AS ENUM (${NOTIFICATION_TYPES.map((t) => `'${t}'`).join(", ")});`,
    );
    expect(sql).toContain(
      `CREATE TYPE "NotificationCategory" AS ENUM (${NOTIFICATION_CATEGORIES.map((t) => `'${t}'`).join(", ")});`,
    );
  });
});

describe("DP-404 list cursor", () => {
  it("round-trips and refuses anything else", () => {
    const row = { createdAt: new Date("2026-12-01T10:00:00.123Z"), id: ID };
    expect(decodeCursor(encodeCursor(row))).toEqual(row);
    for (const bad of ["", "x", `2026-12-01_${ID}`, "2026-12-01T10:00:00.000Z_nope"]) {
      expect(() => decodeCursor(bad), bad).toThrow();
    }
  });
});

describe("DP-404 reminder worker interval", () => {
  it("defaults to 60 s, 0 turns it off, bounded to 15 s … 1 h", () => {
    const of = (v?: string) =>
      NotificationRemindersService.intervalSeconds(
        v === undefined ? {} : { NOTIFICATION_REMINDER_INTERVAL_SECONDS: v },
      );
    expect(of()).toBe(60);
    expect(of("")).toBe(60);
    expect(of("0")).toBe(0);
    expect(of("5")).toBe(15);
    expect(of("90")).toBe(90);
    expect(of("99999")).toBe(3600);
    expect(of("-1")).toBe(60);
    expect(of("abc")).toBe(60);
  });
});
