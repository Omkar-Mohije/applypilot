# ApplyPilot

**A gesture-only, local-first Chrome (Manifest V3) extension for assisting with job, internship, and fellowship application forms.**

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-2563eb)
![License: MIT](https://img.shields.io/badge/License-MIT-16a34a)
![Local-First](https://img.shields.io/badge/Privacy-Local--First%20(No%20Cloud)-0f766e)

[Manual Setup & Verification Guide](MANUAL_GUIDE.md) · [MIT License](LICENSE) · [Starter Profile Template](extension/bundled/profile.example.json)

---

## Core Design & Safety Controls

- **Gesture-only injection (No `<all_urls>`):** Content scripts run only in the active tab when you click **Autofill Current Page**, **Open HUD**, or press `Alt+Shift+F`.
- **Short-lived run & frame tokens:** Every autofill run mints a 128-bit cryptographic `runToken` in the background service worker (15-second fill window for `GET_RUN_PROFILE` / `FETCH_DOC` / `REGISTER_UNANSWERED`, 10-minute single-use `SAVE_QA` window bound to registered unanswered fields and authorized frame tokens).
- **Least-privilege host & iframe permissions:** Top frames use `activeTab`. Cross-origin ATS iframe permissions are requested **only for the specific ATS origin(s) detected on the current tab** (from the declared list in `manifest.json`), can be denied individually, and can be revoked anytime from the popup.
- **Trusted passive learning only:** `onUserChange` rejects synthetic events (`event.isTrusted !== true`), programmatic autofill writes, unregistered fields, unauthorized frames, and replayed `SAVE_QA` writes.
- **Contextual sensitive-field exclusions:** Never touches `password`, `search`, `one-time-code`, CAPTCHA textareas (`g-recaptcha-response`, `h-captcha-response`, `cf-turnstile-response`), `cc-*`/billing tokens, credential/auth PINs (`UPI PIN`, `ATM PIN`, `One-time PIN`), checkboxes (consent or opt-in), 10th/12th school grades, or referee/recommender/emergency sections. Indian postal `PIN Code` / `Postal PIN` / `Pincode` fields map to `personal.postal_code`.
- **Jurisdiction-aware work authorization:** Work authorization and visa sponsorship are answered **only** from `work_authorization.by_country.<ISO>` when the form unambiguously establishes the target jurisdiction. Ambiguous multi-country phrasing stays manual. When no country is named, ApplyPilot suggests (never auto-fills) using the profile's home country or legacy default and labels the HUD suggestion with `"Based on profile country: <ISO>"`.
- **Fail-safe scoped Q&A cache:** Identity, sensitive, consent, legal declaration, work authorization, visa sponsorship, demographic, and referee questions are excluded from `custom_qa_cache` across content script, background service worker, profile normalizer, matcher, and local bridge layers. Same-scope auto-fill (`<= 120` chars, single-line inputs only) is enabled **only** for non-ATS sites and ATS hosts/patterns confirmed to identify a single employer (including tenant query/path patterns such as Greenhouse `/embed/job_app?for=<company>`, Ashby `/embed?organization=<company>`, Lever `/embed?company=<company>`, SuccessFactors `/career?company=<id>`, `myworkdaysite.com/recruiting/<company>`, `join.com/companies/<company>`, and `dayforcehcm.com/CandidatePortal/<culture>/<namespace>`). Shared/unknown ATS paths (e.g., `paylocity.com`, `comeet.com`, `phenompeople.com`), embeds missing their identifier, `__legacy__` entries, cross-scope hits, `<textarea>`, and rich-text editors are strictly **suggest-only**.
- **Master & bridge On/Off toggles:** Popup toggles pause/resume ApplyPilot (`#toggle-enabled`, revoking active run tokens and blocking `SAVE_QA` while off) and toggle optional local bridge sync (`#toggle-bridge-enabled`, preserving the saved bearer token while off). Privileged state/cache handlers validate that the caller is the extension's own `popup.html` (never a web page content script).
- **Delete-only Learned answers viewer:** Expand **Learned answers** in the popup to inspect cached answers grouped by scope (including `__legacy__`) with truncated previews, per-entry Delete, and per-scope Delete (no editing/adding; **Clear Local Data** remains separate). Diagnostics remain redacted (counts only).
- **Non-destructive IndexedDB document storage & migration (v3):** Uploaded PDFs are validated (`<= 8 MB`, `%PDF-` signature, and `%%EOF` trailer check when object/xref tables exist) and verified with SHA-256 hashes in `IAFDocumentsDB`. Migration from legacy `IAF_Documents_DB` (`resume_alt` -> `resume_secondary`) validates existing destination bytes first, recovers corrupted/truncated destinations from valid legacy backups, preserves conflicting valid PDFs side-by-side via explicit conflict resolution (**Keep Current** / **Restore Legacy**), and pauses cleanup (`cleanup_pending`) if another tab holds a lock on the legacy database.
- **Manual Submit Policy:** ApplyPilot never clicks Submit, Apply, Send, Next-and-Submit, or Confirm buttons, and never ticks consent/declaration checkboxes. Always review every field, suggestion, and uploaded file preview before submitting.

---

## Architecture Overview

| Component | Responsibility |
|---|---|
| [extension/lib/profile.js](extension/lib/profile.js) | Profile validation, legacy schema migration warnings, PDF signature checks, contextual PIN / sensitive-field / Q&A exclusion rules |
| [extension/lib/db.js](extension/lib/db.js) | IndexedDB v3 PDF storage, SHA-256 integrity checks, non-destructive legacy migration & conflict resolution UI backend |
| [extension/lib/permissions.js](extension/lib/permissions.js) | ATS origin matching, cross-origin frame origin detection, strict loopback (`127.0.0.1` / `localhost`) bridge URL validation |
| [extension/lib/ats_adapters.js](extension/lib/ats_adapters.js) | Framework & ATS-specific helpers (CAPTCHA filtering, Ashby parser dropzone skip, React-Select dummy input ignore, Workday/Lever/Greenhouse wrappers, dial-code sibling checks) |
| [extension/lib/matcher.js](extension/lib/matcher.js) | Deterministic rule-based matcher, boolean-prompt guard, split date parts, dial-code split, jurisdiction-aware work auth, education/degree disambiguation |
| [extension/lib/dom_context.js](extension/lib/dom_context.js) | Open & Shadow DOM scanner, form-label resolution, section/outline context, repeatable card indexing |
| [extension/lib/hud.js](extension/lib/hud.js) | Closed Shadow DOM floating HUD with honest stats (filled vs already populated vs manual vs skipped vs failed), suggestions, and click-to-focus field details |
| [extension/content.js](extension/content.js) | Active-frame orchestrator, non-blurring combobox setter (React-Select/Workday), verified PDF `DataTransfer` attachment, trusted passive learning |
| [extension/background.js](extension/background.js) | MV3 service worker, gesture token minting, top-frame `DETECT_TAB_ATS`, bounded PDF fetch, profile locking, `CLEAR_ALL_DATA` |
| [extension/popup.js](extension/popup.js) & [extension/popup.html](extension/popup.html) | Onboarding template download, profile import/export, IndexedDB PDF manager, conflict resolver, ATS iframe toggle/revoke, redacted diagnostics, 2-step erase |
| [bridge/server.py](bridge/server.py) | Optional loopback HTTP companion server for syncing disk `profile.json` and PDFs |

---

## Local-Storage Security Model

- ApplyPilot is strictly local-first: it makes **no remote API calls**, uses **no LLMs or telemetry**, and never sends personal data off your device.
- Do **not** store banking credentials, passwords, OTPs, tax IDs, or passport/government ID numbers in `profile.json` or Q&A entries.
- When enabled, the optional disk bridge listens exclusively on `127.0.0.1`, validates `Host` (`127.0.0.1` / `localhost`), refuses authenticated requests until `--extension-id <id>` (or `ALLOWED_EXTENSION_ID`) is configured, matches `Origin` strictly to `chrome-extension://<pinned_id>`, requires `X-Bridge-Token` (legacy `X-IAF-Token` removed), rejects unscoped `POST /qa-cache` writes (`400`), persists bearer tokens with `0600` permissions on POSIX (or attempts `icacls` current-user restriction on Windows with an explicit stderr warning if it fails), and writes `profile.json` atomically (`fsync` + `os.replace`).

### Data at rest

All data persisted by ApplyPilot in **`chrome.storage.local` and IndexedDB is stored unencrypted on disk** inside your Chrome user profile directory; protection relies on your OS user account and Chrome profile isolation rather than application-layer encryption.

Exact data stored in each location:
- **`chrome.storage.local`:**
  - `profile`: normalized profile JSON (`schema_version`, `personal`, `education`, `experience`, `test_scores`, `skills`, `work_authorization`, `preferences`, `demographics`, `document_labels`, and `custom_qa_cache` scoped by host + employer identifier plus `__legacy__` entries).
  - `enabled`: extension On/Off toggle boolean (defaults to `true`).
  - `resumeChoice`: selected default resume slot (`"primary"` or `"secondary"`).
  - `skipFilled`: boolean controlling whether already-populated fields are skipped.
  - `bridgeEnabled`, `bridgeUrl`, `bridgeToken`: optional local bridge toggle, loopback URL, and bearer token.
- **IndexedDB (`IAFDocumentsDB`, version `3`):**
  - `docs_blob`: raw uploaded PDF file bytes (`<= 8 MB` each, keys limited to `resume_primary`, `resume_secondary`, `cover_letter`, `transcript`).
  - `docs_meta`: filename, MIME type, byte size, SHA-256 hex hash, and timestamps per document slot.
  - `docs_conflicts`: competing legacy PDF bytes and metadata retained until you resolve a migration conflict.
  - `migration_state`: legacy `iaf` migration version, status, and diagnostic key lists.
- **Optional disk bridge (`bridge/data/`, only if you run `bridge/server.py`):**
  - `profile.json`, `.bridge_token` (POSIX mode `0600`; on Windows, `os.open(..., 0o600)` does not restrict ACLs, so `bridge/server.py` attempts `icacls` to remove inherited ACLs and grant full control only to the current user — if `icacls` fails, it prints a warning to stderr and the file is **not** claimed to be ACL-protected), and any PDFs placed in `--docs-dir`.

---

## Installation, Upgrade & Data Removal

### Fresh Installation
1. Clone or unpack this repository (`git clone https://github.com/Omkar-Mohije/applypilot.git`).
2. Open Chrome -> `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** -> select the [extension/](extension/) folder.
3. Click the ApplyPilot icon -> click **Template** to download `profile.example.json` (or copy [extension/bundled/profile.example.json](extension/bundled/profile.example.json) on disk).
4. Edit your copy with your own details (`personal`, `education`, `work_authorization.by_country`, etc.) and import it with **Load JSON**.
5. Expand **Documents (Stored in IndexedDB)** and upload your PDF resumes / cover letter / transcript (each up to 8 MB).
6. Navigate to an application form (`http://` or `https://`), click **Autofill Current Page** (or **Open HUD** / `Alt+Shift+F`).

### Upgrading From Older Versions / Legacy Databases
1. Replace the extension files (or pull latest `main`) and click the **Reload** icon on `chrome://extensions`.
2. On startup or popup open, `IAFDb` checks for the legacy `IAF_Documents_DB` store and migrates PDFs (including `resume_alt` -> `resume_secondary`) non-destructively.
3. If both a destination PDF and a different valid legacy PDF exist for the same slot, **no file is overwritten or deleted**. Open the popup to see the yellow **Document Migration Conflicts** banner and choose **Keep Current** or **Restore Legacy**.

### Uninstalling & Complete Data Removal
- **Keep extension installed, wipe stored personal data:** Open the popup -> expand **Troubleshooting & Data** -> click **Clear Local Data**, then click **Click Again to Erase** within 5 seconds. This clears `chrome.storage.local` and all IndexedDB document/conflict stores.
- **Full uninstall:** Clear data as above, then click **Remove** on `chrome://extensions`. If you used the optional local disk bridge, delete your local `bridge/data/` files (`profile.json`, `.bridge_token`, and PDFs) manually.

---

## Profile Schema & Example

See the complete starter template at [extension/bundled/profile.example.json](extension/bundled/profile.example.json). Key sections:

```json
{
  "schema_version": 2,
  "personal": {
    "first_name": "Jane",
    "last_name": "Doe",
    "email": "jane.doe@example.edu",
    "phone": "+1 555-010-2030",
    "postal_code": "02115",
    "country": "United States",
    "country_code": "US"
  },
  "work_authorization": {
    "by_country": {
      "IN": { "authorized_to_work": true, "requires_sponsorship": false },
      "US": { "authorized_to_work": false, "requires_sponsorship": true }
    },
    "notice_period": "Immediate"
  }
}
```

- **Schema versioning & migration (`schema_version: 2`):** Profiles without `schema_version` or with `schema_version < 2` automatically migrate legacy fields (`address_line_1` / `address_line_2`, `cgpa_or_score`, categorized `skills`, `standard_answers`, flat `custom_qa_cache` -> `__legacy__`, and `document_labels.resume_alt`) and stamp `"schema_version": 2` on save/export. Profiles with `schema_version > 2` emit a validation warning and preserve their version without silently downgrading.

---

## Optional Local Disk Bridge

Copy ApplyPilot's extension ID from `chrome://extensions` and start the bridge pinned to that exact ID (authenticated endpoints return HTTP `403` until `--extension-id` or `ALLOWED_EXTENSION_ID` is set):

```bash
python3 bridge/server.py --extension-id <your_extension_id>
```

Custom data directory and port:

```bash
python3 bridge/server.py \
  --profile /path/to/profile.json \
  --docs-dir /path/to/docs \
  --port 8765 \
  --extension-id <your_extension_id>
```

- On startup, the bridge prints the listening URL and bearer token. In the popup, open **Optional Local Bridge Settings**, toggle **Enable Local Bridge** on, paste the token, and click **Save Bridge Settings**.
- Legacy `X-IAF-Token` headers return HTTP `401` and unscoped `POST /qa-cache` payloads without `scopeKey` return HTTP `400`.
- Non-default loopback ports (`http://127.0.0.1:<port>` / `http://localhost:<port>`) trigger an explicit Chrome optional host permission prompt (`http://127.0.0.1/*` or `http://localhost/*`) rather than requesting wildcard port permissions upfront. Remote/non-loopback URLs are rejected.

---

## ATS Compatibility Matrix

| Platform / Control Area | Status Level | Controls & Behavior Covered | Known Limitations |
|---|---|---|---|
| **Greenhouse** (`greenhouse.io`) | Real DOM inspected (read-only) + Synthetic Chromium E2E fixture tested | `g-recaptcha-response` exclusion, `.field-wrapper` label resolution (`"Attach"` fallback on file upload), `.select-shell` React-Select non-blurring combobox + dummy `<input>` skip, `.phone-input` dial-code stripping (`tel-national`) | Live authenticated submission workflow and custom recruiter-specific multi-page branching not run against production |
| **Ashby** (`ashbyhq.com`) | Real DOM inspected (read-only) + Synthetic Chromium E2E fixture tested | Skips `.ashby-application-form-autofill-input-root` parser dropzone, extracts `.ashby-application-form-field-entry` labels, flags `[contenteditable="true"]` rich-text as HUD suggestion only | Live Ashby client-side state restoration after CAPTCHA/challenge not run in production |
| **Workday** (`myworkdayjobs.com`, `myworkdaysite.com`) | Synthetic Chromium E2E fixture + JSDOM tested | `[data-automation-id^="formField-"]` label & hint extraction, `<button aria-haspopup="listbox">` / `[data-automation-id="promptOption"]` selection, split Month/Year graduation inputs | Live multi-page Workday account sign-in/tenant flows require manual step navigation; custom date widgets vary by tenant |
| **Lever / SmartRecruiters / iCIMS / SuccessFactors / 21 others** | Domain recognized in `manifest.json` (`optional_host_permissions`); Lever DOM wrapper helper implemented | Opt-in iframe origin detection (`*.lever.co`, `*.smartrecruiters.com`, `*.icims.com`, `*.successfactors.com`, etc.) + generic ARIA/HTML/Shadow DOM matching | Tenant-specific custom widgets outside tested patterns may need manual completion via HUD details |
| **Cross-Origin Embedded Iframes** | Real Chromium E2E verified (`DETECT_TAB_ATS` frame-0 scan, same-origin iframe fill vs non-ATS cross-origin & unpermitted frame isolation + native prompt trigger) | Top-frame `DETECT_TAB_ATS` detects embedded ATS origins without pre-injecting `content.js`; non-ATS cross-origin (`localhost`) and unpermitted frames remain isolated | Clicking "Allow" on Chrome's native `chrome.permissions.request` browser dialog cannot be automated via web-DOM Playwright APIs (see manual steps below) |

### Manual Cross-Origin Iframe Permission Test Procedure
Because Chrome renders optional-permission grants in a trusted native browser dialog that web automation cannot click:
1. Serve or open a parent page embedding a cross-origin ATS iframe (for example `https://boards.greenhouse.io/...`).
2. Click the ApplyPilot icon -> verify the popup reads `Allow embedded ATS iframe (boards.greenhouse.io)` (unchecked by default).
3. Tick the checkbox -> verify Chrome's native permission dialog asks **only** for `boards.greenhouse.io` (not `<all_urls>` or other ATS domains).
4. Test **Cancel/Deny** -> verify the checkbox unchecks and **Autofill** does not fill inside that iframe.
5. Re-tick and click **Allow** -> verify **Autofill** injects and fills inside the iframe, and clicking **Revoke granted optional host permissions** removes it.

---

## Troubleshooting & Known Limitations

- **Field stayed blank? Check HUD `Field details`:** Open the HUD and expand **Field details** to see the exact per-field reason (`skipped` for sensitive/checkbox/CAPTCHA, `manual` for missing profile info or ambiguous work authorization, `already populated` if skipped intentionally). Click any field label to scroll and focus it on long forms.
- **PDF shows attached (`1 file`) but site asks to upload again:** `DataTransfer` assigns the PDF to `<input type="file">` locally inside the browser; custom JS uploaders sometimes require a manual click or drag-and-drop event. Always verify the target website shows your uploaded filename/preview before submitting.
- **Multi-step forms:** Each new step or dynamically mounted section requires an explicit click on **Fill Step** in the HUD; ApplyPilot never runs background mutation autofill without a user gesture.
- **Diagnostics:** Use **Troubleshooting & Data -> Copy Diagnostics** to copy/view a redacted status JSON (extension version, section counts, document SHA-256 prefixes, migration state, no PII values).

---

## Release Packaging (Sharing With Others)

Keep `node_modules/`, `tests/`, `bridge/data/`, `REVIEW_PACKET.md`, and personal `profile.json` out of browser extension packages:
1. Bump `"version"` in both [extension/manifest.json](extension/manifest.json) and [package.json](package.json).
2. Ensure no personal `bundled/*.pdf` or `bundled/profile.json` exists inside [extension/bundled/](extension/bundled/) (only `profile.example.json` belongs there).
3. Run the full verification suite cleanly (`npm ci`, `npm run lint`, `npm test`, `python3 -m ruff check bridge/ tests/test_bridge.py`, `python3 tests/test_bridge.py`, `npm run test:e2e`).
4. Run `npm run package` ([scripts/package.mjs](scripts/package.mjs)), which builds `dist/applypilot-v<version>.zip` (`manifest.json` at zip root), fails if any forbidden file or extra `profile*.json` is present, and prints the packaged file list.

---

## Testing & Verification

Requires Node.js 20+ and Python 3.10+:

```bash
npm ci
npm run lint                          # ESLint checks across extension/, tests/, and scripts/
npm test                              # Unit, IndexedDB v3 migration/recovery, background, fail-safe scoping, and JSDOM tests
python3 -m ruff check bridge/ tests/test_bridge.py
python3 -m py_compile bridge/server.py
python3 tests/test_bridge.py          # Bridge auth, pinning, scoped Q&A, PDF validation, Windows ACL, and concurrency tests
npm run package                       # Reproducible extension-only ZIP release + forbidden-file safety check
npx playwright install chromium
npm run test:e2e                      # Real Chromium MV3 E2E (forms, ATS fixtures, iframe isolation, viewer, toggles)
```

---

## License & Third-Party Dependencies

- **Repository License:** Licensed under the [MIT License](LICENSE).
- **Runtime extension & bridge dependencies:** Zero third-party runtime packages are bundled in [extension/](extension/) or [bridge/](bridge/).
- **Development/test dependencies (devDependencies only):** `jsdom` (MIT) and `playwright` / `playwright-core` (Apache-2.0).
