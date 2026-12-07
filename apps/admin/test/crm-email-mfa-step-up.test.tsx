// CRM-EMAIL-MFA (DP-478): the inline step-up prompt must never be a <form>. The e-mail provider and
// encryption key cards (CRM → E-mail → Settings) show it inside their own form; a nested form made
// the browser submit natively ("Confirm" reloaded the page with a GET, the typed values were lost
// and the code was never sent). The real-browser flow (wrong and right code, desktop and mobile,
// EN/TR) is in the PR's acceptance report; these tests keep the structure from coming back.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { LocaleProvider } from "../components/i18n/locale-provider";
import { StepUpPrompt } from "../components/owner/owner-actions";
import type { AdminLocale } from "../lib/i18n/config";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/crm/email/configuration",
}));

const render = (node: ReactElement, locale: AdminLocale = "en") =>
  renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
const noop = async () => undefined;
const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;

describe("StepUpPrompt (inline) inside a card's form", () => {
  it("adds no form of its own: the card's form stays the only one", () => {
    const html = render(
      <form aria-label="card">
        <input aria-label="Reason" />
        <StepUpPrompt retry={noop} onCancel={() => undefined} />
        <button type="submit">Save</button>
      </form>,
    );
    expect(count(html, /<form\b/g)).toBe(1);
    expect(html).toContain('role="group"');
    expect(html).toMatch(/autocomplete="one-time-code"/i);
    // Its own buttons are plain buttons: neither submits the card's form.
    const prompt = html.slice(html.indexOf('role="group"'), html.lastIndexOf("</div>"));
    expect(prompt).not.toContain('type="submit"');
    expect(count(prompt, /type="button"/g)).toBe(2);
  });

  it("keeps the labels in both admin languages", () => {
    const en = render(<StepUpPrompt retry={noop} onCancel={() => undefined} />, "en");
    expect(en).toContain('aria-label="Confirm with your authenticator"');
    expect(en).toContain("Authenticator code");
    expect(en).toContain(">Confirm<");
    expect(en).toContain(">Cancel<");
    const tr = render(<StepUpPrompt retry={noop} onCancel={() => undefined} />, "tr");
    expect(tr).toContain('aria-label="Doğrulayıcınızla onaylayın"');
    expect(tr).toContain("Doğrulama kodu");
    expect(tr).toContain(">Onayla<");
    expect(tr).toContain(">İptal<");
  });

  it("the confirm button starts disabled until a code is typed", () => {
    const html = render(<StepUpPrompt retry={noop} onCancel={() => undefined} />);
    expect(html).toMatch(/<button type="button"[^>]*disabled=""[^>]*>.*?Confirm/);
  });
});

describe("StepUpPrompt (dialog) — the dialog's own step, unchanged", () => {
  it("is one form with a submit button (it replaces the dialog's form, never nests in it)", () => {
    const html = render(<StepUpPrompt variant="dialog" retry={noop} onCancel={() => undefined} />);
    expect(count(html, /<form\b/g)).toBe(1);
    expect(html).toContain('type="submit"');
  });
});

/** Every admin component file (the sweep in DP-478 covered them all). */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return p.endsWith(".tsx") ? [p] : [];
  });
}

describe("no dialog step-up inside a form", () => {
  // The dialog variant IS a form, so it may only take the place of a form, never sit inside one.
  // A cheap structural check per component function: between the function's start and the prompt,
  // no <form>/<DialogForm> is left open.
  it("holds for every component that renders the dialog variant", () => {
    const offenders: string[] = [];
    for (const file of sources(join(__dirname, "..", "components"))) {
      const src = readFileSync(file, "utf8");
      const re = /<StepUpPrompt[^>]*variant="dialog"|stepUp\(\s*"dialog"\s*\)/g;
      for (let m = re.exec(src); m; m = re.exec(src)) {
        const before = src.slice(0, m.index);
        const start = Math.max(
          before.lastIndexOf("\nexport function "),
          before.lastIndexOf("\nfunction "),
        );
        const scope = before.slice(start);
        const open = count(scope, /<(form|DialogForm)\b/g);
        const closed = count(scope, /<\/(form|DialogForm)>/g);
        if (open > closed) offenders.push(`${file}:${before.split("\n").length}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("DP-478: EN renders of the system owner area changed only where approved", () => {
  // owner-en was recorded again; the recording it replaces is kept in fixtures/dp478-en. The only
  // change: the inline step-up prompt's <form> became a group and its confirm button a plain
  // button. Not one text, nothing else.
  const load = (dir: string): Record<string, string> =>
    JSON.parse(
      gunzipSync(readFileSync(join(__dirname, "fixtures", dir, "owner-en.json.gz"))).toString(
        "utf8",
      ),
    );
  const before = load("dp478-en");
  const after = load("catalog-en");
  const OPEN =
    'class="space-y-3 rounded-xl border border-line bg-surface-2 p-4" aria-label="Confirm with your authenticator">';
  function approved(html: string): string {
    let out = html;
    for (let i = out.indexOf(`<form ${OPEN}`); i >= 0; i = out.indexOf(`<form ${OPEN}`)) {
      const end = out.indexOf("</form>", i);
      const inner = out
        .slice(i + `<form ${OPEN}`.length, end)
        .replace('<button type="submit"', '<button type="button"');
      out = `${out.slice(0, i)}<div role="group" ${OPEN}${inner}</div>${out.slice(end + 7)}`;
    }
    return out;
  }

  it("keeps every render; only the step-up prompts changed, exactly as approved", () => {
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed).toHaveLength(5);
    for (const k of Object.keys(before)) expect(after[k], k).toBe(approved(before[k]!));
    expect(Object.values(after).join("\n")).not.toContain(`<form ${OPEN}`);
  });
});
