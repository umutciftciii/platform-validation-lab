import type { Metadata } from "next";
import {
  StaffAccountResponseSchema,
  StaffSessionListResponseSchema,
  type StaffAccountResponse,
} from "@dream/contracts";
import {
  MfaPanel,
  DevicesPanel,
  PasswordPanel,
} from "../../../components/account/account-security";
import { PageHeader, SITE_SHORT } from "../../../components/catalog/parts";
import { ErrorState, Panel, StatusPill } from "../../../components/ui";
import { ADMIN_TIME_ZONE } from "../../../lib/i18n/config";
import { dateTimeFormat } from "../../../lib/i18n/format";
import { getAdminLocale, getTranslator } from "../../../lib/i18n/server";
import type { Translate } from "../../../lib/i18n/types";
import { staff as STAFF_EN } from "../../../lib/i18n/messages/staff/en";
import { serverRead } from "../../../lib/server-api";
import { requireStaffSession } from "../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("account.title") };
}

type RoleKey = keyof typeof STAFF_EN.roles;

/** A role's name in the UI language by its key; an unknown key shows as it is. */
function roleName(key: string, t: Translate): string {
  return Object.hasOwn(STAFF_EN.roles, key) ? t(`staff.roles.${key as RoleKey}.name`) : key;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-ink">{children}</dd>
    </div>
  );
}

/**
 * A1 (DP-117, ADR-033): Settings → Account — every staff member manages their own account here:
 * who they are and which roles they hold, the password, the signed-in devices, the authenticator
 * and the recovery codes. Nothing of another account is shown or changed; the API decides every
 * change again (step-up for the password, the other devices and new recovery codes).
 */
export default async function SettingsPage() {
  await requireStaffSession();
  const t = await getTranslator();
  const locale = await getAdminLocale();
  const [res, sessionsRes] = await Promise.all([
    serverRead("/api/v1/auth/staff/account", StaffAccountResponseSchema),
    serverRead("/api/v1/auth/staff/sessions", StaffSessionListResponseSchema),
  ]);
  const header = (
    <PageHeader icon="settings" title={t("account.title")} description={t("account.description")} />
  );
  if (!res.ok) {
    return (
      <div className="space-y-8">
        {header}
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <ErrorState title={t("account.loadError")}>{t("crm.common.tryAgainLater")}</ErrorState>
        </div>
      </div>
    );
  }
  const a: StaffAccountResponse = res.data;
  const date = dateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: ADMIN_TIME_ZONE,
  });
  return (
    <div className="space-y-6">
      {header}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel id="account" title={t("account.profile.title")}>
          <dl className="divide-y divide-line">
            <Row label={t("account.profile.name")}>
              {a.user.displayName ?? <span className="text-ink-3">{t("account.notSet")}</span>}
            </Row>
            <Row label={t("account.profile.email")}>{a.user.email}</Row>
            <Row label={t("account.profile.created")}>
              <span className="tabular">{date.format(new Date(a.user.createdAt))}</span>
            </Row>
            <Row label={t("account.profile.roles")}>
              {a.roles.length ? (
                <ul key="roles" className="flex flex-wrap gap-1.5">
                  {a.roles.map((r) => (
                    <li key={`${r.key}-${r.site?.id ?? "platform"}`}>
                      <StatusPill tone={r.key === "system_owner" ? "petrol" : "neutral"}>
                        {[
                          roleName(r.key, t),
                          r.site
                            ? ((SITE_SHORT as Record<string, string>)[r.site.key] ?? r.site.name)
                            : t("account.profile.platform"),
                          r.expiresAt
                            ? t("account.profile.until", {
                                date: date.format(new Date(r.expiresAt)),
                              })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </StatusPill>
                    </li>
                  ))}
                </ul>
              ) : (
                <span key="none" className="text-ink-3">
                  {t("account.profile.noRoles")}
                </span>
              )}
            </Row>
          </dl>
          <p className="mt-3 text-xs text-ink-3">{t("account.profile.nameHint")}</p>
        </Panel>
        <MfaPanel account={a} />
      </div>
      <PasswordPanel passwordUpdatedAt={a.passwordUpdatedAt} />
      <DevicesPanel sessions={sessionsRes.ok ? sessionsRes.data.items : null} />
    </div>
  );
}
