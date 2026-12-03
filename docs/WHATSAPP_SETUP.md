# WhatsApp Cloud API: setup guide (M1)

Step by step, in order. **Secrets go straight into Render. Never paste them into chat, a commit, or this file.**

Known facts (2026-12-01):

| | |
|---|---|
| Business portfolio | "Webigeeks -You Ai Skill Partner", ID `1771354673993221`, verified |
| WhatsApp Business Account (WABA) ID | `2187493875152736` |
| Cloud API number | +91 78276 07815 |
| Phone number ID | `1456953910836586` |
| Backend (Render) | `https://wg-backend-dgtd.onrender.com` |

Meta's screens move around now and then. If a button below has a slightly different name, look for the closest match; the order of the steps is what matters.

---

## Step 0: Before you start

- The number **must not** be active in the regular WhatsApp or WhatsApp Business **app** on any phone. If it ever was, open that app, go to Settings → Account → **Delete account** for that number first. Otherwise registration fails.
- The SIM for +91 78276 07815 must be in a phone that can receive the 6-digit code by SMS (or a voice call).
- Pick a **6-digit two-step PIN** now and save it in your password manager. You'll need it in Step 5 and whenever the number is re-registered.

## Step 1: Create the Meta developer app

1. Go to <https://developers.facebook.com/apps> → **Create app**.
2. Name it `Webigeeks WhatsApp`. For the use case pick **"Connect with customers through WhatsApp"** (on older screens: type **Business**).
3. When asked for a business portfolio, choose **Webigeeks -You Ai Skill Partner**.
4. Open the app → **WhatsApp → API Setup** (or "Quickstart"). If it offers to create a test number, **skip it**. Choose the existing WhatsApp Business Account `2187493875152736`.
5. **App settings → Basic → App secret → Show.** Copy it into Render as **`WHATSAPP_APP_SECRET`** (Render → wg-backend → Environment).

## Step 2: System user and permanent token

Temporary tokens from the API Setup page expire after 24 hours. Use a system user instead.

1. Go to <https://business.facebook.com/settings> → **Users → System users → Add**.
   - Name `webigeeks-api`, role **Admin**.
2. Select it → **Assign assets**:
   - **Apps** → `Webigeeks WhatsApp` → **Full control** (Manage app).
   - **WhatsApp accounts** → your WABA → **Full control**.
3. **Generate new token**:
   - App: `Webigeeks WhatsApp`
   - Expiry: **Never**
   - Permissions: **`whatsapp_business_messaging`** and **`whatsapp_business_management`**
4. Copy the token into Render as **`WHATSAPP_ACCESS_TOKEN`**. Meta shows it only once. If you lose it, generate a new one.

## Step 3: The other Render variables

Add these in Render (Environment). None of them are secret except the verify token.

| Variable | Value |
|---|---|
| `WHATSAPP_PHONE_NUMBER_ID` | `1456953910836586` |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | `2187493875152736` |
| `WHATSAPP_VERIFY_TOKEN` | a long random string you make up (for example from your password manager's generator, 30+ characters). You'll type the same value into Meta in Step 6 |
| `WHATSAPP_GRAPH_VERSION` | leave unset (defaults to `v24.0`) unless Meta has deprecated it |
| `ADMIN_WHATSAPP` | `918766367815` (where new-enquiry alerts go; can also be set with the script) |

Save. Render redeploys. **This only takes effect after the M1 pull request is merged and deployed.** Before that, the endpoints don't exist yet.

## Step 4: Check the setup

In Render → wg-backend → **Shell**:

```bash
node dist/scripts/whatsappSetup.js status
```

You'll see `env` showing which secrets are present (true/false, never the values), the live phone-number details from Meta, and a `problems` list. The PIN, token and secret are never printed.

## Step 5: Verify and register the number

Still in the Render shell:

```bash
node dist/scripts/whatsappSetup.js request-code SMS     # or VOICE
```

The 6-digit code arrives by SMS on the +91 78276 07815 SIM. Then:

```bash
node dist/scripts/whatsappSetup.js verify-code 123456   # the code from the SMS
WHATSAPP_PIN=xxxxxx node dist/scripts/whatsappSetup.js register   # your 6-digit PIN from Step 0
```

- The PIN goes in as an environment variable, so it doesn't sit in the command arguments.
- If `register` complains about the **display name**, wait until "Webigeeks" is approved in WhatsApp Manager, then run `register` again.
- If `request-code` says the number is already verified, skip straight to `register`.

## Step 6: Webhook subscription

1. In the developer app: **WhatsApp → Configuration → Webhook → Edit**.
   - **Callback URL:** `https://wg-backend-dgtd.onrender.com/api/webhooks/whatsapp`
     Use the Render URL directly, not webigeeks.com: it's the shortest path and doesn't depend on Vercel.
   - **Verify token:** exactly the `WHATSAPP_VERIFY_TOKEN` value from Step 3.
   - Click **Verify and save**. It only succeeds once M1 is deployed and the variable is set.
2. Under **Webhook fields**, subscribe to:
   - `messages` (incoming messages, button taps, delivered/read receipts)
   - `message_template_status_update` (template approved/rejected)
   - `template_category_update` (Meta changed a template's category)
3. Link the app to the WABA so its events actually flow:
   ```bash
   node dist/scripts/whatsappSetup.js subscribe-app
   ```
4. Check: send "hi" from your own phone to +91 78276 07815, then run `status`. `lastInboundAt` should show the time you sent it. You'll also get an in-app admin notification.

## Step 7: Payment method

WhatsApp Manager → **Payment settings**: add the card or payment method. Business-initiated templates (every first message and follow-up) are billed per message. Replies inside the 24-hour customer-service window are not billed as templates.

## Step 8: Templates

Three templates were created by hand in WhatsApp Manager and are **approved (Utility, English `en`)**. The code in `src/whatsapp/templateDefinitions.ts` matches them word for word. **Don't recreate them.**

| Template | Variables | Buttons | Used for |
|---|---|---|---|
| `enquiry_received` | name, enquiry date | Get details / Stop messages | first reply, Justdial, course unknown |
| `enquiry_received_course` | name, course, enquiry date | Get details / Stop messages | first reply, Justdial, course known |
| `enquiry_followup` | name, enquiry date | Get details / Stop messages | follow-up (scheduling arrives in M3) |
| `website_enquiry_generic` | name, enquiry date | Get details / Stop messages | first reply, website. **Submit this one** |
| `staff_new_enquiry_alert` | name, mobile, course, "via …, date time" | none | alert to staff numbers. **Submit this one** |

After deploying, submit only the two new ones. The command syncs with Meta first, so nothing that already exists there is ever submitted twice:

```bash
node dist/scripts/whatsappSetup.js submit-templates website_enquiry_generic staff_new_enquiry_alert
```

- **Why the wording is so plain:** Meta's pre-check classed a course picker, "fees" and "Book free demo" as Marketing. So the templates only confirm the enquiry. Any reply, or the "Get details" button, opens the 24-hour window, and the course question, timings, fees and demo offer happen there, free-form.
- **"Stop messages"** sets Do Not Disturb on that enquirer. Nothing is ever sent to them again.
- **Variables must match.** If a template's `{{n}}` count at Meta differs from the code, every send of it fails. Change the wording in WhatsApp Manager only by recreating the template and updating the code to match.
- **Language is `en`.** If a template is ever created as English (US), `en_US`, it won't match.
- Day 1/3/7 follow-ups are on hold until M3.
- Approval usually takes minutes to a day. Statuses update by webhook, or pull them (this also confirms the three hand-made ones show `APPROVED`):

```bash
node dist/scripts/whatsappSetup.js sync-templates
```

Any template listed under `unknownAtMeta` exists at Meta but not in the code (or has a different name or language). Check it before relying on it.

## Step 9: Test on your own phone, then switch on

WhatsApp starts **switched off** (nothing is sent) until you turn it on.

```bash
node dist/scripts/whatsappSetup.js alert-numbers 918766367815
node dist/scripts/whatsappSetup.js switch on
node dist/scripts/whatsappSetup.js test-template enquiry_received_course 918766367815 Rohan "Data Analytics" "2 Dec 2026"
```

To stop everything instantly at any time:

```bash
node dist/scripts/whatsappSetup.js switch off
```

The M4 admin UI will have the same switch.

---

## How it behaves (M1)

- **Incoming message:** stored in `MessageLog` (inbound), opens the 24-hour window, linked to the enquiry with the same mobile, and the enquiry owner gets an in-app notification (admins, if there's no enquiry).
- **STOP / "Not interested"** (text in English, Hinglish or Hindi), or the **"Stop messages"** template button: the contact is opted out and every enquiry on that mobile gets Do Not Disturb. Nothing is ever sent to that number again (no confirmation either), and email to the enquiry's address is blocked too. Meta error `131050` ("user stopped marketing messages") does the same.
- **Free-form messages** are only sent inside the 24-hour window. Outside it, they're refused and logged as `outside_window`; send a template instead.
- **Templates** are sent only when they're `APPROVED` in our database.
- **Every send** passes Do Not Disturb, the master switch and the credentials check, and is logged in `MessageLog`, including blocked ones (`suppressed` = DND, `failed` with a reason otherwise). Delivered/read receipts update that row.
- **Missing credentials:** the server still boots, the webhook answers 503, and sends log `not_configured`.
