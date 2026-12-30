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
   - **Manual / Skipped:** Sensitive fields (passwords, OTPs, CAPTCHA, `UPI PIN` / `ATM PIN`), marketing/opt-ins, background checks, arbitration/waivers, factual declarations (criminal record, non-compete, relatives, work auth), demographics, ambiguous/unclassified checkboxes, or fields missing from your profile.
   - **Consent boxes ticked:** When **Tick consent boxes** is on (default), routine privacy/data-processing acknowledgements, terms acceptance, and *"information provided is true/accurate"* boxes are ticked during user-triggered fills and listed at the top of the HUD with click-to-focus review.
   - Expand **Field details** in the HUD to see the exact reason a field was skipped or left manual, and click any label to scroll straight to that input on long forms.
4. **Suggestions & work-authorization labels:** Cached long/essay answers, rich-text editors, cross-scope/ambiguous-scope Q&A hits, expected salary, and unspecified-country work-authorization prompts appear as one-click **Suggestions** in the HUD so you can review before inserting. Generic work-authorization suggestions explicitly label the country they draw from (e.g., `Based on profile country: IN`).
5. **Multi-step forms:** After clicking Next to reveal a new step or dynamic section, click **Fill Step** in the HUD to fill the newly visible fields.
6. **Teaching & managing learned answers:** When you manually type into an unanswered non-sensitive field (like *"How did you hear about us?"*) and tab/blur out, ApplyPilot caches that answer locally under a fail-safe scope (auto-fill only on confirmed single-employer ATS patterns or non-ATS hosts; unknown/shared ATS paths, embeds missing their identifier, and `__legacy__` entries remain suggest-only). To inspect or remove saved answers, expand **Learned answers** in the popup (delete-only: per-entry **Delete** and per-scope **Delete**).
7. **On/Off & consent toggles:** Use the top-right switch to pause ApplyPilot (clears active run tokens and blocks `SAVE_QA` and triggers). Use **Tick consent boxes** to turn automatic ticking of routine privacy/terms/accuracy boxes on or off.
8. **Always verify before submitting:** Confirm all field values, radio/dropdown selections, every consent box listed in the HUD, and verify that the site actually shows any attached PDF (local `DataTransfer` assignment does not prove upload), tick any remaining declaration/opt-in checkboxes manually, and click Submit yourself.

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

## 6. Backing Up & Moving Learned Answers

1. Click **Export JSON** in the popup to save `profile.json` including your scoped `custom_qa_cache` (all scopes preserved, including `__legacy__` and suggest-only scopes).
2. Click **Load JSON** to restore or merge a backup — newer entries (by `savedAt`) are preserved, and `__legacy__`/ambiguous scopes remain suggest-only.

*(The optional local Python disk bridge has been removed; reload the extension at `chrome://extensions` to automatically clear any old `bridgeEnabled`, `bridgeUrl`, or `bridgeToken` storage keys.)*

---

## 7. Diagnostics, Data Wipe & Uninstallation

- **Share a bug report safely:** Expand **Troubleshooting & Data** -> click **Copy Diagnostics**. The generated JSON contains only extension version, granted origins, section counts, document SHA-256 prefixes, and migration state—never your name, email, phone, address, or Q&A answers.
- **Erase all local extension data:** Expand **Troubleshooting & Data** -> click **Clear Local Data**, then click **Click Again to Erase** within 5 seconds.
- **Uninstall completely:** Clear local data as above, then click **Remove** on `chrome://extensions`.

---

## 8. Final manual checks

Before tagging 2.0.0, finish these remaining checks in real Chrome:

- [ ] **Real forms first (2–3 Greenhouse, Lever, or Ashby applications, without submitting):** Save the HTML of each form *before* filling it (do not commit yet — sanitize first). Run **Autofill Current Page**, check every field, verify routine consent boxes ticked are listed in the HUD while marketing/background/declaration boxes stay unticked, verify PDF previews, and record each miss (URL, field label, expected, what happened, HUD status).
- [ ] **Real toolbar popup (not opened as a tab):** Verify `#toggle-enabled` Off/On, `#toggle-tick-consents` Off/On, and **Learned answers** (appears after typing a custom question; cross-company is suggest-only; Delete persists across popup reopen).
- [ ] **Permission Allow / Deny / Revoke:** Follow §3 above on a real page with a cross-origin ATS iframe.
