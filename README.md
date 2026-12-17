# ApplyPilot

A gesture-only, local-first Chrome (Manifest V3) extension for filling job, internship, and fellowship application forms.

## Core Design & Safety Controls
- **No `<all_urls>` injection:** Runs only on the active tab when you click **Autofill Current Page**, **Open HUD**, or press `Alt+Shift+F`.
- **Short-lived gesture tokens:** Every fill run requires a 128-bit token minted by the service worker from an explicit user action.
- **Same-origin frame isolation:** Restricts autofill to the active tab's origin by default, with an opt-in permission toggle for 27+ embedded ATS iframe platforms (Greenhouse, Lever, Workday, Ashby, SmartRecruiters, iCIMS, BambooHR, Workable, etc.).
- **Strict exclusions:** Never touches `password`, `search`, `one-time-code`, `cc-*`, billing tokens, checkboxes (consent or opt-in), 10th/12th school grades, or referee/recommender/emergency sections. Demographic fields are filled only when explicitly populated under `demographics` in your profile.
- **Safe Q&A caching:** Cached `<textarea>` or long answers are never auto-filled—they appear as one-click suggestions in the HUD. Identity, sensitive, consent, and demographic keys are never cached.
- **IndexedDB document storage:** Uploaded PDFs stay in IndexedDB rather than `chrome.storage.local` (8 MB max per PDF).
- **Manual Submit Policy:** Does not click Submit, Send, or Confirm buttons. Always review fields before submitting.

## Quick Start
1. Clone the repository.
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** → select the `extension/` folder.
3. Copy `extension/bundled/profile.example.json` to your own `profile.json`, fill in your details, and import it via **Load JSON** in the extension popup.
4. Upload your PDFs (Primary Resume, Secondary Resume, Cover Letter, Transcript) under **Documents (Stored in IndexedDB)** in the popup.
5. Open any application form (`http://` or `https://`), click the extension icon (or press `Alt+Shift+F`), and click **Autofill Current Page**.

## Optional Local Disk Bridge
If you prefer keeping `profile.json` and PDFs synced on disk:
```bash
python3 bridge/server.py
```
Or specify custom paths:
```bash
python3 bridge/server.py --profile /path/to/profile.json --docs-dir /path/to/docs --extension-id <your_ext_id>
```

Copy the printed `Bridge token` into **Optional Local Bridge Settings** in the popup, then click **Save Bridge Settings**. By default, `profile.json` and PDFs (`resume_primary.pdf`, `resume_secondary.pdf`, `cover_letter.pdf`, `transcript.pdf`) live inside `bridge/data/` and the bridge persists its token securely (`0600`) in `bridge/data/.bridge_token`.

## Running Tests

Requires Node.js 18+ (for `jsdom` DOM smoke tests) and Python 3.10+:

```bash
npm install
npm test
python3 tests/test_bridge.py
```
