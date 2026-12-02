import type { IParsedLead } from '../models/InboundLead';

/**
 * Parsers for Justdial's lead SMS and instant emails.
 *
 * ⚠️  DELIBERATELY NOT WRITTEN YET. The brief is explicit: never guess the
 * format, wait for real samples. Until they exist, both return a parse
 * failure, which the intake handles safely: the raw message is stored and
 * admins are alerted with its text, so a person can act on every lead.
 *
 * When samples arrive:
 *  1. put them (masked if needed) in tests/fixtures/justdial/
 *  2. write the parsing below against them
 *  3. add one test per sample in tests/justdialParsers.test.ts
 *
 * Contract: return ok only when you're sure. For SMS, `name` and a valid
 * 10-digit `mobile` are required. A wrong number is worse than a parse
 * failure, because the failure reaches a human and a wrong number messages
 * a stranger. For email, `name` is required (there's no mobile).
 */
export type ParseResult = { ok: true; lead: IParsedLead } | { ok: false; error: string };

export const PARSER_PENDING = 'Parser not written yet: waiting for real Justdial samples';

export const parseJustdialSms = (_text: string): ParseResult => ({ ok: false, error: PARSER_PENDING });

export const parseJustdialEmail = (_email: { subject: string; text: string }): ParseResult => ({
  ok: false,
  error: PARSER_PENDING,
});
