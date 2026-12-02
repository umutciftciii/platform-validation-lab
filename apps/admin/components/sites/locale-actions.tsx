"use client";
/**
 * ML-ADMIN-A (DP-436, ADR-028 "ML-ADMIN-A as built"): the language changes of the Sites screen —
 * open or switch off a language for editing, make it the visitor default, move it in the order,
 * add a language. The API decides every rule (`site:manage`, fresh MFA step-up, one audit event);
 * these controls only ask for the confirmation and, when the API wants it, the authenticator code.
 * Refusals are shown with the screen's own texts (`sitesPage.rules.*`).
 */
import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import {
  adminSiteDefaultLocaleApi,
  adminSiteLocaleEnabledApi,
  adminSiteLocaleOrderApi,
  adminSiteLocalesApi,
  isAddableLocaleTag,
  type AdminSiteChangeResponse,
} from "@dream/contracts";
import { postJson, type StaffCall } from "../../lib/staff-client";
import type { Translate } from "../../lib/i18n/types";
import { languageLabel } from "../cms/site-languages";
import { FormMessage } from "../catalog/parts";
import { Dialog, DialogBody, DialogFooter } from "../dialog";
import { StepUpPrompt, useStepUp } from "../owner/owner-actions";
import { useAdminLocale, useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner } from "../ui";

/** The rules of the language API (contracts: admin/console.ts), each with its own text. */
export const SITE_LOCALE_RULES = [
  "exists",
  "invalid_tag",
  "too_many",
  "is_source",
  "is_default",
  "is_public",
  "not_enabled",
  "not_public",
  "ui_unavailable",
  "order",
  "changed",
] as const;
type SiteLocaleRule = (typeof SITE_LOCALE_RULES)[number];

/** `postJson`'s `ownRule` for the Sites screen. */
export function siteLocaleRule(rule: string, t: Translate): string | undefined {
  return (SITE_LOCALE_RULES as readonly string[]).includes(rule)
    ? t(`sitesPage.rules.${rule as SiteLocaleRule}`)
    : undefined;
}

const change = (url: string, body: unknown) =>
  postJson<AdminSiteChangeResponse>(url, body, siteLocaleRule);

/** A button, its confirmation dialog and the step-up; the answer refreshes the page. */
function ConfirmedChange({
  button,
  buttonLabel,
  buttonClass,
  title,
  text,
  confirm,
  danger = false,
  call,
  done,
  children,
  disabled = false,
  onOpen,
}: {
  button: ReactNode;
  buttonLabel: string;
  buttonClass?: string;
  title: string;
  text: string;
  confirm: string;
  danger?: boolean;
  call: () => Promise<StaffCall<AdminSiteChangeResponse>>;
  done: (changed: boolean) => string;
  children?: ReactNode;
  disabled?: boolean;
  /** Called when the dialog opens (a form validates first; false keeps it closed). */
  onOpen?: () => boolean;
}) {
  const router = useRouter();
  const t = useT();
  const step = useStepUp();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  function close() {
    setOpen(false);
    setError(null);
    step.clear();
  }

  async function run() {
    setBusy(true);
    setError(null);
    await step.run(call, (res) => {
      step.clear();
      if (!res.ok) {
        setError(res.message || t("sitesPage.manage.failed"));
        return;
      }
      setOpen(false);
      setStatus(done(res.data.changed));
      router.refresh();
    });
    setBusy(false);
  }

  return (
    <>
      <button
        type="button"
        className={buttonClass ?? cx(buttonStyles.ghost, "h-8 px-2 text-sm")}
        disabled={disabled}
        onClick={() => {
          setStatus(null);
          if (onOpen && !onOpen()) return;
          setOpen(true);
        }}
        aria-label={buttonLabel}
        aria-haspopup="dialog"
      >
        {button}
      </button>
      {children}
      {status ? (
        <span role="status" className="text-xs text-ink-3">
          {status}
        </span>
      ) : null}
      {open || step.pending ? (
        <Dialog
          title={title}
          description={<p>{text}</p>}
          size="md"
          danger={danger}
          busy={busy}
          closeLabel={t("common.dialog.close")}
          onClose={close}
        >
          {step.pending ? (
            <StepUpPrompt variant="dialog" retry={step.pending} onCancel={step.clear} />
          ) : (
            <>
              <DialogBody>
                {error ? <FormMessage kind="error">{error}</FormMessage> : null}
              </DialogBody>
              <DialogFooter>
                <button type="button" className={buttonStyles.secondary} onClick={close}>
                  {t("sitesPage.manage.cancel")}
                </button>
                <button
                  type="button"
                  className={danger ? buttonStyles.danger : buttonStyles.primary}
                  disabled={busy}
                  onClick={() => void run()}
                >
                  {busy ? <Spinner size={14} /> : null}
                  <span>{confirm}</span>
                </button>
              </DialogFooter>
            </>
          )}
        </Dialog>
      ) : null}
    </>
  );
}

/** Open a language for editing or switch it off (`enabled`). */
export function LocaleEnabledButton({
  siteId,
  siteName,
  locale,
  enabled,
}: {
  siteId: string;
  siteName: string;
  locale: string;
  enabled: boolean;
}) {
  const t = useT();
  const vars = { locale: locale.toUpperCase(), site: siteName };
  const k = enabled ? "disable" : "enable";
  return (
    <ConfirmedChange
      button={t(`sitesPage.manage.${k}`)}
      buttonLabel={t(`sitesPage.manage.${k}Label`, vars)}
      buttonClass={cx(buttonStyles.ghost, "h-8 px-2 text-sm", enabled && "text-danger")}
      title={t(`sitesPage.manage.${k}Title`, vars)}
      text={t(`sitesPage.manage.${k}Text`, vars)}
      confirm={t(enabled ? "sitesPage.manage.confirmDisable" : "sitesPage.manage.confirmEnable")}
      danger={enabled}
      call={() => change(adminSiteLocaleEnabledApi(siteId, locale), { enabled: !enabled })}
      done={(changed) =>
        !changed
          ? t("sitesPage.manage.unchanged")
          : t(enabled ? "sitesPage.manage.doneDisable" : "sitesPage.manage.doneEnable", vars)
      }
    />
  );
}

/** Make an enabled, public language the visitor default. */
export function LocaleDefaultButton({
  siteId,
  siteName,
  locale,
}: {
  siteId: string;
  siteName: string;
  locale: string;
}) {
  const t = useT();
  const vars = { locale: locale.toUpperCase(), site: siteName };
  return (
    <ConfirmedChange
      button={t("sitesPage.manage.makeDefault")}
      buttonLabel={t("sitesPage.manage.makeDefaultLabel", vars)}
      title={t("sitesPage.manage.makeDefaultTitle", vars)}
      text={t("sitesPage.manage.makeDefaultText", vars)}
      confirm={t("sitesPage.manage.confirmDefault")}
      call={() => change(adminSiteDefaultLocaleApi(siteId), { locale })}
      done={(changed) =>
        changed ? t("sitesPage.manage.doneDefault", vars) : t("sitesPage.manage.unchanged")
      }
    />
  );
}

/** Move a language one place up or down in the site's order. */
export function LocaleMoveButton({
  siteId,
  siteName,
  locale,
  order,
  direction,
}: {
  siteId: string;
  siteName: string;
  locale: string;
  /** Every language of the site in today's order. */
  order: readonly string[];
  direction: "up" | "down";
}) {
  const t = useT();
  const vars = { locale: locale.toUpperCase(), site: siteName };
  const i = order.indexOf(locale);
  const j = direction === "up" ? i - 1 : i + 1;
  const next = [...order];
  if (i >= 0 && j >= 0 && j < order.length) [next[i], next[j]] = [next[j]!, next[i]!];
  return (
    <ConfirmedChange
      button={<span aria-hidden="true">{direction === "up" ? "↑" : "↓"}</span>}
      buttonLabel={t(`sitesPage.manage.${direction}Label`, vars)}
      buttonClass={cx(buttonStyles.ghost, "h-8 w-8 px-0 text-sm")}
      disabled={i < 0 || j < 0 || j >= order.length}
      title={t("sitesPage.manage.orderTitle", vars)}
      text={t("sitesPage.manage.orderText")}
      confirm={t("sitesPage.manage.confirmOrder")}
      call={() => change(adminSiteLocaleOrderApi(siteId), { locales: next })}
      done={(changed) =>
        changed ? t("sitesPage.manage.doneOrder", vars) : t("sitesPage.manage.unchanged")
      }
    />
  );
}

/** Add a language to a site: a BCP 47 tag, checked here and again by the API. */
export function AddLocaleForm({ siteId, siteName }: { siteId: string; siteName: string }) {
  const t = useT();
  const ui = useAdminLocale();
  const id = useId();
  const [tag, setTag] = useState("");
  const [invalid, setInvalid] = useState(false);
  const locale = canonicalTag(tag);
  const vars = { locale: locale.toUpperCase(), site: siteName, name: languageLabel(locale, ui) };
  function check(): boolean {
    const ok = isAddableLocaleTag(locale);
    setInvalid(!ok);
    return ok;
  }
  return (
    <form
      className="space-y-2"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
      }}
    >
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {t("sitesPage.add.field")}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          name="locale"
          value={tag}
          onChange={(e) => {
            setTag(e.target.value);
            setInvalid(false);
          }}
          autoComplete="off"
          spellCheck={false}
          maxLength={35}
          aria-describedby={`${id}-hint`}
          aria-invalid={invalid || undefined}
          className="h-9 w-32 rounded-lg border border-line-strong bg-surface px-2 font-mono text-sm text-ink"
        />
        <ConfirmedChange
          button={t("sitesPage.add.submit")}
          buttonLabel={t("sitesPage.add.submit")}
          buttonClass={buttonStyles.secondary}
          title={t("sitesPage.add.confirmTitle", vars)}
          text={t("sitesPage.add.confirmText", vars)}
          confirm={t("sitesPage.add.confirm")}
          onOpen={check}
          call={() => change(adminSiteLocalesApi(siteId), { locale })}
          done={() => {
            setTag("");
            return t("sitesPage.add.done", vars);
          }}
        />
      </div>
      <p id={`${id}-hint`} className="text-xs text-ink-3">
        {t("sitesPage.add.hint")}
      </p>
      {invalid ? <FormMessage kind="error">{t("sitesPage.add.invalid")}</FormMessage> : null}
    </form>
  );
}

/** "pt_br" → "pt-BR" (the canonical form when the runtime knows it; else as typed, trimmed). */
export function canonicalTag(raw: string): string {
  const tag = raw.trim().replace(/_/g, "-");
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? tag;
  } catch {
    return tag;
  }
}
