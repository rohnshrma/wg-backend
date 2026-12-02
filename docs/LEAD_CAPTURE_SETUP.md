# Justdial lead capture: setup guide (M2)

Two channels bring in each Justdial lead. Set up both:

| Channel | Brings | Becomes |
|---|---|---|
| **Lead SMS** to +91 78276 07815, forwarded by the Android phone | real mobile, name, course | **the Enquiry** + first WhatsApp template |
| **Instant email** from `instantemail@justdial.com` to webigeeksofficial@gmail.com | name, category, area, search time (mobile hidden) | extra details merged into that enquiry |

**Secrets go straight into Render. Never into chat, git, or this file.**

> **Status (2026-12-02): the Justdial SMS and email parsers are not written yet.** They wait for your real samples (the brief: never guess the format). Until then, every Justdial SMS and email is still captured: stored raw, and admins get an in-app notification with the text, so a person can add the enquiry. Website and WhatsApp-initiated enquiries are fully automatic already.

---

## A. SMS forwarder phone

### A1. Make the shared token
Generate a long random string (30+ characters) in your password manager. Put it in Render as **`SMS_FORWARDER_TOKEN`**. You'll also type it into the forwarder app.

### A2. Configure the forwarder app
In the app on the Android phone, create one forwarding rule:

| Setting | Value |
|---|---|
| Method | `POST` |
| URL | `https://wg-backend-dgtd.onrender.com/api/inbound/sms` |
| Header | `X-Forwarder-Token: <the token from A1>` (or `Authorization: Bearer <token>`) |
| Body (JSON) | sender, text and time, using your app's placeholders, e.g. `{"from":"%from%","message":"%text%","timestamp":"%sentStamp%"}` |
| **Filter** | **only SMS from Justdial's sender ID** (see A3) |

- **Accepted field names.** The backend accepts any of these:
  - sender: `from` / `sender` / `phoneNumber` / `number` / `address`
  - text: `message` / `text` / `body` / `content`
  - time: `timestamp` / `sentStamp` / `receivedAt` / `time`, as epoch seconds, epoch milliseconds or an ISO date
- **Never put the token in the URL** (`?token=`). URLs end up in server logs, so the backend refuses it there.
- **Why filter on the phone as well:** the backend already drops every non-Justdial SMS without storing it, but filtering on the phone means your OTPs and bank SMS never leave the phone at all.
- **Tell me the app's name** and I'll write its exact field placeholders here.

### A3. Tell the backend Justdial's sender ID
Look at a real Justdial lead SMS on the phone. The sender shows as something like `XX-ABCDEF`. In the Render shell:

```bash
node dist/scripts/whatsappSetup.js justdial-senders ABCDEF
```

- Use the exact ID you see. The 2-letter `XX-` prefix is ignored, because operators vary it.
- Until this is set, **every forwarded SMS is dropped**, on purpose.

### A4. Keep the phone reliable
- Charger always connected.
- Battery optimisation **off** for the forwarder app (Settings → Apps → the app → Battery → Unrestricted).
- Mobile data or Wi-Fi always on.

If the phone goes offline, you'll get a "Justdial SMS missing — check the forwarder phone" alert when an email arrives with no SMS after 30 minutes.

---

## B. Gmail (read-only) for Justdial instant emails

This gives the backend **read-only** access to webigeeksofficial@gmail.com. It only ever requests mail `from:instantemail@justdial.com`, and never changes, labels or marks anything as read.

### B1. Google Cloud project
1. Go to <https://console.cloud.google.com> and create a new project, `webigeeks-justdial`.
2. **APIs & Services → Library → "Gmail API" → Enable.**

### B2. OAuth consent screen
1. **APIs & Services → OAuth consent screen** (may be called "Google Auth Platform"). User type **External**. App name `Webigeeks Justdial reader`, support email webigeeksofficial@gmail.com.
2. **Data access / Scopes → Add** `https://www.googleapis.com/auth/gmail.readonly`.
3. **Audience / Test users:** add webigeeksofficial@gmail.com.
4. **Important: Publishing status → "Publish app" (In production).** In "Testing" mode, Google expires the token after **7 days** and the watcher silently stops. You don't need Google's verification for your own account. When you sign in in B4 you'll see "Google hasn't verified this app": click **Advanced → Go to Webigeeks Justdial reader**.

### B3. OAuth client
**APIs & Services → Credentials → Create credentials → OAuth client ID:**
- Type: **Web application**
- Authorized redirect URI: `https://developers.google.com/oauthplayground`

Copy the **Client ID** and **Client secret** into Render as **`GMAIL_CLIENT_ID`** and **`GMAIL_CLIENT_SECRET`**.

### B4. Refresh token
1. Open <https://developers.google.com/oauthplayground>.
2. Gear icon (top right) → tick **"Use your own OAuth credentials"** → paste the client ID and secret.
3. Step 1: type `https://www.googleapis.com/auth/gmail.readonly` in the box → **Authorize APIs** → sign in as **webigeeksofficial@gmail.com** → allow.
4. Step 2: **Exchange authorization code for tokens** → copy the **Refresh token** into Render as **`GMAIL_REFRESH_TOKEN`**.
5. Close the playground tab. To revoke access later: <https://myaccount.google.com/permissions> → Webigeeks Justdial reader → Remove access.

### B5. Check it works
The watcher runs every 2 minutes once the three variables are set. Check with the admin API `GET /api/inbound/status` (or the M4 page later). It shows:
- `gmailConfigured: true`
- `gmail.lastSuccessAt` within the last few minutes
- any `lastError` (an `invalid_grant` error means the refresh token was revoked or expired: redo B4)

---

## C. Send me samples (unblocks automatic parsing)

1. **5–10 Justdial lead SMS**, exactly as they appear on the phone, **including the sender ID**. Mask digits if you want, but keep the layout, line breaks and punctuation identical.
2. **3–5 Justdial instant emails.** In Gmail: open one → ⋮ → **Show original** → copy all, or download the `.eml`.
3. Ideally one SMS and its matching email for the **same lead**, so the merge is tested on a real pair.

I'll write the parsers against exactly these, with one test per sample.

---

## How it behaves

- **New enquiry** (website, parsed Justdial SMS, or someone messaging us on WhatsApp):
  - goes through the existing duplicate guard and owner assignment
  - admins get an in-app alert, and the staff numbers get the `staff_new_enquiry_alert` template
  - the enquirer gets their first message straight away (the sweeper retries within 30 minutes if it fails)
  - DND and the master switch always win
- **First template:**

  | Enquiry | First message |
  |---|---|
  | Justdial, category in the course map (Data Analytics, Excel / Power BI, AI, Python / MERN), or a course named in the SMS | `enquiry_received_course` (name, course, enquiry date) |
  | Justdial, course unknown | `enquiry_received` (name, enquiry date) |
  | Website | `website_enquiry_generic` (name, enquiry date) |
  | WhatsApp-initiated | free-form greeting with a course picker (allowed, because they wrote first) |

  The course map is editable (`justdialCategoryMap` in WhatsApp settings). The date is when they enquired, in India time ("2 Dec 2026"): Justdial's search time when the email gave it, otherwise when the enquiry arrived.
- **When they reply** (until the M3 assistant takes over):
  - **"Get details"**, course unknown: a free-form course picker. Their pick is saved on the enquiry and acknowledged ("A Webigeeks counsellor will reply here with the … details").
  - **"Get details"**, course known: that acknowledgement straight away.
  - **"Stop messages"**: Do Not Disturb, nothing more is sent.
  - **Anything typed**: no automatic reply; the enquiry's owner gets an in-app notification and answers within the 24-hour window.
- **Not auto-messaged:**
  - enquiries staff type in by hand
  - repeat enquiries from someone already in the pipeline
  - existing students and opted-out numbers who message us
  - foreign numbers
- **Merge:** an SMS and an email with the same name (case- and punctuation-insensitive, truncation-tolerant) within 30 minutes become one enquiry.
