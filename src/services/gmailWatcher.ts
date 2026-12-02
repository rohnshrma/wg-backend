import axios from 'axios';
import env from '../config/env';
import InboundLead from '../models/InboundLead';
import { htmlToPreview } from '../models/MessageLog';
import IntegrationState from '../models/IntegrationState';
import { ingestJustdialEmail } from './justdialIntake';

/**
 * Polls the Justdial instant-email inbox (every 2 minutes, see jobs/index.ts)
 * through the Gmail REST API with a read-only OAuth refresh token. Never
 * modifies the mailbox: no labels, no mark-as-read. "Already seen" is
 * tracked in our own InboundLead collection instead.
 *
 * Only `from:instantemail@justdial.com` is ever requested, so no other
 * email is read or stored.
 */

export const JUSTDIAL_SENDER = 'instantemail@justdial.com';
const QUERY = `from:${JUSTDIAL_SENDER} newer_than:2d`;
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';

export const isGmailConfigured = () => !!(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN);

let cachedToken: { value: string; expiresAt: number } | null = null;

const getAccessToken = async (): Promise<string> => {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const body = new URLSearchParams({
    client_id: env.GMAIL_CLIENT_ID,
    client_secret: env.GMAIL_CLIENT_SECRET,
    refresh_token: env.GMAIL_REFRESH_TOKEN,
    grant_type: 'refresh_token',
  });
  const { data } = await axios.post('https://oauth2.googleapis.com/token', body.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 10000,
  });
  cachedToken = { value: data.access_token, expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
  return cachedToken.value;
};

const decode = (b64url?: string) => (b64url ? Buffer.from(b64url.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') : '');

/** Plain-text body: prefers text/plain, falls back to stripped text/html. */
export const extractBody = (payload: any): string => {
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (part: any) => {
    if (!part) return;
    if (part.mimeType === 'text/plain' && part.body?.data) plain.push(decode(part.body.data));
    else if (part.mimeType === 'text/html' && part.body?.data) html.push(decode(part.body.data));
    (part.parts || []).forEach(walk);
  };
  walk(payload);
  if (plain.length) return plain.join('\n').trim();
  return htmlToPreview(html.join('\n'));
};

const header = (payload: any, name: string): string =>
  payload?.headers?.find((h: any) => String(h.name).toLowerCase() === name.toLowerCase())?.value || '';

let running = false;

export const pollJustdialEmails = async (): Promise<{ imported: number; skipped: boolean }> => {
  if (!isGmailConfigured()) return { imported: 0, skipped: true };
  if (running) return { imported: 0, skipped: true }; // previous run still going
  running = true;
  let imported = 0;
  try {
    const token = await getAccessToken();
    const auth = { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 };
    const { data } = await axios.get(`${GMAIL}/messages?maxResults=50&q=${encodeURIComponent(QUERY)}`, auth);
    const ids: string[] = (data?.messages || []).map((m: any) => m.id);
    if (ids.length) {
      const seen = new Set(
        (await InboundLead.find({ externalId: { $in: ids.map((id) => `gmail:${id}`) } }).select('externalId')).map((l) =>
          l.externalId.slice('gmail:'.length)
        )
      );
      // Oldest first, so merges see leads in the order they happened.
      for (const id of ids.filter((i) => !seen.has(i)).reverse()) {
        const { data: msg } = await axios.get(`${GMAIL}/messages/${id}?format=full`, auth);
        // Defence in depth: the query already filters on sender.
        if (!header(msg.payload, 'From').toLowerCase().includes(JUSTDIAL_SENDER)) continue;
        await ingestJustdialEmail({
          gmailId: id,
          subject: header(msg.payload, 'Subject'),
          text: extractBody(msg.payload),
          receivedAt: new Date(Number(msg.internalDate) || Date.now()),
        });
        imported += 1;
      }
    }
    await IntegrationState.record('gmail', { lastSuccessAt: new Date(), lastImported: imported, lastError: null });
    return { imported, skipped: false };
  } catch (error: any) {
    const detail = JSON.stringify(error?.response?.data || error?.message).slice(0, 500);
    console.error('[gmail] Justdial poll failed:', detail);
    // A revoked/expired refresh token shows up here (invalid_grant).
    if (error?.response?.data?.error === 'invalid_grant') cachedToken = null;
    await IntegrationState.record('gmail', { lastErrorAt: new Date(), lastError: detail });
    return { imported, skipped: false };
  } finally {
    running = false;
  }
};
