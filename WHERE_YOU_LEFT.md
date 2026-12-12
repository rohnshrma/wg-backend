# Where you left off

Last updated: 12 Dec 2026

## Current status

### Live on the site
- **Website leads on WhatsApp.** The fix in frontend PR #7 is merged and has been live since 9 Dec.
- **Phone or browser notifications for new WhatsApp messages.**
  - Merged in backend PR #9 and frontend PR #8, and live.
  - **Not yet tested on a real phone.**
- **AI admissions desk.**
  - Built and live, but switched **OFF**.
  - Monthly cap is set to ₹500. Spend so far is ₹0.
  - A new Console API key, `webigeeks-ai-desk`, has been created. It has no credits, so it costs nothing.

### Built but NOT merged (waiting for your OK)
- **Backend PR #10** (`fix/unlinked-chats-email-alert`), 370/370 tests passing. It does three things:
  - Shows WhatsApp chats from numbers that aren't in the CRM.
  - Explains "unsupported" messages instead of dropping them.
  - Emails and pushes an admin alert when Gmail login breaks (at most once a day), and stops the ₹0 "Installment due" reminders.
- **Frontend PR #9** (`fix/whatsapp-unlinked-chats`), 89/89 tests passing.
  - Adds a "Not in the CRM" section to the WhatsApp desk, with a thread view and a reply box.
- **Merge order:** #10 first. Wait for Render to deploy, then merge #9.

### Problems found on 11 Dec
- **No emails have gone out since 26 Nov.**
  - Every send fails with Gmail error 535: "Username and Password not accepted". The Gmail App Password was revoked.
  - 16 of 16 sends failed, including receipt RCPT2026030 and the ₹4,000 and ₹4,500 payment emails.
- **12 WhatsApp messages (4–10 Dec) were invisible in the desk.**
  - They came from 2 numbers that aren't in the CRM, and were of an "unsupported" type. PR #10 and #9 fix this.
- **Daily "Installment #2 Due" reminders for ₹0** were going out. PR #10 fixes this.
- **Website leads get Justdial-worded templates.** `enquiry_followup` and `enquiry_received` still use Justdial wording. Not fixed yet.

## To-do list

### Only you can do these
1. [ ] **Fix email (urgent).**
   - Create a new Gmail App Password: Google Account → Security → App passwords.
   - Paste it into Render → wg-backend → Environment → `SMTP_PASS`, then save and redeploy.
2. [ ] **Say "merge"** for backend PR #10, then frontend PR #9.
3. [ ] **Turn on notifications on your phone:** desk → "Get notified of new messages" → "Send a test".
   - On iPhone, first do Share → Add to Home Screen, and open the desk from that icon.
4. [ ] Optional: copy the new Console key into Render `ANTHROPIC_API_KEY`. It isn't needed while the AI is off.
5. [ ] **Don't buy Console credits yet.** Turn the AI on only when you are missing chats or getting 10+ a day.
6. [ ] Topmate: tick the ownership box on the kits.
7. [ ] Decide whether to mask the phone numbers left unmasked in `docs/WEBIGEEKS_BRAIN.md`.

### Claude can do these once you say go
1. [ ] **Google Ads conversion tracking.** This is the main blocker before running ads.
2. [ ] Re-send the failed receipts and payment emails, once email works.
3. [ ] Reword the Justdial templates for website leads, or stop sending them.
4. [ ] Pending from earlier:
   - SMS forwarder
   - Gmail watcher
   - Justdial sample messages (needs real samples from you)
   - Interview kits: re-run the clean-up step once the remove-ai-marks service is back up

## Rules to keep
- Nothing is merged or pushed to `main` without your OK. Feature branches and PRs are fine.
- Secrets go into Render by you. Claude never asks for, reads or types keys or passwords.
- Purchases and payments are yours to make.
- DND blocks every message, no exceptions.
- Never quote fees; say "100% job assistance".
