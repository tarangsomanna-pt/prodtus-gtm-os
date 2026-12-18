# Licence review

Checked 2026-12-18 against each project's LICENSE file at the commits in
[repository-audit.md](../architecture/repository-audit.md). Not legal advice; re-check before any
client-facing or managed offering.

| Component | Licence | Use in this POC | Obligations / limits |
|---|---|---|---|
| Twenty v2.9.0 | AGPLv3 + "Twenty Application Exception" (s.7); `@license Enterprise` files under a commercial licence; some MIT packages | Unmodified Docker image; accessed only via REST API | Prodtus code that talks to Twenty only through its published APIs is not AGPL-covered. Do not use Enterprise-marked features without a licence. Keep notices. |
| n8n 2.50.16 | Sustainable Use License; `.ee.` files under n8n Enterprise License | Official image plus an added library file; internal use | Internal business use only. Do not offer n8n (or its editor) to clients as a hosted product. Do not use enterprise-only features without a licence. |
| Appsmith CE v2.8.3 | Apache-2.0 | Phase 4 | Keep notices. Business-only features (SSO via SAML/OIDC, granular access control, audit logs, Workflows) are not used. |
| OpenGTM v4.1.0 | AGPL-3.0 (n8n node MIT) | Unmodified, Phase 3 | If modified and offered over a network, the modified source must be offered to those users. Plan: no modifications. |
| Google Apps Script / Sheets API | Google terms, API Services User Data Policy | Relay + State sheet | Least-privilege scopes (`spreadsheets.currentonly` in the relay); service account sees only shared files. |
| Prodtus code in this repo | Proprietary (UNLICENSED) | — | Bundles `zod` (MIT) into `packages/core/dist`. |

No licence blocks the internal POC.
