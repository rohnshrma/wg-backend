import type { TemplateCategory } from '../models/WhatsAppTemplate';

/**
 * The message templates this system needs. Seeded into the WhatsAppTemplate
 * collection (status LOCAL), then submitted to Meta from the admin API or
 * the setup script. Meta reviews each one and may change the category.
 *
 * Rules for every template here (see the task brief):
 *  - sent only to people who enquired; never cold outreach
 *  - no discounts, no "guaranteed placement", no false urgency
 *  - every follow-up carries a "Not interested" button (opt-out)
 *
 * Category note: the enquiry replies are requested as UTILITY because each
 * one answers a specific enquiry the person just made. The day 1/3/7
 * follow-ups are re-engagement, which Meta classifies as MARKETING, so they
 * are requested that way up front instead of risking a rejection.
 *
 * Button texts are matched by the inbound handler (see OPT_OUT_BUTTONS and
 * the M2/M3 course routing), so change them in one place only: here.
 */
export interface TemplateDefinition {
  name: string;
  language: string;
  purpose: string;
  category: TemplateCategory;
  body: string;
  bodyExample: string[];
  buttons: string[];
}

export const NOT_INTERESTED_BUTTON = 'Not interested';

export const COURSE_CHOICE_BUTTONS = [
  'Data Analytics',
  'Full Stack / MERN',
  'Python',
  'Excel / Power BI',
  'AI / Other',
  NOT_INTERESTED_BUTTON,
];

export const TEMPLATE_DEFINITIONS: TemplateDefinition[] = [
  {
    name: 'course_enquiry_generic',
    language: 'en',
    purpose: 'First reply to a Justdial enquiry from a generic category (course unknown).',
    category: 'UTILITY',
    body: 'Hi {{1}}, this is Webigeeks, Sector 14 Gurugram. You enquired on Justdial for {{2}}. Which course are you interested in?',
    bodyExample: ['Rahul', 'Computer Training Institutes'],
    buttons: COURSE_CHOICE_BUTTONS,
  },
  {
    name: 'course_enquiry_specific',
    language: 'en',
    purpose: 'First reply when the enquiry already names a course (Justdial course category, or website form).',
    category: 'UTILITY',
    body: 'Hi {{1}}, this is Webigeeks, Sector 14 Gurugram. You enquired about {{2}}. Want our batch timings and fees?',
    bodyExample: ['Rahul', 'Data Analytics'],
    buttons: ['Yes, send details', 'Book free demo', 'Different course'],
  },
  {
    name: 'website_enquiry_generic',
    language: 'en',
    purpose: 'First reply to a website enquiry where the course is unclear.',
    category: 'UTILITY',
    body: 'Hi {{1}}, this is Webigeeks, Sector 14 Gurugram. You enquired on our website. Which course are you interested in?',
    bodyExample: ['Rahul'],
    buttons: COURSE_CHOICE_BUTTONS,
  },
  {
    // To staff, not enquirers. A template (not free-form) because staff
    // phones are almost never inside a 24-hour window with our number.
    name: 'staff_new_enquiry_alert',
    language: 'en',
    purpose: 'Alert to staff alert numbers when a new enquiry arrives, or a Justdial email has no matching SMS.',
    category: 'UTILITY',
    body: 'New enquiry alert: {{1}}, interested in {{2}}, came in via {{3}}. Mobile: {{4}}. Please follow up from the Webigeeks CRM.',
    bodyExample: ['Rahul Sharma', 'Data Analytics', 'Justdial', '9812345678'],
    buttons: [],
  },
  {
    name: 'enquiry_followup_day1',
    language: 'en',
    purpose: 'Follow-up 1 day after the first message, if there has been no reply.',
    category: 'MARKETING',
    body: 'Hi {{1}}, Webigeeks here, following up on your enquiry about {{2}}. Would you like the batch timings, or a free demo class first?',
    bodyExample: ['Rahul', 'Data Analytics'],
    buttons: ['Send details', 'Book free demo', NOT_INTERESTED_BUTTON],
  },
  {
    name: 'enquiry_followup_day3',
    language: 'en',
    purpose: 'Follow-up 3 days after the first message, if there has been no reply.',
    category: 'MARKETING',
    body: 'Hi {{1}}, if you are still exploring {{2}}, you can attend a free demo class at Webigeeks, Sector 14 Gurugram, before deciding anything. Shall we book one for you?',
    bodyExample: ['Rahul', 'Data Analytics'],
    buttons: ['Book free demo', 'Send details', NOT_INTERESTED_BUTTON],
  },
  {
    name: 'enquiry_followup_day7',
    language: 'en',
    purpose: 'Last follow-up, 7 days after the first message. No further automatic messages after this.',
    category: 'MARKETING',
    body: 'Hi {{1}}, this is our last check-in about {{2}}. If you want details or a free demo later, just reply here any time. Thank you, Webigeeks.',
    bodyExample: ['Rahul', 'Data Analytics'],
    buttons: ['Book free demo', NOT_INTERESTED_BUTTON],
  },
];
