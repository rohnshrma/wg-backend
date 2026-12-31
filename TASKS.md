# TASKS — next session

## 000000. Edit joining dates and instalment due dates (2026-12-31) — merged and live 2026-12-31
Backend PR #15 (`main` `a2ef379`, Render deploy `dep-dcqvhb5bedkc7388b2o0` live 06:41 UTC) and frontend PR #15 (`main` `b90a02b`, Vercel production OK), merged 2026-12-31, backend first. Smoke test: `PATCH /api/payments/installments/:id/due-date` returns 401 without login; a made-up route returns 404. See `ROADMAP.md` "Edit joining dates and instalment due dates (2026-12-31)".
- [x] Backend: admin-only `PATCH /api/payments/installments/:id/due-date` `{dueDate: "YYYY-MM-DD"}` (zod `installmentDueDateSchema`). Paid instalments get a 400; status follows the new date (past = overdue, else pending); `reminderSent`/`reminderSentAt` reset so the reminders job treats it as a fresh date. DND/muted students still skipped.
- [x] Joining date: already admin-editable through `PUT /students/:id`; now covered by tests (incl. an approved, locked student can't change it).
- [x] Backend tests: new `tests/editDates.test.ts` (7); payment and student suites 42/42.
- [x] Frontend: new `src/components/admin/EditableDate.tsx` (pencil, date picker, save/cancel). Used for Joining Date on Admin > Students > a student, and each unpaid instalment's due date in the Installments window (paid ones fixed). New `src/__tests__/edit-dates.test.tsx` (5); tsc clean, no new lint errors; checked in headless Edge against the local demo backend.
- [x] Decided: no AutoPay restriction. Rohan isn't using Razorpay/AutoPay right now; students pay him directly.
- [x] Pushed both branches; backend PR #15 and frontend PR #15 opened and merged (2026-12-31).
- [x] Frontend branch merged current `main` before merging; only conflict was `CHANGELOG.md`, both entries kept.
- [x] Full vitest on the merged frontend: 104/104 run serially. In parallel `whatsapp-chat.test.tsx` sometimes times out on this low-RAM machine; 18/18 on its own.
- [x] Deployed backend first, then frontend.
- [ ] Rohan: change a joining date and an instalment due date on a real student on the live admin; check the next reminder run uses the new date.
- [ ] If AutoPay comes back: decide whether a due date tied to a Razorpay mandate may be edited.

## 00000. Course curriculum from PDF (2026-12-26) — merged and live 2026-12-31
Frontend only: PR #14 (`feat/curriculum-pdf-import`, `main` `5c595a7`), merged 2026-12-31; live in the same Vercel production deploy as `b90a02b`. No backend change.
- [x] "Read from PDF" button in the Admin > Courses Curriculum box; pdf.js (`pdfjs-dist` 4.10.38) reads it in the browser, nothing uploaded; Undo; Save as before so the topic checklist uses the new list.
- [x] `src/lib/curriculumPdf.ts` layout-based reader (topics from the heading size that leads into body text; bigger headings end the curriculum; two-column bullets; wrapped bullets rejoined; single-size fallback to outline rules; scanned-PDF message). New `src/types/pdfjs-worker.d.ts`; `CourseForm.tsx` changed.
- [x] Tests: `curriculum-pdf.test.ts` on real PDFs (Data Analytics 10 topics / 69 subtopics; MERN 13 topics), `course-form-pdf.test.tsx` (3). vitest 99/99 on the branch, tsc clean; checked in headless Edge against the local demo backend.
- [x] Pushed, PR #14 opened and merged (2026-12-31).
- [ ] Rohan: try "Read from PDF" on each course's real PDF in production; check the outline and save.

## 0000. Topic checklist: admin marks topics done (2026-12-22) — merged 2026-12-26 (backend PR #14 `f179ed2`, frontend PR #13 `e8e28a2`)

Built on branch `feat/admin-marks-checklist` in both `_wt` worktrees. Rohan asked that he (the admin) marks topics complete, not the student. See `ROADMAP.md` "Topic checklist: admin marks topics done (2026-12-22)".

- [x] Backend `8363d17`: admin `PATCH /api/students/:id/checklist`; `PATCH /api/students/me/checklist` removed; `GET /me/checklist` read-only. 8 tests in `topicChecklist.test.ts`; suite 372/372 (`blog.test.ts` timed out once under load, 44/44 alone).
- [x] Frontend `6d3b350`: admin student page has checkboxes; My Course shows read-only "Your progress"; CourseForm help text. vitest 92/92.
- [x] Pushed, PRs opened and merged 2026-12-26, backend PR #14 first, then frontend PR #13.
- [ ] After deploy: tick a subtopic as admin on the live site; check the student sees it read-only.

## 000. Student topic checklist (2026-12-21) — merged and live 2026-12-22

Backend PR #12 (`main` `a69a936`, Render live 06:42 UTC, 373/373 serially before merge) and frontend PR #11 (`main` `9411680`, Vercel production OK), merged 2026-12-22. `/api/students/me/checklist` returns 401 without login (route live). See `ROADMAP.md` "Student topic checklist (2026-12-21)". The live version lets students tick; being changed so the admin ticks (section 0000).

- [x] Backend: `Student.completedTopics`, `GET/PATCH /api/students/me/checklist`, admin `GET /api/students/:id/checklist`, 9 tests (`feat/topic-checklist`, `45e3617`). Student PATCH replaced by admin PATCH in `8363d17`.
- [x] Frontend: `TopicChecklist` on My Course and on the admin student page; Curriculum outline box in CourseForm; 8 tests (`feat/topic-checklist`, `da624f7`).
- [x] Checked end to end locally (in-memory DB): ticks survive reload and an admin curriculum re-save.
- [ ] Rohan sends the curriculum file for each course; Claude converts it to the outline format; paste into Admin > Courses > edit.
- [x] Merged backend first, then frontend; both live (2026-12-22).
- [ ] Investigate Vercel preview builds failing on every wg-frontend PR (#4 to #11) while production succeeds (likely Preview env missing `BACKEND_URL` / prerender data).
- [ ] Check one public course page after the first curriculum paste.

## 00. Data Analytics page on webigeeks.com (2026-12-20) — merged and live

Backend PR #11 (`main` `28a4d00`, Render live) and frontend PR #10 (`main` `1fe664c`, Vercel production OK, checked live), merged 2026-12-20. See `ROADMAP.md` "Data Analytics page moved from webigeeks.in to webigeeks.com (2026-12-20)".

- [x] Backend: `data_analytics_page` lead source, 2 tests (`feat/lead-source-data-analytics`, `a54d787`). 364/364.
- [x] Frontend: .in page copied to `/data-analytics-course-gurugram`, fees card, JSON-LD, 301s, `coursePath()`, .in noindex (`seo/da-page-from-in`, `ef28284`). 84/84, build passes.
- [x] Merged backend first, then frontend; both live (2026-12-20).
- [ ] Rohan to decide the site WhatsApp number in `src/config/site.ts` (current number differs from the one he expected). Not changed.
- [ ] Test a form on the live page (lead shows "Data Analytics Page"); check both 301s; check `X-Robots-Tag: noindex` on webigeeks.in; request indexing in Search Console.
- [ ] Decide whether Google Ads should land on webigeeks.in or the new .com page.

## 0. WhatsApp + AI admissions desk (started 2026-12-01) — CURRENT PRIORITY

Built in the `_wt/backend` + `_wt/frontend` worktrees. M1, M2 and attachments **merged, deployed and switched on** (2026-12-03). Every push or merge to `main` needs his explicit OK. `_wt/backend` and `_wt/frontend` are on `main` (up to date with `origin/main`) as of 2026-12-31. Runbooks: `docs/WHATSAPP_SETUP.md`, `docs/LEAD_CAPTURE_SETUP.md`. See `ROADMAP.md` "M3 AI agent, pen test, M4 analytics (2026-12-08)".

**2026-12-09 — phone notifications (backend PR #9, frontend PR #8, merged and live 2026-12-09):**
- [ ] Live Chrome test: Rohan clicks Allow on "Get notified of new messages", then "Send a test".
- [ ] Real phone check on Android and iPhone (iPhone: Add to Home screen first, iOS 16.4+); send a WhatsApp to the desk and tap the notification.
- [ ] `leadCapture` test has a timing flake in the full suite (passes alone).

**2026-12-09 — website WhatsApp to the desk (frontend PR #7, merged and live, `main` `94bb5bc`):**
- [ ] Submit a website form on a phone, tap "Continue on WhatsApp", check the chat lands on the enquiry and a free reply works.
- [ ] Later (Rohan said leave it): dedicated Meta template for curriculum downloads; record which website form a lead came from.

**Before switching the AI on:**
- [ ] `ANTHROPIC_API_KEY` in Render
- [ ] Try the real model on a test chat (only scripted Claude has been tested)
- [ ] Add FAQ answers and demo slots on `/admin/ai`
- [ ] Keep Render at one instance (per-chat lock is in memory), or move the lock to MongoDB first

**Waiting on Rohan (blocks M2 parsers and M3 content):**
- [ ] 5–10 real Justdial lead SMS, with the sender ID (mask digits if you like, keep the exact layout)
- [ ] 3–5 Justdial instant emails ("Show original" text or `.eml`), ideally one matching an SMS
- [ ] Name of the SMS-forwarder app; `SMS_FORWARDER_TOKEN` in Render; `justdial-senders <ID>` (LEAD_CAPTURE_SETUP A1–A4)
- [ ] Gmail API: Cloud project, consent screen **published to production**, OAuth client, refresh token → `GMAIL_*` in Render (B1–B4)
- [ ] FAQ answers: batch timings, address + directions, certificates (no fees or EMI: the counsellor handles those)
- [ ] Demo slot schedule (Saturday and Sunday all day is known; times, seats per slot, who runs each)

**Engineering:**
- [ ] Write `parseJustdialSms` / `parseJustdialEmail` against the samples + one test per sample (`tests/fixtures/justdial/`)
- [ ] Check on a real phone: open a chat from the notification, reply, send a template, toggle takeover, attachments
- [ ] Check `trust proxy` (all visitors may share one rate-limit bucket behind Render/Vercel)
- [ ] M3: demo reminders (day before / 2 h before)
- [ ] M4: FAQ inline edit, templates status page, "send intro" button, inbound-leads review page
- [x] Backend PRs #7, #8 and frontend PR #6 merged and live (2026-12-08); AI still off
- [x] Phone notifications (Web Push) for every inbound WhatsApp message: backend 8 tests, frontend 5 tests (2026-12-09, backend PR #9 + frontend PR #8, merged and live)
- [x] Website WhatsApp to the desk + "Continue on WhatsApp", 7 new tests (2026-12-09, frontend PR #7, merged and live)
- [x] Coexistence checked: desk number is API-only, coexistence only moves app numbers to the API via a partner; not pursued (2026-12-09)
- [x] M3 agent with 7 tools, FAQ store, demo booking, handoff, day 1/3/7 follow-ups, spend cap, kill switch (2026-12-08, PR #7)
- [x] Pen test: 53 attack tests, 22 holes fixed, reply guard for money and job promises (2026-12-08, `4c8232e`)
- [x] Response analytics API (2026-12-08, PR #8); AI Desk page and hand-back banner (2026-12-08, frontend PR #6)
- [x] M5 doc-keeper in the workspace `.claude/` (2026-12-08, not in git)
- [x] Basic WhatsApp chat view (read, reply, templates, unread, takeover), moved into M2 (2026-12-02)
- [x] M1 and M2 merged and live; Meta app, webhook and templates done (2026-12-03)

**Milestones:** M1 ✅ live · M2 ✅ live except the parsers; website-to-desk fix live (frontend PR #7) · M3 live, AI off · M4 part built, live; phone notifications live (PRs #9/#8) · M5 ✅ (workspace `.claude/`)


> Open work as of end of **2026-08-26 night → 2026-08-27** session. Full context for
> everything here lives in `ROADMAP.md` under "Ads LP shipped to production, and the
> three regressions that surfaced after". Read that section first — it explains *why*
> each of these is worded the way it is.
>
> State at handoff: `wg-frontend` `main` is at `770242b`, pushed and live on Vercel.
> 48/48 tests green, `tsc`/eslint/build clean. Nothing is half-finished — every item
> below is new work, not a resumption.

---

## 1. Accessibility

Lighthouse's two findings are **done** (`770242b`, deployed) — Accessibility **95 → 100**,
no remaining failed audits. Kept here only so nobody re-does them:

- [x] Footer disclaimer contrast — `text-white/30` composited to `#575D6A` on `#0F172A` = 2.70:1. Now `/50` = 5.23:1.
- [x] Hero form heading — `<h3>` directly after the `<h1>` → `<h2>`. The success-state heading ("You're in!") had the identical problem and was fixed with it; Lighthouse only saw the form one because it never submits the form. Live sequence is `h1 → h2 → h2 → h2 → h3`, zero skips.

### [ ] Open: does anything fail contrast **over the hero/CTA gradient**?

Lighthouse cannot evaluate contrast over a gradient, so it silently skips these — its 100
score does **not** mean they pass. Found while fixing the above and deliberately not acted on.

`gradient-hero` is `linear-gradient(135deg, #0F172A 0%, #0B395C 40%, #1672B8 100%)`.
Composited white text against each stop:

| class | over `#0F172A` | over `#0B395C` | over `#1672B8` |
|---|---|---|---|
| `text-white/40` (closing-CTA caption, `DataAnalyticsContent.tsx` ~line 772) | 3.81 | 3.23 | **2.04** |
| `text-white/65` (hero subhead — long-standing) | — | — | **3.08** |
| `text-white/70` (hero body copy — long-standing) | — | — | **3.33** |

**Why this is not a straightforward "bump the opacity" fix, and why I left it:**

1. The table is a *worst case*. It assumes the text sits over the gradient's lightest
   corner. At `135deg` the light end is bottom-right, and the CTA caption is centred — so
   the real background behind it may be much darker than `#1672B8`.
2. The same math condemns the hero's existing `/65` and `/70` body copy, which plainly
   reads fine on screen. **A model that flags text you can see is perfectly legible is a
   model that is wrong, not a bug list.**
3. Raising opacity makes it **worse** at the light end, not better — white on medium blue
   converges. Nothing below `/95` passes over `#1672B8`. So the instinctive fix is
   backwards, and shipping it would make the page uglier for no gain.

**Do this instead:** sample the *actual rendered pixel* behind each element rather than
modelling gradient stops — screenshot the deployed page, read the RGB directly under the
text at a few viewport widths, and compute the ratio against that. Only then decide whether
anything genuinely fails. If something does, the fix is likely a local scrim/darker overlay
behind that text, not a global opacity change.

Verify any a11y change by re-running Lighthouse locally (see §5).

---

## 2. Broken link in blog content — **not a code fix**

- [ ] `/mern-stack-course-gurugram` returns **404**. Linked from the blog post
      `job-finding-strategies-that-actually-work-in-2026-the-psychology-and-the-smart-play-2`.
      The real route is `/mern-course-gurugram`, and the same post already links that correctly elsewhere.

The bad string appears **nowhere in `src/`** — it lives in the post body in the database.
Fix it in `/admin/blogs`, not in a commit. Doing it through the backend API instead means a
**write to production content**, so get explicit sign-off first.

This was the only 404 on the site: all 34 sitemap URLs and all 49 internal links found
across them were re-checked, and everything else is 200.

---

## 3. Third-party JavaScript / interactivity — **the big one, and it is not free**

Both audits independently point here: Ubersuggest mobile Interactivity **4576ms (POOR)**,
Lighthouse simulated TTI **6.2s**, TBT 250ms.

Cause is **353KB of Google tag JS, 201KB of it unused**:

| script | unused |
|---|---|
| `gtag/js?id=G-VJ4VWYYLQN` (GA4) | 172KB |
| `gtag/js?id=AW-16786302575` (Google Ads) | 181KB |

For scale, the largest first-party chunk is 72KB.

**Do not just defer both tags and call it a win.** The Ads tag fires the "Contact"
conversion (`reportContactConversion()` in `submitLead.ts`). Delaying it risks losing
conversion signal on fast bouncers, and on a paid page a lost conversion costs more than a
Lighthouse point. This is a trade, not an optimisation.

Suggested order:
- [ ] Measure first — how much of the 4576ms is actually the tags vs. Next hydration? Don't assume.
- [ ] Consider loading GA4 with a lower priority than the Ads tag, since only one of them affects revenue measurement.
- [ ] Whatever changes, **re-verify a real conversion fires afterwards** (submit a lead, confirm the `gtag('event','conversion')` call goes out) before shipping.

---

## 4. Decisions still waiting on the business, not on code

- [ ] **Does the hero scrubber earn its place on mobile?** It sits ~1.6 viewports down,
      below both the lead form and the CTA. The discovery hint now works (fires on reveal,
      not on mount), so it is no longer broken — the question is whether it's worth 188px
      of vertical space there. Answer with scroll-depth data, not taste. Cheap alternative
      if the answer is no: `hidden sm:block` on the panel.
- [ ] **`₹19,999` is now in structured data** (`page.tsx`, the Course `offers`). If the
      banner price changes, that must change with it — mismatched offer data is a
      structured-data violation, not cosmetic drift.
- [ ] **Vercel Preview deploys are failing** (`Error`, ~43s builds). Production is
      unaffected. Likely the deliberate `BACKEND_URL` change — Preview has no such env var,
      which was the accepted trade in the 2026-08-17 entry. Worth confirming that's all it
      is rather than assuming; if Preview should work, set `BACKEND_URL` for that environment.

---

## 5. Verification recipes (so the next session doesn't rediscover them)

**Lighthouse locally** — PSI's anonymous API quota and SEOptimer's free daily cap are both
easy to exhaust; this has neither limit:

```
npx --yes lighthouse@12 https://webigeeks.in/ \
  --only-categories=performance,seo,accessibility,best-practices \
  --form-factor=mobile --screenEmulation.mobile \
  --output=json --output-path=./lh.json \
  --chrome-flags="--headless=new --no-sandbox --disable-gpu" --quiet
```

Then read **both** `largestContentfulPaint` and `observedLargestContentfulPaint` from the
`metrics` audit. Lighthouse defaults to simulated throttling, so the headline LCP is a
model of slow 4G, not what happened. Panicking at the simulated number without checking the
observed one wastes time.

**Browser checks:** assert `document.hidden === false` *inside* the measurement before
trusting any browser-derived number. An occluded tab doesn't just animate slowly — React
never finishes hydrating, so pages sit on `app/loading.tsx`, elements measure 0×0, and CLS
reads a meaningless 0. This cost ~40 minutes to diagnose once already; see the
occluded-tab bullet in `ROADMAP.md`'s "Critical context".

**Local lead submissions must go through :3000.** The backend's CORS allowlist is hardcoded
to port 3000 (`backend/src/app.ts`, `allowedOrigins`), so a verification server on any other
port gets `Not allowed by CORS` — a failure with nothing to do with the code under test.

**Before deploying any branch that has been alive more than a day:** `git fetch` and check
the **behind** count, not just ahead. See the near-miss in `ROADMAP.md` — an incoming commit
touching the same file nearly removed the Google Ads conversion tracking silently.
