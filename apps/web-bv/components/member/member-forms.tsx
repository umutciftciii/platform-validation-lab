"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";

import type { MemberUi } from "@/lib/i18n";
import { plural } from "@/lib/i18n/format";

/**
 * DP-039 (ADR-037): the member area forms of the BV site. Every form posts JSON to this site's
 * server (`/api/member/<action>`, lib/member-api.ts), which forwards it to the platform API with
 * the site's key and relays only the HttpOnly member session cookie. No form ever sees a session
 * token; verification and reset tokens come from the URL fragment (never sent to a server as part
 * of a URL) and are removed from the address bar as soon as they are read.
 */

type Locale = "en" | "nl";

interface ApiAnswer {
  status: number;
  code: string;
  details: unknown[];
  retryAfter: string | null;
}

async function post(action: string, body: unknown, method: "POST" | "PATCH" = "POST"): Promise<ApiAnswer> {
  const res = await fetch(`/api/member/${action}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  const json = (await res.json().catch(() => null)) as { error?: { code?: string; details?: unknown[] } } | null;
  return {
    status: res.status,
    code: json?.error?.code ?? "",
    details: json?.error?.details ?? [],
    retryAfter: res.headers.get("retry-after"),
  };
}

/** The message of an answer that is not a success (a known code first, then the status). */
function problem(ui: MemberUi, locale: string, a: ApiAnswer): string {
  if (a.status === 429) {
    const minutes = Math.max(1, Math.ceil(Number(a.retryAfter ?? "60") / 60));
    return plural(locale, ui.tooMany, minutes);
  }
  if (a.code === "AUTH_PASSWORD_POLICY") return ui.passwordWeak;
  if (a.status === 400 && a.code === "VALIDATION_FAILED") return ui.checkFields;
  return ui.failed;
}

/** The fields a 400 names (`details[].path`), for aria-invalid. */
function invalidFields(a: ApiAnswer): string[] {
  return a.details
    .map((d) => (typeof d === "object" && d !== null && "path" in d ? String((d as { path: unknown }).path) : ""))
    .filter(Boolean);
}

type State =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "done" }
  | { kind: "error"; message: string; fields: string[]; extra?: "resend" };

function useForm() {
  const [state, setState] = useState<State>({ kind: "idle" });
  const invalid = (name: string) => state.kind === "error" && state.fields.includes(name);
  return { state, setState, invalid, sending: state.kind === "sending" };
}

function ErrorNote({ id, state }: { id: string; state: State }) {
  if (state.kind !== "error") return null;
  return (
    <p id={id} role="alert" className="tp-contact-alert tp-contact-alert-error member-error">
      {state.message}
    </p>
  );
}

function Field({
  label,
  required,
  optionalLabel,
  wide,
  children,
  hint,
}: {
  label: string;
  required?: boolean;
  optionalLabel?: string;
  wide?: boolean;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className={`tp-contact-field${wide ? " tp-contact-field-wide" : ""}`}>
      <span className="tp-contact-field-label">
        {label}
        {required ? <span aria-hidden="true"> *</span> : optionalLabel ? <> {optionalLabel}</> : null}
      </span>
      {children}
      {hint ? <span className="member-hint">{hint}</span> : null}
    </label>
  );
}

function Done({ title, children }: { title: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: false }), []);
  return (
    <div className="tp-contact-form" ref={ref} tabIndex={-1} aria-live="polite">
      <h2 className="tp-contact-form-title">{title}</h2>
      <div className="tp-contact-form-note" role="status">
        {children}
      </div>
    </div>
  );
}

/**
 * The token of `#t=<token>`, read once per page load; the fragment is then removed from the
 * address bar. undefined on the server (no fragment there), null without a well-formed token.
 */
let fragmentToken: string | null | undefined;
function readFragmentToken(): string | null {
  if (fragmentToken === undefined) {
    const m = /(?:^#|&)t=([A-Za-z0-9_-]{43})(?:&|$)/.exec(window.location.hash);
    if (window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    fragmentToken = m ? (m[1] as string) : null;
  }
  return fragmentToken;
}
const noSubscription = () => () => {};

function useFragmentToken(): string | null | undefined {
  return useSyncExternalStore(noSubscription, readFragmentToken, () => undefined);
}

// ---------------------------------------------------------------------------------------------

export function SignInForm({
  ui,
  locale,
  next,
  registerHref,
  forgotHref,
}: {
  ui: MemberUi;
  locale: Locale;
  next: string;
  registerHref: string;
  forgotHref: string;
}) {
  const { state, setState, invalid, sending } = useForm();
  const [resent, setResent] = useState(false);
  const emailRef = useRef("");

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    emailRef.current = String(data.get("email") ?? "");
    setState({ kind: "sending" });
    setResent(false);
    try {
      const a = await post("login", { email: emailRef.current, password: String(data.get("password") ?? "") });
      if (a.status === 200) {
        window.location.assign(next);
        return;
      }
      if (a.status === 401) {
        setState({ kind: "error", message: ui.invalidCredentials, fields: [] });
      } else if (a.status === 409) {
        setState({ kind: "error", message: ui.unverified, fields: [], extra: "resend" });
      } else {
        setState({ kind: "error", message: problem(ui, locale, a), fields: invalidFields(a) });
      }
    } catch {
      setState({ kind: "error", message: ui.noConnection, fields: [] });
    }
  }

  async function resend() {
    try {
      await post("verify/resend", { email: emailRef.current, locale });
      setResent(true);
    } catch {
      setState({ kind: "error", message: ui.noConnection, fields: [] });
    }
  }

  return (
    <div className="tp-contact-form">
      <form className="tp-contact-fields" onSubmit={onSubmit} aria-describedby={state.kind === "error" ? "signin-error" : undefined}>
        <fieldset className="tp-contact-fieldset member-fieldset" disabled={sending}>
          <legend className="sr-only">{ui.signInTitle}</legend>
          <Field label={ui.email} required wide>
            <input name="email" type="email" required maxLength={254} autoComplete="email" inputMode="email" className="tp-contact-input" aria-invalid={invalid("email")} />
          </Field>
          <Field label={ui.password} required wide>
            <input name="password" type="password" required maxLength={256} autoComplete="current-password" className="tp-contact-input" aria-invalid={invalid("password")} />
          </Field>
          <button type="submit" className="tp-button tp-contact-submit">
            {sending ? ui.sending : ui.signIn}
          </button>
        </fieldset>
      </form>
      <ErrorNote id="signin-error" state={state} />
      {state.kind === "error" && state.extra === "resend" ? (
        resent ? (
          <p className="member-hint mt-3" role="status">{ui.resent}</p>
        ) : (
          <button type="button" className="tp-contact-inline-link mt-3" onClick={resend}>
            {ui.resend}
          </button>
        )
      ) : null}
      <p className="member-links">
        <a href={forgotHref} className="tp-contact-inline-link">{ui.forgotLink}</a>
        <span>
          {ui.noAccount} <a href={registerHref} className="tp-contact-inline-link">{ui.registerLink}</a>
        </span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

export function RegisterForm({
  ui,
  locale,
  countries,
  privacy,
  signInHref,
}: {
  ui: MemberUi;
  locale: Locale;
  countries: { code: string; name: string }[];
  privacy: { version: string; text: string; href: string | null };
  signInHref: string;
}) {
  const { state, setState, invalid, sending } = useForm();
  const [email, setEmail] = useState("");

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (k: string) => String(data.get(k) ?? "");
    setState({ kind: "sending" });
    try {
      const a = await post("register", {
        email: text("email"),
        password: text("password"),
        displayName: text("displayName"),
        company: text("company"),
        jobTitle: text("jobTitle"),
        phone: text("phone"),
        country: text("country"),
        locale: text("locale") === "nl" ? "nl" : "en",
        privacyNoticeAccepted: data.get("privacy") === "on",
        privacyNoticeVersion: privacy.version,
        // DP-466: the language of the notice text shown (the page), for the evidence (ADR-039 D3).
        privacyNoticeLocale: locale,
      });
      if (a.status === 202) {
        setEmail(text("email"));
        setState({ kind: "done" });
        return;
      }
      setState({ kind: "error", message: problem(ui, locale, a), fields: invalidFields(a) });
    } catch {
      setState({ kind: "error", message: ui.noConnection, fields: [] });
    }
  }

  if (state.kind === "done") {
    return (
      <Done title={ui.registeredTitle}>
        <p>{ui.registeredText.replace("{email}", email)}</p>
      </Done>
    );
  }

  return (
    <div className="tp-contact-form">
      <form className="tp-contact-fields" onSubmit={onSubmit} aria-describedby={state.kind === "error" ? "register-error" : undefined}>
        <fieldset className="tp-contact-fieldset" disabled={sending}>
          <legend className="sr-only">{ui.registerTitle}</legend>
          <Field label={ui.displayName} required>
            <input name="displayName" required maxLength={200} autoComplete="name" className="tp-contact-input" aria-invalid={invalid("displayName")} />
          </Field>
          <Field label={ui.email} required>
            <input name="email" type="email" required maxLength={254} autoComplete="email" inputMode="email" className="tp-contact-input" aria-invalid={invalid("email")} />
          </Field>
          <Field label={ui.company} optionalLabel={ui.optional}>
            <input name="company" maxLength={200} autoComplete="organization" className="tp-contact-input" aria-invalid={invalid("company")} />
          </Field>
          <Field label={ui.jobTitle} optionalLabel={ui.optional}>
            <input name="jobTitle" maxLength={120} autoComplete="organization-title" className="tp-contact-input" aria-invalid={invalid("jobTitle")} />
          </Field>
          <Field label={ui.phone} optionalLabel={ui.optional}>
            <input name="phone" type="tel" maxLength={40} autoComplete="tel" className="tp-contact-input" aria-invalid={invalid("phone")} />
          </Field>
          <Field label={ui.country} optionalLabel={ui.optional}>
            <select name="country" defaultValue="" className="tp-contact-input" aria-invalid={invalid("country")}>
              <option value="">{ui.select}</option>
              {countries.map((c) => (
                <option key={c.code} value={c.code}>{c.name}</option>
              ))}
            </select>
          </Field>
          <Field label={ui.language} required>
            <select name="locale" defaultValue={locale} className="tp-contact-input">
              <option value="en">English</option>
              <option value="nl">Nederlands</option>
            </select>
          </Field>
          <Field label={ui.password} required hint={ui.passwordHint}>
            <input name="password" type="password" required minLength={15} maxLength={256} autoComplete="new-password" className="tp-contact-input" aria-invalid={invalid("password")} />
          </Field>
          <div className="tp-contact-notice tp-contact-field-wide" role="group" aria-labelledby="register-privacy">
            <p id="register-privacy" className="tp-contact-notice-title">{ui.privacyLegend}</p>
            <p>{privacy.text}</p>
            {privacy.href ? (
              <a href={privacy.href} className="tp-contact-inline-link">{ui.readPrivacyPolicy}</a>
            ) : null}
            <label className="member-check">
              <input name="privacy" type="checkbox" required aria-invalid={invalid("privacyNoticeAccepted")} />
              <span>{ui.privacyAccept}</span>
            </label>
          </div>
          <button type="submit" className="tp-button tp-contact-submit">
            {sending ? ui.sending : ui.register}
          </button>
        </fieldset>
      </form>
      <ErrorNote id="register-error" state={state} />
      <p className="member-links">
        <span>
          {ui.haveAccount} <a href={signInHref} className="tp-contact-inline-link">{ui.signInLink}</a>
        </span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

export function VerifyView({ ui, signInHref }: { ui: MemberUi; signInHref: string }) {
  const token = useFragmentToken();
  const [answer, setAnswer] = useState<"pending" | "ok" | "invalid" | "failed">("pending");
  const started = useRef(false);
  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    post("verify", { token })
      .then((a) => setAnswer(a.status === 204 ? "ok" : a.status === 400 ? "invalid" : "failed"))
      .catch(() => setAnswer("failed"));
  }, [token]);
  const result = token === null ? "invalid" : answer;

  if (result === "pending") {
    return (
      <p className="tp-contact-form-note" role="status">{ui.verifying}</p>
    );
  }
  if (result === "ok") {
    return (
      <Done title={ui.verifiedTitle}>
        <p>{ui.verifiedText}</p>
        <p className="mt-3">
          <a href={signInHref} className="tp-button">{ui.signIn}</a>
        </p>
      </Done>
    );
  }
  return (
    <p className="tp-contact-alert tp-contact-alert-error member-error" role="alert">
      {result === "invalid" ? ui.linkInvalid : ui.failed}
    </p>
  );
}

// ---------------------------------------------------------------------------------------------

export function ForgotForm({ ui, locale }: { ui: MemberUi; locale: Locale }) {
  const { state, setState, invalid, sending } = useForm();
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setState({ kind: "sending" });
    try {
      const a = await post("password/forgot", { email: String(data.get("email") ?? ""), locale });
      if (a.status === 202) setState({ kind: "done" });
      else setState({ kind: "error", message: problem(ui, locale, a), fields: invalidFields(a) });
    } catch {
      setState({ kind: "error", message: ui.noConnection, fields: [] });
    }
  }
  if (state.kind === "done") {
    return (
      <Done title={ui.forgotTitle}>
        <p>{ui.forgotSent}</p>
      </Done>
    );
  }
  return (
    <div className="tp-contact-form">
      <form className="tp-contact-fields" onSubmit={onSubmit}>
        <fieldset className="tp-contact-fieldset member-fieldset" disabled={sending}>
          <legend className="sr-only">{ui.forgotTitle}</legend>
          <Field label={ui.email} required wide>
            <input name="email" type="email" required maxLength={254} autoComplete="email" inputMode="email" className="tp-contact-input" aria-invalid={invalid("email")} />
          </Field>
          <button type="submit" className="tp-button tp-contact-submit">
            {sending ? ui.sending : ui.forgotSubmit}
          </button>
        </fieldset>
      </form>
      <ErrorNote id="forgot-error" state={state} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

export function ResetForm({
  ui,
  locale,
  signInHref,
  forgotHref,
}: {
  ui: MemberUi;
  locale: Locale;
  signInHref: string;
  forgotHref: string;
}) {
  const token = useFragmentToken();
  const { state, setState, invalid, sending } = useForm();
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    const data = new FormData(event.currentTarget);
    setState({ kind: "sending" });
    try {
      const a = await post("password/reset", { token, password: String(data.get("password") ?? "") });
      if (a.status === 204) setState({ kind: "done" });
      else if (a.status === 400 && a.code === "AUTH_TOKEN_INVALID") {
        setState({ kind: "error", message: ui.resetInvalid, fields: [] });
      } else setState({ kind: "error", message: problem(ui, locale, a), fields: invalidFields(a) });
    } catch {
      setState({ kind: "error", message: ui.noConnection, fields: [] });
    }
  }
  if (token === undefined) return null;
  if (token === null) {
    return (
      <p className="tp-contact-alert tp-contact-alert-error member-error" role="alert">
        {ui.resetInvalid} <a href={forgotHref} className="tp-contact-inline-link">{ui.forgotSubmit}</a>
      </p>
    );
  }
  if (state.kind === "done") {
    return (
      <Done title={ui.resetTitle}>
        <p>{ui.resetDone}</p>
        <p className="mt-3">
          <a href={signInHref} className="tp-button">{ui.signIn}</a>
        </p>
      </Done>
    );
  }
  return (
    <div className="tp-contact-form">
      <form className="tp-contact-fields" onSubmit={onSubmit}>
        <fieldset className="tp-contact-fieldset member-fieldset" disabled={sending}>
          <legend className="sr-only">{ui.resetTitle}</legend>
          <Field label={ui.newPassword} required wide hint={ui.passwordHint}>
            <input name="password" type="password" required minLength={15} maxLength={256} autoComplete="new-password" className="tp-contact-input" aria-invalid={invalid("password")} />
          </Field>
          <button type="submit" className="tp-button tp-contact-submit">
            {sending ? ui.sending : ui.resetSubmit}
          </button>
        </fieldset>
      </form>
      <ErrorNote id="reset-error" state={state} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

export interface ProfileValues {
  displayName: string;
  company: string;
  jobTitle: string;
  phone: string;
  country: string;
  locale: Locale;
}

export function ProfileForm({
  ui,
  locale,
  countries,
  initial,
}: {
  ui: MemberUi;
  locale: Locale;
  countries: { code: string; name: string }[];
  initial: ProfileValues;
}) {
  const { state, setState, invalid, sending } = useForm();
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (k: string) => String(data.get(k) ?? "");
    setState({ kind: "sending" });
    try {
      const a = await post(
        "profile",
        {
          displayName: text("displayName"),
          company: text("company"),
          jobTitle: text("jobTitle"),
          phone: text("phone"),
          country: text("country"),
          locale: text("locale") === "nl" ? "nl" : "en",
        },
        "PATCH",
      );
      if (a.status === 200 || a.status === 204) setState({ kind: "done" });
      else if (a.status === 401) window.location.reload();
      else setState({ kind: "error", message: problem(ui, locale, a), fields: invalidFields(a) });
    } catch {
      setState({ kind: "error", message: ui.noConnection, fields: [] });
    }
  }
  return (
    <form className="tp-contact-fields" onSubmit={onSubmit} onChange={() => state.kind === "done" && setState({ kind: "idle" })}>
      <fieldset className="tp-contact-fieldset" disabled={sending}>
        <legend className="sr-only">{ui.profileTitle}</legend>
        <Field label={ui.displayName} required>
          <input name="displayName" required maxLength={200} defaultValue={initial.displayName} autoComplete="name" className="tp-contact-input" aria-invalid={invalid("displayName")} />
        </Field>
        <Field label={ui.company} optionalLabel={ui.optional}>
          <input name="company" maxLength={200} defaultValue={initial.company} autoComplete="organization" className="tp-contact-input" aria-invalid={invalid("company")} />
        </Field>
        <Field label={ui.jobTitle} optionalLabel={ui.optional}>
          <input name="jobTitle" maxLength={120} defaultValue={initial.jobTitle} autoComplete="organization-title" className="tp-contact-input" aria-invalid={invalid("jobTitle")} />
        </Field>
        <Field label={ui.phone} optionalLabel={ui.optional}>
          <input name="phone" type="tel" maxLength={40} defaultValue={initial.phone} autoComplete="tel" className="tp-contact-input" aria-invalid={invalid("phone")} />
        </Field>
        <Field label={ui.country} optionalLabel={ui.optional}>
          <select name="country" defaultValue={initial.country} className="tp-contact-input" aria-invalid={invalid("country")}>
            <option value="">{ui.select}</option>
            {countries.map((c) => (
              <option key={c.code} value={c.code}>{c.name}</option>
            ))}
          </select>
        </Field>
        <Field label={ui.language} required>
          <select name="locale" defaultValue={initial.locale} className="tp-contact-input">
            <option value="en">English</option>
            <option value="nl">Nederlands</option>
          </select>
        </Field>
        <button type="submit" className="tp-button tp-contact-submit">
          {sending ? ui.sending : ui.save}
        </button>
      </fieldset>
      {state.kind === "done" ? (
        <p className="tp-contact-form-note" role="status">{ui.saved}</p>
      ) : (
        <ErrorNote id="profile-error" state={state} />
      )}
    </form>
  );
}

export function PasswordChangeForm({ ui, locale }: { ui: MemberUi; locale: Locale }) {
  const { state, setState, invalid, sending } = useForm();
  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setState({ kind: "sending" });
    try {
      const a = await post("password/change", {
        currentPassword: String(data.get("currentPassword") ?? ""),
        newPassword: String(data.get("newPassword") ?? ""),
      });
      if (a.status === 204) {
        form.reset();
        setState({ kind: "done" });
      } else if (a.status === 401 && a.code === "AUTH_INVALID_CREDENTIALS") {
        setState({ kind: "error", message: ui.wrongPassword, fields: ["currentPassword"] });
      } else if (a.status === 401) window.location.reload();
      else setState({ kind: "error", message: problem(ui, locale, a), fields: invalidFields(a) });
    } catch {
      setState({ kind: "error", message: ui.noConnection, fields: [] });
    }
  }
  return (
    <form className="tp-contact-fields" onSubmit={onSubmit}>
      <fieldset className="tp-contact-fieldset" disabled={sending}>
        <legend className="sr-only">{ui.passwordTitle}</legend>
        <Field label={ui.currentPassword} required>
          <input name="currentPassword" type="password" required maxLength={256} autoComplete="current-password" className="tp-contact-input" aria-invalid={invalid("currentPassword")} />
        </Field>
        <Field label={ui.newPassword} required hint={ui.passwordHint}>
          <input name="newPassword" type="password" required minLength={15} maxLength={256} autoComplete="new-password" className="tp-contact-input" aria-invalid={invalid("newPassword")} />
        </Field>
        <button type="submit" className="tp-button tp-contact-submit">
          {sending ? ui.sending : ui.changePassword}
        </button>
      </fieldset>
      {state.kind === "done" ? (
        <p className="tp-contact-form-note" role="status">{ui.passwordChanged}</p>
      ) : (
        <ErrorNote id="password-error" state={state} />
      )}
    </form>
  );
}

export function SignOutButton({ ui, after }: { ui: MemberUi; after: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="tp-button tp-button-outline member-signout"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await post("logout", {}).catch(() => null);
        window.location.assign(after);
      }}
    >
      {ui.signOut}
    </button>
  );
}

// ---------------------------------------------------------------------------------------------

/**
 * DP-466 (ADR-039 D3): the member confirms the member privacy notice once — on the account page
 * or on a document page — never per download. The text is contracts' MEMBER_PRIVACY_NOTICE_TEXT
 * of the page's language (the API stores its version, language and SHA-256); a confirmed member
 * sees the page again with downloads open.
 */
export function MemberNoticeForm({
  ui,
  locale,
  notice,
  source,
}: {
  ui: MemberUi;
  locale: Locale;
  notice: { version: string; text: string };
  source: "ACCOUNT_PAGE" | "DOCUMENT_PAGE";
}) {
  const router = useRouter();
  const { state, setState, invalid, sending } = useForm();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (new FormData(event.currentTarget).get("notice") !== "on") {
      setState({ kind: "error", message: ui.checkFields, fields: ["notice"] });
      return;
    }
    setState({ kind: "sending" });
    try {
      const a = await post("privacy-notice", { version: notice.version, locale, source });
      if (a.status === 204) {
        setState({ kind: "done" });
        router.refresh();
        return;
      }
      setState({ kind: "error", message: problem(ui, locale, a), fields: invalidFields(a) });
    } catch {
      setState({ kind: "error", message: ui.noConnection, fields: [] });
    }
  }

  if (state.kind === "done") {
    return (
      <p className="tp-contact-form-note" role="status">
        {ui.noticeConfirmed}
      </p>
    );
  }
  return (
    <form
      className="tp-contact-notice member-notice"
      onSubmit={onSubmit}
      aria-labelledby={`member-notice-${source}`}
      aria-describedby={state.kind === "error" ? `member-notice-error-${source}` : undefined}
    >
      <fieldset disabled={sending}>
        <p id={`member-notice-${source}`} className="tp-contact-notice-title">
          {ui.noticeTitle}
        </p>
        <p>{notice.text}</p>
        <p className="member-hint">{ui.noticeIntro}</p>
        <label className="member-check">
          <input name="notice" type="checkbox" required aria-invalid={invalid("notice")} />
          <span>{ui.noticeAccept}</span>
        </label>
        <button type="submit" className="tp-button tp-contact-submit">
          {sending ? ui.sending : ui.noticeConfirm}
        </button>
      </fieldset>
      <ErrorNote id={`member-notice-error-${source}`} state={state} />
    </form>
  );
}
