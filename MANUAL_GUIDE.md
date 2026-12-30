# ApplyPilot — Remaining Manual Checks

Everything else (automated tests, ESLint, packager, bridge removal, routine consent auto-tick, and CI) is already done. Only these 3 manual checks in real Chrome remain before tagging `2.0.0`.

---

## 1. Real Forms First (2–3 Greenhouse, Lever, or Ashby Applications — Do Not Submit)

1. Reload `extension/` at `chrome://extensions`.
2. In the toolbar popup, load your `profile.json` and resume PDF.
3. On each job application **before filling anything**, save the page as HTML (do not commit yet — sanitize first).
4. Click **Autofill Current Page** and check every field. **Do not submit.**
   - Check routine consent boxes ticked (privacy, terms, accuracy) appear in the HUD under **Consent boxes ticked** with click-to-focus.
   - Check marketing/newsletter/talent-community opt-ins, background checks, arbitration/waivers, factual declarations, demographics, and bundled labels stay **unticked**.
   - Check the website actually displays any attached PDF (local `DataTransfer` assignment does not prove upload).
   - Check `g-recaptcha-response` (Greenhouse) and *"Autofill from resume"* dropzone (Ashby) stay untouched.
5. On one form, type an answer to a custom question, confirm it appears under **Learned answers**, then open another company's form and confirm it is only **suggested**, not filled.
6. Record every miss in this format (with personal details blacked out in screenshots):
   - **Site URL:**
   - **Field label:**
   - **Expected:**
   - **What happened:** *(wrong value / filled when should suggest / left blank / dropdown failed / PDF not shown)*
   - **HUD status:** *(Filled / Suggestion / Missing / Skipped / Failed)*
   - **Screenshot:**

---

## 2. Real Toolbar Popup (Not Opened as a Tab)

Click the ApplyPilot toolbar icon (or press `Alt+Shift+F`) and verify:

- [ ] **Enable ApplyPilot toggle** Off disables **Autofill Current Page** and **Open HUD** and blocks filling; On restores both.
- [ ] **Tick consent boxes toggle** Off leaves routine privacy/terms/accuracy boxes unticked; On ticks them and lists them in the HUD.
- [ ] **Learned answers** lists entries grouped by scope (no edit/add inputs), and **Delete** removes an entry and persists across popup reopen.

---

## 3. Cross-Origin ATS Iframe Permissions (Allow / Deny / Revoke)

1. Open a company careers page that embeds an ATS form in a cross-origin `<iframe>` (e.g., `boards.greenhouse.io` or `jobs.lever.co`).
2. Click the ApplyPilot toolbar icon and confirm the checkbox reads `Allow embedded ATS iframe (<detected-ats-host>)` and is **unchecked** by default.
3. **Deny:** Tick the checkbox -> verify Chrome's dialog asks **only** for that ATS origin -> click **Don't allow** / **Cancel** -> confirm checkbox unchecks and **Autofill Current Page** does not fill inside the iframe.
4. **Allow:** Tick the checkbox again -> click **Allow** -> confirm **Autofill Current Page** now fills inside the iframe.
5. **Revoke:** Re-open the popup -> click **Revoke granted optional host permissions** (or uncheck) -> confirm the iframe can no longer be injected without re-granting.
