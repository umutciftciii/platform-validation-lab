// EMAIL-SETUP E3 (ADR-032 D23): how the two synchronisation streams of a mailbox are shown — new
// mail and the history scan apart, a percent only when the total is known (IMAP), otherwise the
// count and the dates, a wait for the provider's quota (not an error; no new approval), the last
// good run of each stream and the history period — and the period chosen when connecting.
// English and Turkish.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CrmEmailOverviewResponse, CrmMailbox, CrmMailboxSync } from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/crm/email",
}));

const { MailboxList, ConnectMailbox } = await import("../components/crm/email-mailboxes");

const ME = "0190f3a0-0000-7000-8000-000000009100";
const BV = "0190f3a0-0000-7000-8000-000000000001";
const AT = "2026-11-30T09:15:00.000Z"; // 10:15 Amsterdam
const QUOTA = "2026-11-30T09:20:00.000Z"; // 10:20 Amsterdam

const sync = (over: {
  current?: Partial<CrmMailboxSync["current"]>;
  history?: Partial<CrmMailboxSync["history"]>;
  quota?: Partial<CrmMailboxSync["quota"]>;
}): CrmMailboxSync => ({
  current: { started: true, lastSuccessAt: AT, ...over.current },
  history: {
    state: "running",
    windowDays: 7,
    windowChosen: true,
    from: "2026-11-23T09:00:00.000Z",
    until: "2026-11-30T09:00:00.000Z",
    processed: 450,
    total: null,
    percent: null,
    reachedAt: "2026-11-27T12:00:00.000Z",
    lastSuccessAt: AT,
    ...over.history,
  },
  quota: { waiting: false, until: null, reason: null, ...over.quota },
});

const box = (s: CrmMailboxSync, over: Partial<CrmMailbox> = {}): CrmMailbox => ({
  id: "0190f3a0-0000-7000-8000-000000000e01",
  siteId: BV,
  siteKey: "BV",
  provider: "GMAIL",
  address: "sales@dream.test",
  owner: { id: ME, displayName: "Me", active: true },
  mine: true,
  status: "CONNECTED",
  lastSyncAt: AT,
  lastSuccessAt: AT,
  lastErrorCode: null,
  lastErrorAt: null,
  failures: 0,
  nextSyncAt: AT,
  messagesStored: 12,
  connectedAt: AT,
  disconnectedAt: null,
  canDisconnect: true,
  scope: "PERSONAL" as const,
  canChangeScope: false,
  version: 1,
  sendScope: true,
  readScope: false,
  server: null,
  sync: s,
  ...over,
});

const html = (node: ReactElement, locale: AdminLocale = "en") =>
  renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
const text = (out: string) => out.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("EMAIL-SETUP E3 mailbox synchronisation streams", () => {
  it("new mail and the history scan apart; without a known total: the count and the dates", () => {
    const out = text(html(<MailboxList mailboxes={[box(sync({}))]} />));
    expect(out).toContain("New mail is being synchronised");
    expect(out).toContain("Scanning history");
    expect(out).toContain("450 messages processed");
    expect(out).toContain("Period: 23 Nov 2026 – 30 Nov 2026");
    expect(out).toContain("Scanned up to: 27 Nov 2026");
    expect(out).toContain("Last successful sync of new mail: 30 Nov, 10:15");
    expect(out).toContain("Last successful history sync: 30 Nov, 10:15");
    expect(out).toContain("History period: 7 days");
    expect(out).not.toContain("%");
    expect(html(<MailboxList mailboxes={[box(sync({}))]} />)).not.toContain('role="progressbar"');
  });

  it("a percent and a progress bar only when the total is known (IMAP)", () => {
    const raw = html(
      <MailboxList
        mailboxes={[
          box(sync({ history: { total: 600, processed: 450, percent: 75 } }), { provider: "IMAP" }),
        ]}
      />,
    );
    expect(text(raw)).toContain("75% done (450 / 600 messages)");
    expect(raw).toContain('role="progressbar"');
    expect(raw).toContain('aria-valuenow="75"');
  });

  it("a quota wait is not an error: it says when it continues and that no approval is needed", () => {
    const out = text(
      html(
        <MailboxList
          mailboxes={[
            box(sync({ quota: { waiting: true, until: QUOTA, reason: "rateLimitExceeded" } }), {
              lastErrorCode: "rate_limited",
              lastErrorAt: AT,
            }),
          ]}
        />,
      ),
    );
    expect(out).toContain("Connected");
    expect(out).toContain("Waiting for the provider&#x27;s quota");
    expect(out).toContain("continues by itself after 30 Nov, 10:20. No re-authorisation needed.");
    // The generic error line is not repeated next to it.
    expect(out).not.toContain("Last error");
    expect(out).not.toContain("Approve again for reading");
  });

  it("before the first run, after the scan, and a period from the platform's setting", () => {
    const first = text(
      html(
        <MailboxList
          mailboxes={[
            box(
              sync({
                current: { started: false, lastSuccessAt: null },
                history: {
                  state: "none",
                  processed: 0,
                  from: null,
                  until: null,
                  reachedAt: null,
                  lastSuccessAt: null,
                },
              }),
            ),
          ]}
        />,
      ),
    );
    expect(first).toContain("Connected — waiting for the first synchronisation");
    expect(first).not.toContain("Scanning history");
    const done = text(
      html(
        <MailboxList
          mailboxes={[
            box(sync({ history: { state: "done", windowDays: 30, windowChosen: false } })),
          ]}
        />,
      ),
    );
    expect(done).toContain("History scan complete");
    expect(done).toContain("History period: 30 days (platform setting)");
    expect(done).not.toContain("Scanned up to");
  });

  it("Turkish", () => {
    const out = text(
      html(
        <MailboxList
          mailboxes={[
            box(
              sync({
                history: { total: 600, processed: 450, percent: 75 },
                quota: { waiting: true, until: QUOTA, reason: "rateLimitExceeded" },
              }),
              {
                provider: "IMAP",
              },
            ),
          ]}
        />,
        "tr",
      ),
    );
    expect(out).toContain("Güncel mesajlar senkronize ediliyor");
    expect(out).toContain("Geçmiş taranıyor");
    expect(out).toContain("%75 tamamlandı (450 / 600 mesaj)");
    expect(out).toContain("Kota nedeniyle bekleniyor");
    expect(out).toContain("Yeniden yetkilendirme gerekmez");
    expect(out).toContain("Son başarılı güncel senkronizasyon");
    expect(out).toContain("Son başarılı geçmiş senkronizasyon");
    expect(out).toContain("Geçmiş tarama aralığı: 7 gün");
  });
});

describe("EMAIL-SETUP E3 history period when connecting", () => {
  const overview: CrmEmailOverviewResponse = {
    transport: "live",
    providers: [
      { provider: "GMAIL", configured: true, missing: [], reason: null },
      { provider: "MICROSOFT", configured: true, missing: [], reason: null },
      { provider: "IMAP", configured: true, missing: [], reason: null },
    ],
    sites: [{ id: BV, key: "BV", canConnect: true, canManage: false }],
    mailboxes: [],
    setup: {
      ready: true,
      problems: [],
      redirectUri: null,
      canManageSetup: false,
      sendRestricted: false,
    },
  } as unknown as CrmEmailOverviewResponse;

  it("offers 7, 30 and 90 days, 7 chosen, with a hint", () => {
    const raw = html(<ConnectMailbox overview={overview} />);
    const select = /<select[^>]*>([\s\S]*?)<\/select>/.exec(raw)?.[0] ?? "";
    expect([...select.matchAll(/<option[^>]*value="(\d+)"/g)].map((m) => m[1])).toEqual([
      "7",
      "30",
      "90",
    ]);
    expect(select).toMatch(/<option[^>]*value="7"[^>]*selected/);
    const out = text(raw);
    expect(out).toContain("History period to scan");
    expect(out).toContain("Last 30 days");
    expect(out).toContain("New e-mail appears right after connecting");
    const tr = text(html(<ConnectMailbox overview={overview} />, "tr"));
    expect(tr).toContain("Geçmiş tarama aralığı");
    expect(tr).toContain("Son 90 gün");
  });
});
