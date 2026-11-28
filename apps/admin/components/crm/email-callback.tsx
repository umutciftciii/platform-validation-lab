"use client";
/**
 * CRM-6 (ADR-032 D15): finishes a mailbox connection on the provider's redirect. Reads `state` and
 * `code` (or `error`) from the address once, replaces the address so the code never stays in the
 * history or a Referer, and posts them to the API. Shows the outcome; never retries a code.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { finishConnect } from "../../lib/crm-email-client";
import { FormMessage } from "../catalog/parts";
import { useT } from "../i18n/locale-provider";
import { buttonStyles, Spinner } from "../ui";

type State =
  | { kind: "working" }
  | { kind: "missing" }
  | { kind: "done"; outcome: "connected" | "reconnected"; address: string }
  | { kind: "failed"; message: string };

export function EmailCallback() {
  const t = useT();
  const [state, setState] = useState<State>({ kind: "working" });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const s = params.get("state");
    const code = params.get("code");
    const error = params.get("error");
    // The code is single-use and secret: off the address bar before anything else.
    window.history.replaceState(null, "", window.location.pathname);
    async function finish(): Promise<State> {
      if (!s || (!code && !error)) return { kind: "missing" };
      const res = await finishConnect({
        state: s.slice(0, 200),
        ...(code ? { code: code.slice(0, 4096) } : {}),
        ...(error ? { error: error.slice(0, 200) } : {}),
      });
      return res.ok
        ? { kind: "done", outcome: res.data.outcome, address: res.data.mailbox.address }
        : { kind: "failed", message: res.message };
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
      {state.kind !== "working" ? (
        <Link key="back" href="/crm/email" className={buttonStyles.secondary}>
          {t("crmEmail.callback.back")}
        </Link>
      ) : null}
    </div>
  );
}
