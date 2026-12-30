# ApplyPilot — Manual Setup, Usage & Verification Guide

This guide walks through installing ApplyPilot, setting up your profile and PDFs, handling multi-step and embedded ATS forms, and manually verifying Chrome permissions and live ATS compatibility.

---

## 1. First-Time Setup (5 Minutes)

1. **Install the extension in Chrome:**
   - Clone or download this repository.
   - Open `chrome://extensions` in Chrome.
   - Enable **Developer mode** (top-right toggle).
   - Click **Load unpacked** and select the `extension/` folder inside this repository.
   - Pin **ApplyPilot** to your Chrome toolbar for quick access (or use `Alt+Shift+F`).

2. **Create your local `profile.json`:**
   - Click the ApplyPilot toolbar icon.
   - Click **Template** to download `profile.example.json` (or copy `extension/bundled/profile.example.json`).
   - Edit your copy locally in any text editor (keep `"schema_version": 2` intact):
     - Older profiles without `schema_version` (or `schema_version: 1`) migrate automatically and are stamped `"schema_version": 2` on import/export; profiles with a newer `schema_version > 2` trigger a warning and are preserved without downgrade.
     - Fill `personal` (`first_name`, `last_name`, `email`, `phone`, `postal_code`, `country`, `country_code`, links).
     - Fill `education` (list your most recent/current degree first as `education[0]`, and older degrees after it).
     - Configure `work_authorization.by_country` using ISO-2 country codes (`"IN"`, `"US"`, `"GB"`, `"DE"`, etc.):
       ```json
       "work_authorization": {
         "by_country": {
           "IN": { "authorized_to_work": true, "requires_sponsorship": false },
           "US": { "authorized_to_work": false, "requires_sponsorship": true }
         }
       }
       ```
     - Leave `demographics` blank (`""`) unless you explicitly want those fields filled.
   - Click **Load JSON** in the popup and select your edited `profile.json`.

3. **Upload your PDFs (stored locally in IndexedDB):**
   - Expand **Documents (Stored in IndexedDB)** in the popup.
   - Upload your Primary Resume (`resume_primary`), Secondary Resume (`resume_secondary`), Cover Letter (`cover_letter`), or Transcript (`transcript`).
   - Each file must be a valid PDF (`%PDF-` header) and **8 MB or smaller**.

---

## 2. Everyday Usage on Application Forms

1. Open any job, internship, or fellowship application page (`http://` or `https://`).
2. Click the ApplyPilot icon -> choose **Autofill Current Page** (or **Open HUD** if you want the floating panel first).
3. Review what ApplyPilot did in the floating HUD:
   - **Filled:** New fields populated by ApplyPilot.
   - **Already Populated:** Fields you had already filled (never overwritten when skip-populated is checked).
   - **Manual / Skipped:** Sensitive fields (passwords, OTPs, CAPTCHA, `UPI PIN` / `ATM PIN`), checkboxes/legal declarations, ambiguous work-authorization questions, or fields missing from your profile.
   - Expand **Field details** in the HUD to see the exact reason a field was skipped or left manual, and click any label to scroll straight to that input on long forms.
4. **Suggestions & work-authorization labels:** Cached long/essay answers, rich-text editors, cross-scope/ambiguous-scope Q&A hits, expected salary, and unspecified-country work-authorization prompts appear as one-click **Suggestions** in the HUD so you can review before inserting. Generic work-authorization suggestions explicitly label the country they draw from (e.g., `Based on profile country: IN`).
5. **Multi-step forms:** After clicking Next to reveal a new step or dynamic section, click **Fill Step** in the HUD to fill the newly visible fields.
6. **Teaching & managing learned answers:** When you manually type into an unanswered non-sensitive field (like *"How did you hear about us?"*) and tab/blur out, ApplyPilot caches that answer locally under a fail-safe scope (auto-fill only on confirmed single-employer ATS patterns or non-ATS hosts; unknown/shared ATS paths, embeds missing their identifier, and `__legacy__` entries remain suggest-only). To inspect or remove saved answers, expand **Learned answers** in the popup (delete-only: per-entry **Delete** and per-scope **Delete**).
7. **On/Off pause & bridge toggles:** Use the top-right switch to pause ApplyPilot (clears active run tokens and blocks `SAVE_QA` and triggers). Use **Enable Local Bridge** under **Optional Local Bridge Settings** to disable bridge HTTP calls while keeping your saved token.
8. **Always verify before submitting:** Confirm all field values, radio/dropdown selections, and verify that the site actually shows any attached PDF (local `DataTransfer` assignment does not prove upload), tick required consent checkboxes manually, and click Submit yourself.

---

## 3. Manual Test: Cross-Origin ATS Iframe Permissions

Chrome renders optional host-permission prompts (`chrome.permissions.request`) in a trusted browser dialog that automated web tests cannot click. Follow these steps to verify the full Allow / Deny / Revoke flow manually:

1. Open a company careers page that embeds an ATS form in a cross-origin `<iframe>` (for example, a company careers URL embedding `boards.greenhouse.io` or `jobs.lever.co`).
2. Click the ApplyPilot extension icon.
3. Verify the checkbox reads:
   `Allow embedded ATS iframe (<detected-ats-host>)`
   and is **unchecked** by default.
4. **Test Denial:**
   - Tick the checkbox -> verify Chrome's native permission dialog asks **only** for that specific ATS origin (never `<all_urls>` or other ATS domains).
   - Click **Don't allow** / **Cancel**.
   - Verify the checkbox returns to unchecked, status says `ATS iframe permission declined`, and clicking **Autofill Current Page** does not fill inside the embedded iframe.
5. **Test Grant:**
   - Tick the checkbox again and click **Allow**.
   - Click **Autofill Current Page** -> verify ApplyPilot now injects and fills fields inside the embedded ATS iframe.
6. **Test Revocation:**
   - Re-open the popup and click **Revoke granted optional host permissions** (or uncheck the toggle).
   - Verify the embedded iframe can no longer be injected without re-granting permission.

---

## 4. Manual Test: Live ATS Smoke Checklist (Non-Submitting)

When testing on real ATS portals (Greenhouse, Ashby, Workday, Lever, etc.) using your real or test profile:

- [ ] **Greenhouse:** Confirm `g-recaptcha-response` stays untouched, React-Select dropdowns (Country / Degree / Location) stay open long enough to select an option, phone dial-code splits cleanly, and Resume PDF attaches even when `<label>` says `Attach`.
- [ ] **Ashby:** Confirm ApplyPilot skips the top *"Autofill from resume"* parser box, fills `.ashby-application-form-field-entry` inputs, and keeps rich-text editors (`contenteditable`) as HUD suggestions only.
- [ ] **Workday:** Confirm `<button aria-haspopup="listbox">` dropdowns open and select options cleanly, split Month/Year graduation inputs fill, and multi-page Next steps work when clicking **Fill Step** in the HUD.
- [ ] **Stop before submitting:** Verify the form has **never** been auto-submitted and close the tab without submitting test data.

---

## 5. Handling Legacy IndexedDB Migration Conflicts

If you upgraded from an older version (`IAF_Documents_DB` / `iaf` database) and already uploaded a different PDF into the same slot:

- ApplyPilot **never overwrites or deletes** either PDF automatically.
- Open the popup to see the yellow **Document Migration Conflicts** banner comparing filenames and sizes.
- Click **Keep Current** to keep the newer PDF (and clear the conflict), or **Restore Legacy** to restore your older PDF safely.

---

## 6. Optional Local Disk Bridge Setup

If you prefer keeping `profile.json` and PDFs synced from a folder on disk, copy ApplyPilot's ID from `chrome://extensions` and start the bridge pinned to it (requests return `403` until `--extension-id` is set):

```bash
python3 bridge/server.py --extension-id <your_extension_id>
```

Custom directories and port:

```bash
python3 bridge/server.py \
  --profile /path/to/profile.json \
  --docs-dir /path/to/docs \
  --port 8765 \
  --extension-id <your_extension_id>
```

1. Copy the generated bearer token printed on startup (saved with `0600` permissions on POSIX; on Windows, `bridge/server.py` attempts `icacls` current-user restriction and prints a stderr warning if that fails).
2. In the popup, expand **Optional Local Bridge Settings**, toggle **Enable Local Bridge** on, paste the token, and click **Save Bridge Settings**.
3. Note: legacy `X-IAF-Token` headers return `401` and unscoped `POST /qa-cache` requests without `scopeKey` return `400`.
4. If you use a custom loopback port (not `8765`), approve Chrome's optional loopback permission prompt when saving.
5. Click **Bridge** in the Active Profile row to pull your latest `profile.json` from disk.

---

## 7. Diagnostics, Data Wipe & Uninstallation

- **Share a bug report safely:** Expand **Troubleshooting & Data** -> click **Copy Diagnostics**. The generated JSON contains only extension version, granted origins, section counts, document SHA-256 prefixes, and migration state—never your name, email, phone, address, token, or Q&A answers.
- **Erase all local extension data:** Expand **Troubleshooting & Data** -> click **Clear Local Data**, then click **Click Again to Erase** within 5 seconds.
- **Uninstall completely:** Clear local data as above, click **Remove** on `chrome://extensions`, and delete your local `bridge/data/` directory if you used the optional disk bridge.

---

## 8. Final manual checks

Before tagging or sharing a release, run these checks in real Chrome:

- [ ] **Permission Allow / Deny / Revoke:** Follow §3 above on a real page with a cross-origin ATS iframe. Confirm the native Chrome prompt asks only for that exact ATS origin, **Don't allow** blocks filling inside the iframe, **Allow** enables filling, and **Revoke granted optional host permissions** removes access.
- [ ] **Real toolbar popup (not opened as a tab):** Click the ApplyPilot toolbar icon (or press `Alt+Shift+F`) and verify:
  - `#toggle-enabled` Off disables **Autofill Current Page** / **Open HUD** and blocks filling; On restores both.
  - `#toggle-bridge-enabled` Off keeps the saved bearer token while disabling **Bridge** sync and health checks.
  - **Learned answers** lists entries grouped by scope (including `__legacy__`), truncates long answers, has no edit/add inputs, and per-entry / per-scope **Delete** persists across popup reopen.
- [ ] **Autofill on 2–3 real forms without submitting:** Run **Autofill Current Page** on real Greenhouse, Lever, and/or Ashby forms without submitting. Record every wrong field, missed field, failed dropdown, or unshown PDF upload (with site and field label).
- [ ] **ATS snapshot capture:** Save sanitized HTML snapshots of real Greenhouse, Lever, and Ashby application forms (personal values and tokens scrubbed) under `tests/fixtures/ats/` for regression tests.
