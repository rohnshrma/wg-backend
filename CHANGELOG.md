# Changelog

Notable changes to the backend. Full context and rationale for each entry lives in `ROADMAP.md`; this file is a scannable index.

## 2026-12-31 — Admin can change an instalment's due date

Merged and live 2026-12-31: PR #15 (`feat/edit-dates`, `main` `a2ef379`, Render live 06:41 UTC). Deployed before the frontend change (frontend PR #15).

- **New**: the admin can change an unpaid instalment's due date; paid ones can't be changed. Reminders follow the new date (DND/muted students still get none).
- Tests: `editDates.test.ts` (7).

## 2026-12-22 — Topic checklist: the admin marks topics done

Merged 2026-12-26: PR #14 (`feat/admin-marks-checklist`, `main` `f179ed2`, Render live). Deployed before the frontend change (frontend PR #13).

- **Changed**: the admin now marks a student's subtopics done (`PATCH /api/students/:id/checklist`, admin only).
- **Removed**: students can no longer tick their own topics (`PATCH /api/students/me/checklist` is gone); `GET /api/students/me/checklist` stays, read-only.
- Tests: `topicChecklist.test.ts` now 8, incl. a student can't tick for themselves or anyone else. 372/372.

## 2026-12-22 — Student topic checklist

Merged and live 2026-12-22: PR #12 (`feat/topic-checklist`, `main` `a69a936`, Render live). Deployed before the frontend change (PR #11). Changed the same day so the admin ticks instead (entry above).

- **New**: approved students see their curriculum as a checklist (`GET /api/students/me/checklist`); ticks are saved on the student and survive the admin re-saving or reordering the curriculum. As shipped, students ticked (`PATCH /me/checklist`); after `8363d17` the admin ticks.
- **New**: admins can see a student's checklist (`GET /api/students/:id/checklist`).
- Tests: 9 new in `topicChecklist.test.ts`.

## 2026-12-20 — "Data Analytics Page" lead source

Merged and live 2026-12-20: PR #11 (`feat/lead-source-data-analytics`, `main` `28a4d00`, Render live). Deployed before the frontend change.

- **New**: leads can have the source `data_analytics_page`, used by the new Data Analytics page on webigeeks.com. Without it those leads would fail validation and be lost.
- Tests: 2 new in `leadEnquirySync.test.ts`. 364/364 (run serially).

## 2026-12-09 — Phone notifications for new WhatsApp messages

Merged and live 2026-12-09: PR #9 (`feat/push-notifications`, `main` `f2eda1e`).

- **New**: every new WhatsApp message or reply sends a phone or browser notification to all admins and the enquiry's owner. Tapping it opens the chat. "STOP" replies don't notify.
- **New**: `/api/push` endpoints (public key, subscribe, unsubscribe, status, test) for admins and counsellors.
- Notification keys are created once and kept in the database, so nothing needs adding in Render. A failed notification never stops the message from being saved; dead subscriptions are removed.
- Tests: `push.test.ts` (8). 361/362 (one timing flake in `leadCapture`, passes alone).

## 2026-12-08 — WhatsApp AI agent (M3, off by default) and response analytics (M4)

Merged and live 2026-12-08: PR #7 (`feat/m3-ai-agent`), then PR #8 (`feat/m4-response-analytics`), `main` `a35d95f`.

- **New**: AI assistant that answers typed WhatsApp messages from enquirers. Ships switched off. It never sees or quotes fees, and hands the chat to a person on fee pressure, complaints or "talk to a person".
- **New**: day 1, 3 and 7 follow-ups using the approved `enquiry_followup` template.
- **New**: `/api/ai` admin endpoints for FAQ answers, free demo slots, the AI switch, the monthly spend limit, usage and "hand back to AI".
- **New**: the WhatsApp chat thread says when the AI has handed a chat to a person, and why.
- **Security (pen test)**: every AI reply is checked before sending. Money amounts and job or salary promises are held back, the chat goes to a person and the student gets a safe line.
- **Security (pen test)**: FAQ answers that mention fees, EMI, discounts or prices are rejected.
- **Security (pen test)**: one AI reply per chat at a time; a chat with over 30 AI calls in an hour goes to a person; the monthly limit is checked before every call.
- **Security (pen test)**: the AI can book only one upcoming demo per student, never in the past or within 2 hours, and never overwrites staff notes.
- **New**: `GET /api/analytics/response`: time to first WhatsApp reply, reply rates, demos and admissions by enquiry source, messages by Meta category, AI spend against the limit.
- Tests: `aiAgent.test.ts` (15), `aiPenTest.test.ts` (53 attack tests; the first version failed 22, all fixed). 352/352.

## 2026-12-03 — Fees and claims off the public site

- **Wording (owner, same day)**: "100% job assistance", never a placement or job guarantee. The SQL course uses SQL Server or PostgreSQL.

- **Changed**: `GET /api/courses` and `/api/courses/:slug` no longer return `fees` without a valid login. The student profile form still gets them.
- **New**: `scripts/cleanPublicCourseContent.ts` (dry run by default, `--apply` to write): removes fee and instalment FAQs, replaces placement promises with job assistance, sets every course to hybrid, and fixes durations, Flask/Django/Spring Boot and search descriptions. Never touches `fees`.
- `seedCourseFaqs.ts` no longer creates a fee FAQ.
- Tests: `publicFees.test.ts` (3). 284/284.

## 2026-12-03 — WhatsApp chat attachments

- **Changed (same day)**: limits raised to WhatsApp's own (video 16 MB, documents 100 MB; photos stay 5 MB). Uploads go to a temporary file and are streamed to Meta, then deleted, instead of being held in memory. Chat ownership, DND and the window are checked before the upload starts.

- **New**: `POST /api/enquiries/:id/whatsapp/attachment` (multipart `file`, optional `caption`). Photos (JPG/PNG, 5 MB), PDF, Word, Excel, PowerPoint, text and MP4 (10 MB). The type is confirmed from the file's own bytes. DND, the 24-hour window, the master switch and chat ownership are all checked before the file leaves our server. Uploaded straight to Meta: no public URL.
- **New**: `GET /api/enquiries/:id/whatsapp/media/:messageId` streams a photo or file from the thread, inbound or outbound, to logged-in staff who can see that enquiry. Unknown types (HTML, SVG) only ever download, and the access token is only sent to Meta's hosts.
- `MessageLog.media`. Messages received before this have no media ID, so their files can't be opened. Meta keeps files for a limited time only; we don't keep a copy.
- Replies containing a link ask WhatsApp for a link preview.
- Tests: 280/280 (`whatsappChat.test.ts`, 36).

## 2026-12-02 — WhatsApp admissions desk, M2 (lead capture)

- **New**: one intake path for automatically-captured enquiries (`services/enquiryIntake.ts`): duplicate guard, owner assignment, in-app alert, staff WhatsApp alert (new `staff_new_enquiry_alert` template), and the **first WhatsApp template, sent immediately**. It's claimed atomically (`firstContact.status` pending → sending), so it can never go out twice. A 1-minute sweeper retries transient failures for up to 30 minutes, then marks the send `failed` rather than messaging late.
- **New**: first-template choice. A Justdial category in the course map → `course_enquiry_specific`; other categories → `course_enquiry_generic` naming the category; website with a course → specific; website "Other" / "Free Career Counseling" → `website_enquiry_generic`. The category → course map lives in `WhatsAppSettings.justdialCategoryMap`, seeded from the brief.
- **New**: `POST /api/inbound/sms` for the SMS-forwarder phone. Shared-secret token (header, Bearer, or body field; **never** the query string), accepts only configured Justdial sender IDs, and drops every other SMS **without storing it**. Retries are deduped. Stores the raw text in the new `InboundLead` model.
- **New**: Gmail watcher (`services/gmailWatcher.ts`, every 2 minutes). Uses the read-only Gmail REST API with an OAuth refresh token and no new dependency. Only requests `from:instantemail@justdial.com`, re-checks the `From` header, and never modifies the mailbox.
- **New**: SMS + email merge on name (case, punctuation and truncation tolerant) within 30 minutes; the email enriches the enquiry (area, category, search time; `leadChannel: 'sms+email'`). A missing-SMS job (every 5 minutes) alerts admins and staff once when an email has had no SMS for 30 minutes (the forwarder phone may be off).
- **New**: WhatsApp-initiated enquiries (new `whatsapp` source). An unknown Indian number that messages us becomes an enquiry and gets an immediate free-form greeting with a course picker (list message). A picked course, or a course button on a template, is saved on the enquiry. Never applied to existing students, known enquirers, opted-out or foreign numbers.
- **Parsers deliberately not written** (`src/justdial/parsers.ts`): they wait for real samples. Until then every Justdial SMS/email is stored raw and admins get its text, so no lead is lost.
- **Fix (pre-empted)**: a foreign WhatsApp number whose last 10 digits look like an Indian mobile (UK `447700900123` → `7700900123`) was being matched to, and could have been turned into, an Indian enquiry. Its STOP could also have set DND on an unrelated person's enquiry. WhatsApp IDs now count as Indian mobiles only as `91` + 10 digits (`indianMobileFromWaId`), and opt-outs of foreign numbers are matched by full WhatsApp ID.
- **Changed**: website leads now go through the intake. `NotificationService.newLead` no longer sends the free-form admin WhatsApp (which only arrived inside a 24-hour window); the staff alert template replaces it. `sendNewLeadWhatsAppToAdmin` removed.
- **Changed**: an inbound WhatsApp message now always notifies the enquiry owner (or admins), except on opt-out.
- New: `Enquiry.sourceDetails`, `Enquiry.firstContact`; `WhatsAppSettings.autoFirstContact`, `justdialSmsSenders`, `justdialCategoryMap`; `IntegrationState` (last-run health); admin `GET /api/inbound/leads`, `GET /api/inbound/status`; setup-script command `justdial-senders`; jobs: first-contact sweeper (1m), Gmail (2m), missing SMS (5m).
- New optional env: `SMS_FORWARDER_TOKEN`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`. When unset, the server still boots and that path is idle or answers 503.
- **Templates aligned to the ones approved in WhatsApp Manager** (Utility, `en`): `enquiry_received` [name, date], `enquiry_received_course` [name, course, date], `enquiry_followup` [name, date], each with "Get details" / "Stop messages". `website_enquiry_generic` is redefined in the same style ("via our website") and `staff_new_enquiry_alert` as "New enquiry: {{1}}, {{2}}, course {{3}}, received {{4}}. Open the CRM to respond." The old `course_enquiry_*` and day 1/3/7 definitions are removed (follow-ups are held until M3). A test pins the approved bodies word for word, and another checks that every send's parameter count matches its template.
- First template: Justdial with a known course → `enquiry_received_course`, otherwise `enquiry_received`; website → `website_enquiry_generic`. The enquiry date is in IST, as "2 Dec 2026".
- "Stop messages" is an opt-out button. "Get details" gets a course picker (course unknown) or a "counsellor will reply with the … details" note, until M3's assistant takes over.
- `submit-templates [names…]` syncs with Meta first, so templates already at Meta are never resubmitted. `sync-templates` seeds first.
- **New: staff WhatsApp chat view (API)**, so a person can read and answer chats from day one. Everything goes under `/api/enquiries` with the same access rule as the CRM (counsellors: own enquiries only):
  - `GET /whatsapp-inbox` (chats, latest first; `?unread=1`, `?search=`)
  - `GET /whatsapp-unread` (badge count)
  - `GET /:id/whatsapp` (thread newest first, built from `MessageLog`, paged with `?before=`; also returns the 24-hour window, opt-out state, takeover state, and the approved templates with suggested values)
  - `POST /:id/whatsapp/read`
  - `POST /:id/whatsapp/reply` (free-form, inside the window only; 409 outside it or on DND)
  - `POST /:id/whatsapp/template` (approved enquirer templates only; the value count must match the template)
  - `PATCH /:id/whatsapp/takeover`
- **New: `Enquiry.whatsapp`** (`unread`, last message, `humanTakeover`) and `MessageLog.sentBy`. Inbound messages count as unread. The first message of a WhatsApp-initiated chat is linked to the enquiry it creates. Replying by hand turns takeover on. While takeover is on, the "Get details" automatic replies stay quiet (and so will M3's assistant). The new-message notification now opens the chat (`/admin/crm/whatsapp?id=…` or `/counsellor/whatsapp?id=…`).
- **Fix (found in the browser check): chat polling would have locked staff out.** An open chat polls every few seconds, and `apiLimiter` allows 100 requests per 15 minutes per IP, so in about 6 minutes every request was answering 429, login included. Polling GETs (`whatsapp-inbox`, `whatsapp-unread`, `/:id/whatsapp`, `/notifications`) now have their own budget, `chatPollLimiter`: 600 per 15 minutes, counted per login session. The frontend also polls less often and pauses in background tabs.
- **Open question, not changed:** the app doesn't set Express `trust proxy`. Behind Render (and Vercel's `/api` rewrite), every visitor may therefore count as one IP for every limiter. Not verified in production.
- Tests: `tests/whatsappChat.test.ts` (22).
- Tests: `tests/leadCapture.test.ts` (61), `tests/whatsapp.test.ts` (41), `tests/whatsappChat.test.ts` (22). 266/266 total. Setup guides: `docs/LEAD_CAPTURE_SETUP.md`, `docs/WHATSAPP_SETUP.md` Step 8.

## 2026-12-01 — WhatsApp admissions desk, M1 (foundation)

- **New**: WhatsApp Cloud API webhook at `GET/POST /api/webhooks/whatsapp`. GET does Meta's verify-token handshake. POST checks `X-Hub-Signature-256` (HMAC of the raw body with `WHATSAPP_APP_SECRET`) and handles incoming messages, template button taps, delivered/read/failed receipts, and template status/category changes. Redeliveries are deduped by Meta's message ID; on a processing error the dedupe row is rolled back and Meta retries (same pattern as the Razorpay webhook).
- **New**: `sendTemplateMessage` (approved templates only) and `sendFreeformMessage`/`sendFreeformText` (only inside the 24-hour customer-service window, tracked per number in the new `WhatsAppContact` model). Every send goes through one exit point, `postWhatsAppMessage`, which applies DND → master switch → credentials check, and logs every outcome.
- **New**: the six message templates are defined in code (`src/whatsapp/templateDefinitions.ts`), seeded into the new `WhatsAppTemplate` collection, submitted to and synced from Meta.
- **New**: per-business `WhatsAppSettings` document: master switch (**default off**), phone number/WABA ID overrides, alert numbers, template language.
- **New**: admin API `/api/whatsapp/{status,settings,templates,templates/sync,templates/:name/submit,templates/:name/test}`.
- **New**: `scripts/whatsappSetup.ts` for number registration (`request-code`, `verify-code`, `register`), `subscribe-app`, templates, `switch on|off`, `alert-numbers` and `test-template`. Runs in the Render shell so secrets never leave Render. Step-by-step guide in `docs/WHATSAPP_SETUP.md`.
- **New**: opt-out. STOP / "Not interested" (English, Hinglish, Hindi, or the template button), or Meta error 131050, opts the contact out and sets the new `Enquiry.doNotDisturb` on every enquiry for that mobile. No confirmation message is sent.
- **Changed**: `isRecipientMuted` now also honours enquiry DND (WhatsApp and email) and WhatsApp opt-outs, and **fails closed**: if the lookup errors, the message is suppressed instead of sent.
- **Changed**: `MessageLog` gains `direction`, `from`, `providerMessageId` (unique when set), `messageType`, `templateName`, `deliveryStatus`/`deliveredAt`/`readAt`/`failedAt`, `pricingCategory` and `enquiryId`, plus a `received` status for inbound messages. Student communications history now also shows the student's inbound WhatsApp replies.
- **Changed**: legacy WhatsApp helpers (welcome, receipts, reminders) now log `failed: not_configured` / `disabled` instead of attempting a doomed request when WhatsApp isn't set up or switched on.
- **Fix (pre-empted)**: `express-mongo-sanitize` strips query keys containing `.`, which would have deleted Meta's `hub.*` verification parameters, so the webhook could never have been verified. The handler reads them from the raw URL.
- **Changed**: `apiLimiter` skips `/api/webhooks/*`. These are HMAC-verified, and WhatsApp receipts alone would exceed 100 requests per 15 minutes.
- New optional env vars: `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_GRAPH_VERSION` (default `v24.0`). All optional: when unset, the server boots and the feature answers 503.
- New `ServiceUnavailableError` (503) and `BadGatewayError` (502) in `utils/apiError.ts`.
- Tests: `tests/whatsapp.test.ts` (38) and `tests/whatsappUnconfigured.test.ts` (4). 180/180 total. One `dnd.test.ts` expectation updated: an unconfigured WhatsApp send is now honestly `failed`, not a fake `sent`.

## 2026-10-08

- **New**: admin can pause/resume a student's account (`PATCH /api/students/:id/pause`, `/resume`). Pausing records a required reason on `Student` (`isPaused`/`pauseReason`/`pausedAt`/`pausedBy`) and sends an email the admin previews and can edit (subject + body) before it goes out — `sendAccountPausedEmail` renders it in a new red/`danger`-themed variant of the shared email template. The copy never attributes the action to "the admin"; it's phrased institutionally. Login is **not** blocked — the student can still sign in; the frontend shows a blocking popup with the reason and support contact details instead.
- `POST /api/auth/login` and `GET /api/auth/me` now include `isPaused`/`pauseReason` on the returned `user` for students (joined from `Student`), so the frontend can show the popup right after login and again on any later page load.
- Resuming a `fee_payment` pause now records the amount received as a **real `Payment`**, via the same `recordPaymentAndNotify` + `applyPaymentToInstallments` path the manual Record Payment flow and the Razorpay webhook use — so it updates `totalPaid`/`pendingAmount`, settles installments, generates + uploads the receipt PDF and emails the confirmation, and shows up in the student's payments tab. Guards mirror `recordPayment`: amount > 0, amount <= pending balance, course must be assigned. `recordPayment: false` lifts the pause without creating a row, for when the payment was already recorded that way or is being waived — recording it twice would double-count `totalPaid`. `PATCH /:id/resume` response is now `{ student, payment }`.
- Added `account_paused` / `account_resumed` to `Notification.type`; an in-app notification is created on both pause and resume for the record.
- Tests: `tests/student.test.ts` covers login succeeding while paused with the reason surfaced in both the login and `/auth/me` responses, double-pause/double-resume guards, validation, and non-admin access being rejected.

## 2026-09-15

- **Bug fix**: website leads never appeared in the admin "Enquiry Pipeline" — `Lead` (what every public form writes) and `Enquiry` (what the pipeline reads) were two separate models with no sync between them. `POST /api/leads` now auto-creates a matching `Enquiry` (source `website`, owned by the earliest active admin, skips if an active enquiry for that mobile already exists).
- Raised `inquiryLimiter` from an undocumented 5/hour to 30/hour per IP — 5 was silently exhausted by normal multi-form browsing.
- Fixed a `Lead.source` TS-interface/enum drift (`'sticky_cta'` was missing from the interface only).
- See `ROADMAP.md` "Enquiry Pipeline never received website leads" for full detail, including production verification steps.

## 2026-08-19

- **Bug fix**: CORS allowlist didn't include the new `webigeeks.in` ads domain — every real browser lead submission from it failed with a 500 (`curl`/Postman testing couldn't catch this since those send no `Origin` header). Added `https://webigeeks.in` / `https://www.webigeeks.in` to `allowedOrigins` in `app.ts`.
- Added `DELETE /api/leads/:id` (admin-only) — no delete route existed for leads before this.
- See `ROADMAP.md` "Data Analytics ads landing page + webigeeks.in launch" for full detail, plus an important note on `~/Desktop/webigeeks` and `~/dev/webigeeks` checkout health.

## 2026-07-25

- **Security fix**: closed a mass-assignment vulnerability in `PUT /api/students/:id` that let a student self-assign `status`, `isProfileLocked`, `totalPaid`, `admissionId`, etc. on their own record. Students are now restricted to an explicit field allowlist; admins retain full access.
- **Security fix**: added rate limiting to `PUT /api/auth/change-password` (previously missing, inconsistent with the rest of the auth surface).
- **Security fix**: removed the JWT from auth response bodies (login/register/reset/change-password) — the httpOnly cookie is now the sole auth channel.
- Added zod request validation to the student profile update route.
- Added the project's first ESLint config (`.eslintrc.json`) — `npm run lint` was previously a no-op.
- Added `GET /testimonials/admin/all`, `GET /gallery/admin/all`, `GET /blogs/admin/all`, `GET /blogs/admin/:id`, and `PUT /gallery/:id` — admin-only listing/editing endpoints needed to power the new admin CMS UIs (public endpoints filter to active/published only).
- Added `scripts/devMongo.ts` — a local-only dev MongoDB via `mongodb-memory-server`, for machines without a system MongoDB install.
- Added a Jest + supertest + mongodb-memory-server test suite covering auth, RBAC, the mass-assignment fix, and CMS CRUD.
