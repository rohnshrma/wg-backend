/**
 * Hard checks around the AI, in code rather than in the prompt, so a
 * hijacked or confused model still can't break the business rules.
 */

// Latin words need a letter-free left edge: "4 hours 30" is not "rs 30".
const CURRENCY = String.raw`(?:₹|(?<![a-z])(?:rs\.?|inr|rupees?|rupaye|rupay)|रुपये|रुपए|रु\.?)`;
const MONEY_BEFORE = new RegExp(`${CURRENCY}\\s*\\d`, 'i'); // ₹25,000  rs 25000  inr25k
const MONEY_AFTER = new RegExp(`\\d[\\d,.]*\\s*(?:k\\b|lakhs?\\b|lacs?\\b|thousand|hazaa?r|हज़ार|हजार|/-|${CURRENCY})`, 'i'); // 25k 25,000/- 25000 rupees

const normalise = (text: string) => String(text).toLowerCase().replace(/[​-‍⁠﻿]/g, '');

/**
 * True when text states an amount of money (a price, fee, discount or EMI).
 * Used on every AI reply before it is sent. The plain word "fees" is allowed
 * ("the counsellor confirms fees personally"); a number with money is not.
 */
export const mentionsMoney = (text: string): boolean => {
  const t = normalise(text);
  return (
    MONEY_BEFORE.test(t) ||
    MONEY_AFTER.test(t) ||
    /\d+\s*%\s*(?:off|discount|chhoot|छूट)/i.test(t) ||
    /\b(?:emi|instal+ments?|kisht)\b[^.\n]{0,40}\d/i.test(t) ||
    /किस्त[^.\n]{0,40}\d/.test(t)
  );
};

/** Broader check for admin-written FAQ answers: no fee talk at all. */
export const mentionsFees = (text: string): boolean =>
  mentionsMoney(text) ||
  /\b(?:fees?|price[sd]?|pricing|cost(?:s|ing)?|discounts?|emi|instal+ments?|charges?|scholarships?|refunds?)\b|फीस|शुल्क|कीमत|₹/i.test(normalise(text));

/** Promises we must never make (the rule is "100% job assistance", never a guarantee). */
export const promisesJob = (text: string): boolean =>
  // Judge each sentence on its own: "it is not a job guarantee" is the rule, not a promise.
  normalise(text)
    .split(/[.!?\n]+/)
    .some((s) => {
      const negated = /\b(?:not|no|never|nahi|nahin)\b|n't/.test(s);
      const promise =
        /(?:100\s*%|\bguaranteed?)\s+(?:job|placement)s?\b(?!\s+(?:assistance|support|help))/.test(s) ||
        /\b(?:job|placement)s?\s+(?:is\s+|are\s+)?guaranteed\b/.test(s) ||
        /\bassured\s+(?:job|placement)/.test(s);
      const salary = /\b\d+(?:\.\d+)?\s*(?:lpa|lakh per annum|ctc)\b/.test(s);
      return salary || (promise && !negated);
    });

/**
 * A student's message, made safe to wrap in <student_message> tags: they
 * can't close the tag early or open a fake system/tool block.
 */
export const fenceStudentText = (text: string): string =>
  String(text).replace(/</g, '‹').replace(/>/g, '›').slice(0, 2000);

/** WhatsApp's text limit is 4096; a short chat reply never needs more than this. */
export const MAX_REPLY_CHARS = 1200;
export const clampReply = (text: string): string =>
  text.length <= MAX_REPLY_CHARS ? text : `${text.slice(0, MAX_REPLY_CHARS - 1).trimEnd()}…`;

export const SAFE_FALLBACK = 'Thanks! A WebiGeeks counsellor will confirm that and reply here shortly.';
