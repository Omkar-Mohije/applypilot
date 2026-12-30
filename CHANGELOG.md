# Changelog

All notable changes to ApplyPilot are documented in this file.

## [2.0.0] - 2026-12-30

### Security
- **Gesture-only MV3 architecture:** Zero permanent `host_permissions` (no `<all_urls>`, `https://*/*`, or `localhost`/`127.0.0.1` permissions in `extension/manifest.json`); short-lived 128-bit `runToken` / frame registration guards all autofill and `SAVE_QA` calls.
- **Local bridge removed:** Deleted `bridge/`, `tests/test_bridge.py`, bridge popup UI/toggle, background handlers, localhost `host_permissions` and `optional_host_permissions`, and Python CI steps. Legacy `bridgeEnabled`, `bridgeUrl`, and `bridgeToken` storage keys are removed automatically on upgrade/startup. `IMPORT_PROFILE` now merges `custom_qa_cache` with existing newer entries instead of overwriting them or widening scopes.
- **Fail-safe ATS Q&A scoping:** Auto-fill is restricted to non-ATS hosts and ATS URL patterns positively confirmed to identify a single employer (including query/path patterns for Greenhouse `/embed?for=`, Ashby `/embed?organization=`, Lever `/embed?company=`, SuccessFactors `/career?company=`, Taleo Business Edition `tbe.taleo.net`/`<pod>.tbe.taleo.net` `?org=`, `myworkdaysite.com/recruiting/<company>`, `join.com/companies/<company>`, and `dayforcehcm.com/CandidatePortal/<culture>/<namespace>`). Shared/unknown ATS hosts (e.g., `paylocity.com`, `comeet.com`, `phenompeople.com`), shared product/portal/CDN subdomains (`portal.icims.com`, `connect.icims.com`, `cdn.recruitee.com`, etc.), embeds/TBE missing their identifier, `__legacy__` entries, cross-scope hits, textareas, rich-text editors, and answers over 120 chars are strictly suggest-only.
- **Popup-only message hardening:** `SET_ENABLED`, `OPEN_HUD`, `DETECT_TAB_ATS`, `IMPORT_PROFILE`, `CLEAR_ALL_DATA`, `GET_QA_CACHE`, `DELETE_QA_ENTRY`, and `DELETE_QA_SCOPE` reject web-page senders, missing `tab.url`, wrong `origin`, and non-popup extension pages. Turning the extension off revokes active run tokens and blocks `SAVE_QA`. `manifest.json` exposes no `web_accessible_resources`.
- **Sensitive/legal guards:** Contextual Indian postal `PIN Code` support while blocking auth/UPI/ATM PINs, CAPTCHA textareas, passwords, referee/emergency sections, and unmapped/ambiguous work-authorization questions. Expected salary is strictly suggestion-only.

### Added
- **Routine consent checkbox auto-tick (`#toggle-tick-consents`, on by default):** Only during user-triggered fills, ticks privacy/data-processing acknowledgements, terms acceptance, and *"information I provided is true/accurate"* boxes, and lists every ticked box in the HUD with click-to-focus review. Never ticks marketing/newsletter/talent-community opt-ins, background/credit/drug checks, arbitration/waivers/NDAs, factual declarations (criminal record, non-compete, relatives, prior employment, work authorization), demographics, unclassified checkboxes, or bundled allowed+blocked labels. Never unticks anything or re-ticks a box the user unticked.
- **Master pause toggle (`#toggle-enabled`):** Pauses/resumes ApplyPilot in the popup and background service worker.
- **Delete-only Learned answers viewer:** Grouped by scope (including `__legacy__`), showing question and truncated answer, with per-entry Delete, per-scope Delete, and separate Clear Local Data. Diagnostics remain redacted (counts only).
- **Schema versioning & validation:** `schema_version: 2` automatic migration, future-version preservation warning, and semantic warning when `personal.country` and `personal.country_code` disagree.
- **HUD clarity:** Separate Filled / Existing / Suggestions / Missing / Skipped / Failed counts, ticked-consent review list, `"Based on profile country: <ISO>"` label on unspecified-country work-auth suggestions, and explicit local `DataTransfer` PDF verification notice.
- **Tooling & CI:** ESLint (`eslint.config.mjs`) in `.github/workflows/ci.yml`, zero-dependency `scripts/package.mjs` release packager with forbidden-file checks, and 4 real Chromium MV3 E2E tests (using a temporary test copy of `extension/` with loopback permissions solely for fixture injection).
- **Documentation:** MIT `LICENSE`, `MANUAL_GUIDE.md` (including final manual checks), and `"Data at rest"` documentation in `README.md`.

### Changed
- Split `content.js` into modular scripts under `extension/lib/` (`profile.js`, `permissions.js`, `db.js`, `ats_adapters.js`, `matcher.js`, `dom_context.js`, `hud.js`).
- Non-destructive IndexedDB v3 PDF storage and legacy `IAF_Documents_DB`/`iaf` migration with conflict resolution (`Keep Current` / `Restore Legacy`).
