// DP-381 (ADR-032 D22): an e-mail's identity is its content, proven. contentKeyOf normalises
// only what providers render differently without changing the meaning (white space, line
// breaks, CRLF, Unicode composition, recipient order, an HTML part's markup); a digit, a
// punctuation mark, the case, a link or an attachment gives another key. Messages with
// attachments or embedded content are never "shareable": their bytes are not compared, so
// equality cannot be proven. The database compares key, shareable and send time (migration 67).
import { describe, expect, it } from "vitest";
import { contentKeyOf, toStoreMessage } from "../../../src/crm/email/normalize.js";
import type { ProviderMessage } from "../../../src/crm/email/providers/types.js";

const base = {
  fromAddress: "partner@client.example",
  to: ["a@dream.test", "b@dream.test"],
  cc: ["c@dream.test"],
  subject: "Fiyat listesi",
  bodyText: "Fiyat listesi ektedir.\nSaygılarımızla,\nAyşe",
};
const key = (over: Partial<Parameters<typeof contentKeyOf>[0]> = {}) =>
  contentKeyOf({ ...base, ...over }).key;

const provider = (over: Partial<ProviderMessage>): ProviderMessage => ({
  providerMessageId: "p1",
  providerThreadId: null,
  internetMessageId: "<same@client.example>",
  subject: "Fiyat listesi",
  from: { address: "Partner@Client.example", name: "Ayşe" },
  to: ["a@dream.test", "b@dream.test"],
  cc: ["c@dream.test"],
  sentAt: new Date("2026-11-30T09:00:00Z"),
  sent: null,
  bodyText: null,
  bodyHtml: null,
  attachments: [],
  ...over,
});

describe("DP-381 contentKeyOf: what may differ", () => {
  it("is a SHA-256 hex digest, stable, and a plain-text e-mail is shareable", () => {
    const id = contentKeyOf(base);
    expect(id.key).toMatch(/^[0-9a-f]{64}$/);
    expect(id.shareable).toBe(true);
    expect(key()).toBe(id.key);
  });

  it("ignores white space, line breaks, CRLF, recipient order, address case and Unicode composition", () => {
    expect(
      key({
        fromAddress: " Partner@Client.Example ",
        to: ["B@dream.test", "a@dream.test"],
        subject: "  Fiyat   listesi ",
        bodyText: "Fiyat listesi  ektedir.\r\n\r\nSaygılarımızla, Ayşe\r\n",
      }),
    ).toBe(key());
    // "ş" composed (U+015F) or decomposed (s + U+0327): the same text.
    expect(key({ bodyText: base.bodyText.replace("ş", "ş") })).toBe(key());
  });
});

describe("DP-381 contentKeyOf: what makes another e-mail", () => {
  it("punctuation, digits and case change the key", () => {
    const k = (bodyText: string) => key({ bodyText });
    expect(k("Ödeme yapıldı.")).not.toBe(k("Ödeme yapıldı mı?"));
    expect(k("Teslimat 1.000 ton")).not.toBe(k("Teslimat 1000 ton"));
    expect(k("Fiyat 10,5 USD")).not.toBe(k("Fiyat 105 USD"));
    expect(k("Onaylandı")).not.toBe(k("onaylandı"));
    expect(k("Tutar: -500")).not.toBe(k("Tutar: 500"));
    expect(k("1 000")).not.toBe(k("1000"));
    // NFKC would make these equal: never applied.
    expect(k("Alan 50 m²")).not.toBe(k("Alan 50 m2"));
    expect(key({ subject: "Teklif?" })).not.toBe(key({ subject: "Teklif!" }));
  });

  it("the sender, a recipient (To vs. Cc too) or the subject change the key", () => {
    expect(key({ fromAddress: "other@client.example" })).not.toBe(key());
    expect(key({ cc: [] })).not.toBe(key());
    expect(key({ to: [...base.to, "d@dream.test"] })).not.toBe(key());
    expect(key({ to: ["a@dream.test"], cc: ["b@dream.test", "c@dream.test"] })).not.toBe(key());
    expect(key({ subject: "Fiyat listesi 2" })).not.toBe(key());
  });

  it("attachments: in the key, and never shareable — the same name is not the same file", () => {
    const pdf = { name: "teklif.pdf", contentType: "application/pdf", size: 1000 };
    const withPdf = contentKeyOf({ ...base, attachments: [pdf] });
    expect(withPdf.shareable).toBe(false);
    expect(withPdf.key).not.toBe(key());
    expect(contentKeyOf({ ...base, attachments: [{ ...pdf, size: 2000 }] }).key).not.toBe(
      withPdf.key,
    );
    expect(
      contentKeyOf({ ...base, attachments: [{ ...pdf, contentType: "application/zip" }] }).key,
    ).not.toBe(withPdf.key);
    // Even identical metadata does not make it shareable.
    expect(contentKeyOf({ ...base, attachments: [{ ...pdf }] }).shareable).toBe(false);
  });

  it("HTML: links and resources count; inline or embedded content is never shareable; a cut body neither", () => {
    const html = (h: string) =>
      contentKeyOf({ ...base, bodyText: "Teklif için tıklayın", bodyHtml: h });
    const a = html('<p>Teklif için <a href="https://dream.test/teklif/1">tıklayın</a></p>');
    const b = html('<p>Teklif için <a href="https://evil.example/teklif/1">tıklayın</a></p>');
    expect(a.shareable).toBe(true);
    expect(a.key).not.toBe(b.key);
    // The same text part with a different HTML part: another e-mail.
    expect(html("<p>Teklif için tıklayın</p>").key).not.toBe(
      html("<p>Teklif iptal edildi</p>").key,
    );
    expect(html('<p>Logo <img src="cid:logo@x"></p>').shareable).toBe(false);
    expect(html('<p><img src="data:image/png;base64,AAAA"></p>').shareable).toBe(false);
    expect(html("<object data='x'></object>").shareable).toBe(false);
    expect(contentKeyOf({ ...base, truncated: true }).shareable).toBe(false);
  });
});

describe("DP-381 toStoreMessage: provider renderings", () => {
  it("a text part (Gmail), HTML only (Graph) and flattened text (IMAP) of the same e-mail share one key", () => {
    const text = toStoreMessage(
      provider({ bodyText: "Fiyat listesi ektedir.\r\nSaygılarımızla,\r\nAyşe" }),
      "a@dream.test",
    );
    const html = toStoreMessage(
      provider({
        providerMessageId: "p2",
        to: ["b@dream.test", "a@dream.test"],
        bodyHtml: "<p>Fiyat listesi ektedir.</p><p>Saygılarımızla,<br>Ayşe</p>",
      }),
      "b@dream.test",
    );
    const flat = toStoreMessage(
      provider({
        providerMessageId: "p3",
        subject: " Fiyat  listesi",
        bodyText: "Fiyat listesi ektedir. Saygılarımızla, Ayşe",
      }),
      "c@dream.test",
    );
    expect(text?.contentShareable).toBe(true);
    expect(html?.contentKey).toBe(text?.contentKey);
    expect(flat?.contentKey).toBe(text?.contentKey);
    expect(
      toStoreMessage(
        provider({ providerMessageId: "p4", bodyText: "Başka bir e-posta." }),
        "a@dream.test",
      )?.contentKey,
    ).not.toBe(text?.contentKey);
  });

  it("an attachment, an IMAP message read only in part, or more attachments than stored: not shareable", () => {
    const pdf = { name: "teklif.pdf", contentType: "application/pdf", size: 10 };
    expect(
      toStoreMessage(provider({ bodyText: "x", attachments: [pdf] }), "a@dream.test")
        ?.contentShareable,
    ).toBe(false);
    expect(
      toStoreMessage(provider({ bodyText: "x", truncated: true }), "a@dream.test")
        ?.contentShareable,
    ).toBe(false);
    expect(
      toStoreMessage(
        provider({ bodyText: "x", attachments: Array.from({ length: 101 }, () => pdf) }),
        "a@dream.test",
      )?.contentShareable,
    ).toBe(false);
    expect(
      toStoreMessage(provider({ bodyText: "x".repeat(200_001) }), "a@dream.test")?.contentShareable,
    ).toBe(false);
  });
});
