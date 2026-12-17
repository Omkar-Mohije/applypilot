# ApplyPilot

A gesture-only, local-first Chrome (Manifest V3) extension for filling job, internship, and fellowship application forms.

## Core Design & Safety Controls
- **No `<all_urls>` injection:** Runs only on the active tab when you click **Autofill Current Page**, **Open HUD**, or press `Alt+Shift+F`.
- **Short-lived gesture tokens:** Every fill run mints a 128-bit `runToken` in the background service worker (15-second fill window for `GET_RUN_PROFILE` / `FETCH_DOC` / `REGISTER_UNANSWERED`, 10-minute single-use window for `SAVE_QA` bound to the registered unanswered field IDs).
- **Least-privilege frame & host permissions:** Only the top frame's origin runs by default. Cross-origin ATS iframe permissions are requested **only for the ATS origin(s) detected on the current tab** (out of 27 supported ATS domains declared in `manifest.json`), and can be revoked anytime from the popup.
- **Trusted passive learning only:** `onUserChange` rejects synthetic events (`event.isTrusted !== true`), programmatic autofill updates, unregistered fields, and replayed writes.
- **Strict exclusions:** Never touches `password`, `search`, `one-time-code`, `cc-*`, billing tokens, credential/auth PINs (`UPI PIN`, `ATM PIN`, `One-time PIN`), checkboxes (consent or opt-in), 10th/12th school grades, or referee/recommender/emergency sections. Indian postal `PIN Code` / `Postal PIN` / `Pincode` fields map to `personal.postal_code`.
- **Jurisdiction-aware work authorization:** Work authorization and visa sponsorship are answered **only** from `work_authorization.by_country.<ISO>` when the target jurisdiction is unambiguously identified in the form; unscoped legacy booleans are preserved with a warning and are never auto-applied to international or unclear applications.
- **Protected Q&A cache:** Identity, sensitive, consent, legal declaration, work authorization, visa sponsorship, demographic, and referee questions are excluded from `custom_qa_cache` across content, background, normalizer, matcher, and local bridge layers. Cached `<textarea>` or long answers appear only as one-click HUD suggestions.
- **IndexedDB document storage & migration:** Uploaded PDFs are validated (`<= 8 MB` and `%PDF-` header) and stored in IndexedDB (`IAFDocumentsDB`), never in `chrome.storage.local`. Legacy records from `"iaf"` (`resume_alt` → `resume_secondary`) are migrated non-destructively and verified before legacy cleanup.
- **Manual Submit Policy:** Never clicks Submit, Send, or Confirm buttons. Always review all fields and upload previews before submitting.

## Local-Storage Security Model
- ApplyPilot is local-first and makes **no** remote network calls and uses **no** LLMs or cloud APIs.
- Profile JSON in `chrome.storage.local` and PDFs in IndexedDB are stored in your local Chrome browser profile **without encryption at rest**; OS user account and Chrome profile isolation protect them on disk.
- Do not store passwords, OTPs, banking credentials, or government ID numbers in your profile or Q&A cache.

## Installation
1. Clone this repository.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** → select the `extension/` folder.
3. Copy `extension/bundled/profile.example.json` to your own `profile.json`, configure `personal`, `education`, and `work_authorization.by_country`, and import it via **Load JSON** in the extension popup.
4. Upload your PDFs (up to 8 MB each, valid `%PDF-` files) under **Documents (Stored in IndexedDB)** in the popup.
5. Open an application form (`http://` or `https://`), click the extension icon (or `Alt+Shift+F`), and click **Autofill Current Page**.

## Profile Schema Highlights
- `personal`: `first_name`, `last_name`, `full_name`, `email`, `phone`, `date_of_birth`, `address_line1` (or legacy `address_line_1`), `address_line2` (or `address_line_2`), `city`, `state`, `postal_code`, `country`, `country_code`, `nationality`, `linkedin_url`, `github_url`, `portfolio_url`.
- `education`: array where `education[0]` is treated as most recent degree; supports `gpa` / `gpa_scale` as well as legacy `cgpa_or_score` and `percentage`.
- `skills`: flat string array or legacy categorized object (`{ languages: [...], frameworks: [...] }`).
- `work_authorization.by_country`: ISO-2 country map, e.g.:
  ```json
  "work_authorization": {
    "by_country": {
      "IN": { "authorized_to_work": true, "requires_sponsorship": false },
      "US": { "authorized_to_work": false, "requires_sponsorship": true }
    },
    "notice_period": "Immediate",
    "salary_expectation": ""
  }
  ```
- `demographics` (optional, opt-in only): `gender`, `ethnicity`, `veteran_status`, `disability_status`, etc. Empty fields are skipped.
- `document_labels` (optional): custom labels for `resume_primary`, `resume_secondary` (or legacy `resume_alt`), `cover_letter`, `transcript`.

## Optional Local Disk Bridge
```bash
python3 bridge/server.py
```
Or with custom paths and extension ID pinning:
```bash
python3 bridge/server.py --profile /path/to/profile.json --docs-dir /path/to/docs --extension-id <your_ext_id>
```
- Binds strictly to `127.0.0.1`, validates `Host` (`127.0.0.1`/`localhost`), rejects `OPTIONS` (`403`), requires `X-Bridge-Token` (or legacy `X-IAF-Token`) with constant-time comparison, persists tokens with `0600` permissions, enforces `<= 8 MB` and `%PDF-` headers on document reads, and writes `profile.json` atomically.
- The popup restricts bridge URLs to `http://127.0.0.1` or `http://localhost` (default port `8765`, or custom port via optional loopback host permission).

## Running Tests
Requires Node.js 20+ and Python 3.10+:

```bash
npm ci
npm test                              # Unit, IndexedDB migration, background auth, and JSDOM tests
python3 -m py_compile bridge/server.py
python3 tests/test_bridge.py          # Bridge security, validation, and concurrency HTTP tests
npx playwright install chromium
npm run test:e2e                      # Real Chromium MV3 extension E2E tests
```

## Supported vs. Tested Platforms & Known Limitations
- **ATS domains declared for opt-in iframe permissions (27 domains):** Greenhouse, Lever, Ashby, Workable, Workday (`myworkdayjobs.com`, `myworkdaysite.com`), SmartRecruiters, iCIMS, BambooHR, Jobvite, Taleo, SuccessFactors, Recruitee, Breezy, Teamtailor, ApplyToJob, Dayforce, UltiPro, Eightfold, Phenom People, Paylocity, Comeet, Personio, Join, Pinpoint.
- **Actually tested in this repository:** Local synthetic HTML forms, Shadow DOM controls, React-style controlled inputs, repeatable education cards, and file inputs via JSDOM (`tests/content.test.mjs`) and Playwright Chromium (`tests/e2e/extension.e2e.mjs`). Live production third-party ATS portals (Workday, Greenhouse, Lever, Ashby, etc.) have **not** been tested end-to-end in CI.
- **PDF upload limitation:** `DataTransfer` assignment attaches the PDF to the browser `<input type="file">` locally; it does not verify that a site's asynchronous upload handler succeeded on the remote server. Always confirm the site's upload preview before submitting.
- **License:** No `LICENSE` file is currently included in the repository.
