# ApplyPilot

A gesture-only, local-first Chrome (Manifest V3) extension for filling job, internship, and fellowship application forms.

## Core Design & Safety Controls
- **No `<all_urls>` injection:** Runs only on the active tab when you click **Autofill Current Page**, **Open HUD**, or press `Alt+Shift+F`.
- **Short-lived gesture tokens:** Every fill run requires a token minted by the service worker from an explicit user action.
- **Same-origin frame isolation:** Restricts autofill to the active tab's origin by default, with an opt-in permission toggle for embedded ATS iframes (Greenhouse, Lever, Ashby, Workable).
- **Sensitive & consent exclusions:** Ignores `password`, `search`, `one-time-code`, `cc-*`, billing tokens, consent checkboxes, and referee/recommender/emergency sections.
- **Safe Q&A caching:** Cached `<textarea>` or long answers are never auto-filled—they appear as one-click suggestions in the HUD.
- **IndexedDB document storage:** Uploaded PDFs stay in IndexedDB rather than `chrome.storage.local`.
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

Copy the printed `Bridge token` into **Optional Local Bridge Settings** in the popup, then click **Save Bridge Settings**. Place your `profile.json` and PDFs (`resume_primary.pdf`, `resume_secondary.pdf`, `cover_letter.pdf`, `transcript.pdf`) inside `bridge/data/`.

## Running Tests

Requires Node.js 18+ (zero external dependencies):

```bash
node --test tests/matcher.test.mjs
```
