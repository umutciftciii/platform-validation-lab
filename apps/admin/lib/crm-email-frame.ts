/**
 * CRM-6 (ADR-032 D15): the document of the sandboxed frame a synchronised e-mail's HTML is shown
 * in. Its Content-Security-Policy forbids every load except inline images and styles, and no
 * script runs (the frame has no `allow-scripts`); no referrer leaves it. Markup only, no UI text.
 */
/** The CSP and frame of the message body: nothing runs, nothing loads (see the file comment). */
const FRAME_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

export function frameDocument(html: string): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">` +
    `<meta name="referrer" content="no-referrer">` +
    `<style>body{margin:12px;font:14px/1.55 system-ui,sans-serif;color:#1d2a33;background:#fff;` +
    `overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style>` +
    `</head><body>${html}</body></html>`
  );
}
