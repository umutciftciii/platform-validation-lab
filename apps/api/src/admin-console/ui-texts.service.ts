/**
 * ML-ADMIN-B (DP-437, docs/i18n/ml-admin-b-design.md B1/B3/B10): Admin > Sites > Interface texts —
 * a site's interface dictionary in one language next to its source.
 *
 * - Reading: `site:read` (platform) or `content:read` on the site.
 * - Writing one text: `site:manage` (platform, sensitive: a fresh MFA step-up). The texts are
 *   live on the public site within the sites' cache time (~30 s): there is no publish step, so the
 *   permission is the one that makes a language public. Compare-and-set on the revision the editor
 *   saw (409 `ui_text:changed`); a translation keeps exactly the placeholders of its source (400
 *   `value:placeholders`); one audit event (key, language, revisions; never the text).
 * - Saving a translation records the source text it was made from (`sourceHash`), so a later
 *   change of the source shows it as outdated. Saving the source makes its translations outdated.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  LocaleTagSchema,
  UiTextUpdateSchema,
  UuidSchema,
  isFormKey,
  samePlaceholders,
  type UiSiteKey,
  type UiTextRow,
  type UiTextUpdateResponse,
  type UiTextsResponse,
} from "@dream/contracts";

import { siteLocalesOf } from "../cms/site-locales.js";
import { ApiError, parseBody } from "../iam/http/api-error.js";
import type { RequestContext } from "../iam/http/request-context.js";
import { StaffAccessService, type StaffAccess } from "../iam/staff/access.js";
import type { SiteScopedClient } from "../iam/site-scope.js";
import { loadPublishedTexts } from "../legal/published-texts.js";
import { textHash } from "../translation-packages/units.js";
import { knownUiKeys, uiPairs, uiTotals, type UiPair } from "../ui-texts/ui-texts.js";

const SITE_READ = "site:read";
const SITE_MANAGE = "site:manage";
const CONTENT_READ = "content:read";
const PLATFORM = { scope: "platform" } as const;
const RESOURCE = "site_ui_text";

const conflict = (rule: string) => new ApiError("CONFLICT_STATE", [{ path: "ui_text", rule }]);

interface Target {
  access: StaffAccess;
  site: { id: string; key: UiSiteKey; name: string };
  locale: string;
  sourceLocale: string;
  isPublic: boolean;
  db: SiteScopedClient;
}

@Injectable()
export class AdminUiTextsService {
  constructor(@Inject(StaffAccessService) private readonly access: StaffAccessService) {}

  private async target(
    ctx: RequestContext,
    siteIdParam: unknown,
    localeParam: unknown,
    need: "read" | "manage",
  ): Promise<Target> {
    const access = await this.access.begin(ctx);
    const siteId = UuidSchema.safeParse(siteIdParam);
    const resource = { type: RESOURCE, id: siteId.success ? siteId.data.toLowerCase() : null };
    if (need === "manage") {
      if (access.refusal(SITE_MANAGE, PLATFORM) === "mfa_required") {
        await access.denied(SITE_MANAGE, resource, "mfa_required");
        throw new ApiError("AUTH_STEP_UP_REQUIRED");
      }
      await access.require(SITE_MANAGE, PLATFORM, resource);
    }
    const locale = LocaleTagSchema.safeParse(localeParam);
    if (!siteId.success || !locale.success) throw new ApiError("NOT_FOUND");
    const id = siteId.data.toLowerCase();
    const site = access.sites.find((s) => s.id === id);
    if (!site) throw new ApiError("NOT_FOUND");
    if (need === "read" && !access.allows(SITE_READ, PLATFORM)) {
      await access.require(CONTENT_READ, { scope: "site", siteId: id }, resource);
    }
    const db = access.db({ siteIds: [id], includePlatform: true });
    const locales = (await siteLocalesOf(db, [id])).get(id) ?? [];
    const source = locales.find((l) => l.isDefault);
    const row = locales.find((l) => l.locale === locale.data);
    if (!source) throw new ApiError("INTERNAL_ERROR");
    if (!row) throw new ApiError("NOT_FOUND");
    const name = (site as { name?: string }).name ?? site.key;
    return {
      access,
      site: { id, key: site.key as UiSiteKey, name },
      locale: locale.data,
      sourceLocale: source.locale,
      isPublic: row.public,
      db,
    };
  }

  private static row(t: Target, p: UiPair, pending: Set<string>): UiTextRow {
    const isSource = t.locale === t.sourceLocale;
    const own = isSource ? null : p.target;
    return {
      key: p.key,
      source: p.source.value,
      value: isSource ? p.source.value : (own?.value ?? null),
      state: p.state,
      sourceWhenTranslated: null,
      form: isFormKey(t.site.key, p.key),
      // The source language edits its own rows (compare-and-set on their revision).
      origin: (isSource ? p.source.origin : (own?.origin ?? null)) as UiTextRow["origin"],
      revision: isSource ? p.source.revision : (own?.revision ?? null),
      updatedAt: (isSource ? p.source.updatedAt : own?.updatedAt)?.toISOString() ?? null,
      reviewPending: pending.has(p.source.id),
    };
  }

  /** Unreviewed AI-draft marks of the language (`ui:<source row id>:value`), by source row id. */
  private static async pending(t: Target): Promise<Set<string>> {
    if (t.locale === t.sourceLocale) return new Set();
    const marks = await t.db.translationReviewMark.findMany({
      where: { siteId: t.site.id, locale: t.locale, kind: "ui", reviewedAt: null },
      select: { entityId: true },
    });
    return new Set(marks.map((m) => m.entityId));
  }

  async list(
    ctx: RequestContext,
    siteIdParam: unknown,
    localeParam: unknown,
  ): Promise<UiTextsResponse> {
    const t = await this.target(ctx, siteIdParam, localeParam, "read");
    const [pairs, pending, legal] = await Promise.all([
      uiPairs(t.db, t.site.id, t.sourceLocale, t.locale, t.site.key),
      AdminUiTextsService.pending(t),
      loadPublishedTexts(t.db, t.site.id),
    ]);
    const reason = t.access.refusal(SITE_MANAGE, PLATFORM);
    return {
      site: t.site,
      locale: t.locale,
      sourceLocale: t.sourceLocale,
      isSource: t.locale === t.sourceLocale,
      public: t.isPublic,
      totals: uiTotals(t.site.key, pairs),
      legalFormsPublished: legal.sets.some((x) => x.locale === t.locale),
      rows: pairs.map((p) => AdminUiTextsService.row(t, p, pending)),
      permissions: { edit: reason === null || reason === "mfa_required" },
    };
  }

  async update(
    ctx: RequestContext,
    siteIdParam: unknown,
    localeParam: unknown,
    body: unknown,
  ): Promise<UiTextUpdateResponse> {
    const t = await this.target(ctx, siteIdParam, localeParam, "manage");
    const input = parseBody(UiTextUpdateSchema, body);
    const isSource = t.locale === t.sourceLocale;
    await t.db.$transaction(async (tx) => {
      const source = await tx.siteUiText.findUnique({
        where: { siteId_locale_key: { siteId: t.site.id, locale: t.sourceLocale, key: input.key } },
        select: { id: true, value: true, revision: true },
      });
      // A retired key (the code no longer has it) is kept but not edited.
      if (!source || !knownUiKeys(t.site.key).has(input.key)) throw new ApiError("NOT_FOUND");
      const audit = (metadata: Record<string, unknown>) =>
        t.access.audit(tx, {
          action: "site.ui_text_changed",
          resourceType: RESOURCE,
          resourceId: t.site.id,
          siteId: t.site.id,
          permission: SITE_MANAGE,
          metadata: { locale: t.locale, key: input.key, ...metadata },
        });
      if (isSource) {
        if (input.revision !== source.revision) throw conflict("changed");
        if (input.value === source.value) return;
        const done = await tx.siteUiText.updateMany({
          where: { id: source.id, revision: source.revision },
          data: {
            value: input.value,
            origin: "manual",
            revision: source.revision + 1,
            updatedAt: new Date(),
            updatedById: t.access.userId,
          },
        });
        if (done.count !== 1) throw conflict("changed");
        await audit({
          source: true,
          revisionBefore: source.revision,
          revisionAfter: source.revision + 1,
        });
        return;
      }
      if (!samePlaceholders(source.value, input.value)) {
        throw new ApiError("VALIDATION_FAILED", [{ path: "value", rule: "placeholders" }]);
      }
      const own = await tx.siteUiText.findUnique({
        where: { siteId_locale_key: { siteId: t.site.id, locale: t.locale, key: input.key } },
        select: { id: true, value: true, revision: true, sourceHash: true },
      });
      const sourceHash = textHash(source.value);
      if (!own) {
        if (input.revision !== null) throw conflict("changed");
        try {
          await tx.siteUiText.create({
            data: {
              siteId: t.site.id,
              locale: t.locale,
              key: input.key,
              value: input.value,
              sourceHash,
              origin: "manual",
              updatedById: t.access.userId,
            },
            select: { id: true },
          });
        } catch (e) {
          if ((e as { code?: string }).code === "P2002") throw conflict("changed");
          throw e;
        }
        await audit({ revisionBefore: null, revisionAfter: 1 });
        return;
      }
      if (input.revision !== own.revision) throw conflict("changed");
      if (own.value === input.value && own.sourceHash === sourceHash) return;
      const done = await tx.siteUiText.updateMany({
        where: { id: own.id, revision: own.revision },
        data: {
          value: input.value,
          sourceHash,
          origin: "manual",
          revision: own.revision + 1,
          updatedAt: new Date(),
          updatedById: t.access.userId,
        },
      });
      if (done.count !== 1) throw conflict("changed");
      await audit({ revisionBefore: own.revision, revisionAfter: own.revision + 1 });
    });
    const [pairs, pending] = await Promise.all([
      uiPairs(t.db, t.site.id, t.sourceLocale, t.locale, t.site.key),
      AdminUiTextsService.pending(t),
    ]);
    const pair = pairs.find((p) => p.key === input.key);
    if (!pair) throw new ApiError("NOT_FOUND");
    return { row: AdminUiTextsService.row(t, pair, pending), totals: uiTotals(t.site.key, pairs) };
  }
}
