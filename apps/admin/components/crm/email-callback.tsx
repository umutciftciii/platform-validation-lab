"use client";
/**
 * CRM-6 (ADR-032 D15): finishes a mailbox connection on the provider's redirect. Reads `state` and
 * `code` (or `error`) from the address once, replaces the address so the code never stays in the
 * history or a Referer, and posts them to the API. Shows the outcome; never retries a code.
 * DP-365: the page loads without a session (cross-site return, SameSite=Strict cookie); the post
 * is same-origin and carries it. Signed out: says so, connects nothing (lib/oauth-return.ts).
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { finishConnect } from "../../lib/crm-email-client";
import { finishOAuthReturn, takeOAuthParams } from "../../lib/oauth-return";
import { FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner } from "../ui";

type State =
  | { kind: "working" }
  | { kind: "missing" }
  | { kind: "signed_out" }
  | { kind: "done"; outcome: "connected" | "reconnected"; address: string }
  | { kind: "failed"; message: string };

export function EmailCallback() {
  const t = useT();
  const [state, setState] = useState<State>({ kind: "working" });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const body = takeOAuthParams(window.location, window.history);
    async function finish(): Promise<State> {
      const res = await finishOAuthReturn(body, finishConnect);
      return res.kind === "done"
        ? { kind: "done", outcome: res.data.outcome, address: res.data.mailbox.address }
        : res;
    }
    void finish().then(setState);
  }, []);

  return (
    <div className="max-w-xl space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-panel">
      {state.kind === "working" ? (
        <p key="working" className="flex items-center gap-2 text-sm text-ink-2" role="status">
          <Spinner size={16} />
          {t("crmEmail.callback.working")}
        </p>
      ) : null}
      {state.kind === "missing" ? (
        <p key="missing" className="text-sm text-ink-2">
          {t("crmEmail.callback.missing")}
        </p>
      ) : null}
      {state.kind === "signed_out" ? (
        <FormMessage key="signed_out" kind="error">
          <span>{t("crmEmail.callback.signedOut")}</span>
        </FormMessage>
      ) : null}
      {state.kind === "done" ? (
        <FormMessage key="done" kind="success">
          <span>
            {state.outcome === "connected"
              ? t("crmEmail.callback.connected")
              : t("crmEmail.callback.reconnected")}{" "}
            <span className="break-all font-medium">{state.address}</span>
          </span>
        </FormMessage>
      ) : null}
      {state.kind === "failed" ? (
        <FormMessage key="failed" kind="error">
          <span>
            {t("crmEmail.callback.failed")} {state.message}
          </span>
        </FormMessage>
      ) : null}
      {state.kind === "signed_out" ? (
        <Link key="login" href="/login" className={buttonStyles.primary}>
          {t("crmEmail.callback.signIn")}
        </Link>
      ) : null}
      {state.kind !== "working" ? (
        <Link key="back" href="/crm/email/settings" className={buttonStyles.secondary}>
          {t("crmEmail.callback.back")}
        </Link>
      ) : null}
    </div>
  );
}
