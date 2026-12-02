import type { TemplateCategory } from '../models/WhatsAppTemplate';

/**
 * The message templates this system uses. Seeded into the WhatsAppTemplate
 * collection (status LOCAL); `sync-templates` then matches them by name +
 * language to what exists at Meta, and `submit-templates` submits only the
 * ones Meta doesn't have yet.
 *
 * The three `enquiry_*` templates were created by hand in WhatsApp Manager
 * and are APPROVED as Utility (2026-12-02). Their names, bodies, variables
 * and buttons here must match Meta exactly: Meta rejects a send whose
 * parameter count differs from the approved template.
 *
 * Why the wording is so plain: Meta's pre-check classed a course picker,
 * "fees" and "Book free demo" as MARKETING. So the template only confirms
 * the enquiry and offers "Get details"; any reply (or that button) opens the
 * 24-hour window, and the course question, timings, fees and demo offer
 * happen there, free-form.
 *
 * Rules for every template here (see the task brief):
 *  - sent only to people who enquired; never cold outreach
 *  - no discounts, no "guaranteed placement", no false urgency
 *  - every enquirer-facing template carries a "Stop messages" button (opt-out)
 *
 * Button texts are matched by the inbound handler (OPT_OUT_BUTTONS), so
 * change them in one place only: here.
 *
 * Day 1/3/7 follow-ups are held until M3; `enquiry_followup` is the only
 * follow-up template for now.
 */
export type TemplateParam = 'name' | 'course' | 'enquiry_date' | 'mobile' | 'received';

export interface TemplateDefinition {
  name: string;
  language: string;
  purpose: string;
  category: TemplateCategory;
  body: string;
  bodyExample: string[];
  buttons: string[];
  /** What each {{n}} holds, in order. Drives the chat view's template form. */
  params: TemplateParam[];
  /** Staff-only templates (alerts) never appear in the chat view's picker. */
  internal?: boolean;
}

export const GET_DETAILS_BUTTON = 'Get details';
export const STOP_MESSAGES_BUTTON = 'Stop messages';

/** Template buttons that mean "opt me out" (DND). */
export const OPT_OUT_BUTTONS = [STOP_MESSAGES_BUTTON, 'Not interested'];

const ENQUIRER_BUTTONS = [GET_DETAILS_BUTTON, STOP_MESSAGES_BUTTON];

export const TEMPLATE_DEFINITIONS: TemplateDefinition[] = [
  {
    name: 'enquiry_received',
    language: 'en',
    purpose: 'First reply to a Justdial enquiry when the course/category is unknown. {{1}} name, {{2}} enquiry date.',
    category: 'UTILITY',
    body: 'Hi {{1}}, your enquiry made on {{2}} via Justdial has been received. Reply to this message or tap below to receive the details you requested.',
    bodyExample: ['Rahul', '2 Dec 2026'],
    buttons: ENQUIRER_BUTTONS,
    params: ['name', 'enquiry_date'],
  },
  {
    name: 'enquiry_received_course',
    language: 'en',
    purpose: 'First reply to a Justdial enquiry when the course is known. {{1}} name, {{2}} course, {{3}} enquiry date.',
    category: 'UTILITY',
    body: 'Hi {{1}}, your enquiry about {{2}} made on {{3}} via Justdial has been received. Reply to this message or tap below to receive the details you requested.',
    bodyExample: ['Rahul', 'Data Analytics', '2 Dec 2026'],
    buttons: ENQUIRER_BUTTONS,
    params: ['name', 'course', 'enquiry_date'],
  },
  {
    name: 'enquiry_followup',
    language: 'en',
    purpose: 'Follow-up on a Justdial enquiry with no reply (scheduling arrives in M3). {{1}} name, {{2}} enquiry date.',
    category: 'UTILITY',
    body: 'Hi {{1}}, this is a follow-up on your enquiry made on {{2}} via Justdial. The details you requested are ready. Reply to this message or tap below to receive them.',
    bodyExample: ['Rahul', '2 Dec 2026'],
    buttons: ENQUIRER_BUTTONS,
    params: ['name', 'enquiry_date'],
  },
  {
    name: 'website_enquiry_generic',
    language: 'en',
    purpose: 'First reply to a website enquiry. {{1}} name, {{2}} enquiry date.',
    category: 'UTILITY',
    body: 'Hi {{1}}, your enquiry made on {{2}} via our website has been received. Reply to this message or tap below to receive the details you requested.',
    bodyExample: ['Rahul', '2 Dec 2026'],
    buttons: ENQUIRER_BUTTONS,
    params: ['name', 'enquiry_date'],
  },
  {
    // To staff, not enquirers. A template (not free-form) because staff
    // phones are almost never inside a 24-hour window with our number.
    name: 'staff_new_enquiry_alert',
    language: 'en',
    purpose: 'Alert to the staff alert numbers when a new enquiry arrives, or a Justdial email has no matching SMS. {{1}} name, {{2}} mobile, {{3}} course, {{4}} channel + time.',
    category: 'UTILITY',
    body: 'New enquiry: {{1}}, {{2}}, course {{3}}, received {{4}}. Open the CRM to respond.',
    bodyExample: ['Rahul Sharma', '9812345678', 'Data Analytics', 'via Justdial, 2 Dec 2026 7:42 pm'],
    buttons: [],
    params: ['name', 'mobile', 'course', 'received'],
    internal: true,
  },
];
