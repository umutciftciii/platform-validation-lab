"use client";
/**
 * NL-1 (DP-431, ADR-028 D14): show or hide a language of a site for visitors. The API decides
 * (`site:manage`, fresh MFA step-up, audit `site.locale_changed`); this button only asks for the
 * confirmation and, when the API wants it, the authenticator code.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  adminSiteLocaleVisibilityApi,
  type AdminSiteLocaleVisibilityResponse,
} from "@dream/contracts";
import { postJson } from "../../lib/staff-client";
import { siteLocaleRule } from "./locale-actions";
import { FormMessage } from "../catalog/parts";
import { Dialog, DialogBody, DialogFooter } from "../dialog";
import { StepUpPrompt, useStepUp } from "../owner/owner-actions";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, cx, Spinner } from "../ui";

export function LocaleVisibilityButton({
  siteId,
  siteName,
  locale,
  isPublic,
}: {
  siteId: string;
  siteName: string;
  locale: string;
  isPublic: boolean;
}) {
  const router = useRouter();
  const t = useT();
  const step = useStepUp();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const vars = { locale: locale.toUpperCase(), site: siteName };
  const action = isPublic ? "hide" : "show";

  function close() {
    setOpen(false);
    setError(null);
    step.clear();
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    await step.run(
      () =>
        postJson<AdminSiteLocaleVisibilityResponse>(
          adminSiteLocaleVisibilityApi(siteId, locale),
          { public: !isPublic },
          siteLocaleRule,
        ),
      (res) => {
        step.clear();
        if (!res.ok) {
          setError(res.message || t("sitesPage.visibility.failed"));
          return;
        }
        setOpen(false);
        setDone(
          !res.data.changed
            ? t("sitesPage.visibility.unchanged", vars)
            : isPublic
              ? t("sitesPage.visibility.doneHidden", vars)
              : t("sitesPage.visibility.doneShown", vars),
        );
        router.refresh();
      },
    );
    setBusy(false);
  }

  return (
    <>
      <button
        type="button"
        className={cx(buttonStyles.ghost, "h-8 px-2 text-sm", isPublic && "text-danger")}
        onClick={() => {
          setDone(null);
          setOpen(true);
        }}
        aria-label={t(`sitesPage.visibility.${action}Label`, vars)}
        aria-haspopup="dialog"
      >
        {t(`sitesPage.visibility.${action}`)}
      </button>
      {done ? (
        <span role="status" className="text-xs text-ink-3">
          {done}
        </span>
      ) : null}
      {open || step.pending ? (
        <Dialog
          title={t(`sitesPage.visibility.${action}Title`, vars)}
          description={<p>{t(`sitesPage.visibility.${action}Text`, vars)}</p>}
          size="md"
          danger={isPublic}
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
                  {t("sitesPage.visibility.cancel")}
                </button>
                <button
                  type="button"
                  className={isPublic ? buttonStyles.danger : buttonStyles.primary}
                  disabled={busy}
                  onClick={() => void confirm()}
                >
                  {busy ? <Spinner size={14} /> : null}
                  <span>
                    {t(
                      isPublic
                        ? "sitesPage.visibility.confirmHide"
                        : "sitesPage.visibility.confirmShow",
                    )}
                  </span>
                </button>
              </DialogFooter>
            </>
          )}
        </Dialog>
      ) : null}
    </>
  );
}
