# tools/staging (STG-1, DP-417)

| File                             | What it does                                                                                                                                                                                                                                                        | Where it runs                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `provision.sh` / `provision.mjs` | synthetic staging data through the real API (users, BV CMS, Corporate drafts, `[TEST]` products, leads, CRM)                                                                                                                                                        | staging host, inside the deployed image                                                       |
| `content.sh` / `content.mjs`     | real content (CON-1 + DATA-1): Corporate pages/articles/menus published, 163 redirects, the 72-product BV catalogue with texts, images and PDFs published; `[TEST]` products archived. Dry run unless `--apply`                                                     | staging host, inside the deployed image (media bundles in `~/dream-petroleum-staging/import`) |
| `nl.sh` / `nl.mjs`               | NL-1 (DP-431): Dutch BV AI drafts — export the English source package, dry-run/import `docs/i18n/nl-drafts/bv-nl.json` as `ai_draft` (review marks), publish the Dutch pages and republish live products, make BV `nl` public (step-up). Read-only unless `--apply` | staging host, inside the deployed image                                                       |
| `e2e.mjs`                        | browser acceptance of the 10 critical flows (390/606/1440 px, admin TR/EN) over the DevTools protocol                                                                                                                                                               | any machine with Chrome, through an SSH tunnel to the edge's loopback ports                   |

See [docs/ops/staging-runbook.md](../../docs/ops/staging-runbook.md) and
[docs/ops/staging-data.md](../../docs/ops/staging-data.md).

```bash
ssh -f -N -L 127.0.0.1:18443:127.0.0.1:18443 -L 127.0.0.1:18444:127.0.0.1:18444 -L 127.0.0.1:18445:127.0.0.1:18445 <user>@<staging host>
node --experimental-websocket tools/staging/e2e.mjs --cdp <port> --out <dir> --creds <credentials.json copy, mode 600>
```
