# Changelog

All notable changes to ApplyPilot are documented in this file.

## [2.0.0] - 2026-12-30

### Security
- **Gesture-only MV3 architecture:** No `<all_urls>` or `https://*/*` host permissions; short-lived 128-bit `runToken` / frame registration guards all autofill and `SAVE_QA` calls.
- **Fail-safe ATS Q&A scoping:** Auto-fill is restricted to non-ATS hosts and ATS URL patterns positively confirmed to identify a single employer (including query/path patterns for Greenhouse `/embed?for=`, Ashby `/embed?organization=`, Lever `/embed?company=`, SuccessFactors `/career?company=`, `myworkdaysite.com/recruiting/<company>`, `join.com/companies/<company>`, and `dayforcehcm.com/CandidatePortal/<culture>/<namespace>`). Shared/unknown ATS hosts (e.g., `paylocity.com`, `comeet.com`, `phenompeople.com`), embeds missing their identifier, `__legacy__` entries, cross-scope hits, textareas, rich-text editors, and answers over 120 chars are strictly suggest-only.
- **Popup-only message hardening:** `SET_ENABLED`, `SET_BRIDGE_ENABLED`, `OPEN_HUD`, `DETECT_TAB_ATS`, `BRIDGE_HEALTH`, `IMPORT_PROFILE`, `SYNC_BRIDGE_PROFILE`, `CLEAR_ALL_DATA`, `GET_QA_CACHE`, `DELETE_QA_ENTRY`, and `DELETE_QA_SCOPE` reject web-page senders, missing `tab.url`, wrong `origin`, and non-popup extension pages. Turning the extension off revokes active run tokens and blocks `SAVE_QA`. `manifest.json` exposes no `web_accessible_resources`.
- **Hardened local bridge (`bridge/server.py`):** Mandatory `--extension-id` pinning (`403` when unset), removed legacy `X-IAF-Token` header fallback (`401`), removed unscoped `POST /qa-cache` (`400`), `Host`/`Origin`/CSRF/`OPTIONS` checks, 8 MB + `%PDF-` + `%%EOF` PDF validation, atomic `fsync` + `os.replace` writes, POSIX `0600` token file mode, and Windows `icacls` current-user ACL restriction with explicit stderr warning fallback on failure.
- **Sensitive/legal guards:** Contextual Indian postal `PIN Code` support while blocking auth/UPI/ATM PINs, CAPTCHA textareas, passwords, checkboxes/consents, referee/emergency sections, and unmapped/ambiguous work-authorization questions. Expected salary is strictly suggestion-only.

### Added
- **On/Off toggles:** Master extension pause toggle (`#toggle-enabled`) and local bridge toggle (`#toggle-bridge-enabled`, preserves saved token) in popup and background service worker.
- **Delete-only Learned answers viewer:** Grouped by scope (including `__legacy__`), showing question and truncated answer, with per-entry Delete, per-scope Delete, and separate Clear Local Data. Diagnostics remain redacted (counts only).
- **Schema versioning & validation:** `schema_version: 2` automatic migration, future-version preservation warning, and semantic warning when `personal.country` and `personal.country_code` disagree.
- **HUD clarity:** Separate Filled / Existing / Suggestions / Missing / Skipped / Failed counts, `"Based on profile country: <ISO>"` label on unspecified-country work-auth suggestions, and explicit local `DataTransfer` PDF verification notice.
- **Tooling & CI:** ESLint (`eslint.config.mjs`) and Ruff checks in `.github/workflows/ci.yml`, zero-dependency `scripts/package.mjs` release packager with forbidden-file checks, and 4 real Chromium MV3 E2E tests.
- **Documentation:** MIT `LICENSE`, `MANUAL_GUIDE.md` (including final manual checks), and `"Data at rest"` documentation in `README.md`.

### Changed
- Split `content.js` into modular scripts under `extension/lib/` (`profile.js`, `permissions.js`, `db.js`, `ats_adapters.js`, `matcher.js`, `dom_context.js`, `hud.js`).
- Non-destructive IndexedDB v3 PDF storage and legacy `IAF_Documents_DB`/`iaf` migration with conflict resolution (`Keep Current` / `Restore Legacy`).
