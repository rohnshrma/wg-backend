import axios from 'axios';
import { openAsBlob } from 'fs';
import { open } from 'fs/promises';
import type { Readable } from 'stream';
import { getWhatsAppRuntime } from '../config/whatsapp';
import { isRecipientMuted } from '../utils/doNotDisturb';
import { BadGatewayError, BadRequestError, NotFoundError } from '../utils/apiError';
import { canSendFreeform, formatPhone, sendFreeformMessage, WhatsAppSendMeta, WhatsAppSendResult } from './whatsappService';

/**
 * Photos and files in the staff chat. Files are uploaded straight to Meta and
 * referenced by media ID, so nothing an enquirer or counsellor sends ever
 * sits behind a public URL. Meta only keeps media for a limited time.
 */

const MB = 1024 * 1024;
// WhatsApp Cloud API limits: image 5 MB, video 16 MB, document 100 MB.
export const MAX_ATTACHMENT_BYTES = 100 * MB;
const HEAD_BYTES = 4096; // enough to recognise every type below

type MediaKind = 'image' | 'video' | 'document';
type Signature = (b: Buffer) => boolean;

const startsWith = (...bytes: number[]): Signature => (b) => bytes.every((v, i) => b[i] === v);
const isZip = startsWith(0x50, 0x4b, 0x03, 0x04); // docx / xlsx / pptx
const isOle = startsWith(0xd0, 0xcf, 0x11, 0xe0); // doc / xls / ppt
const OOXML = 'application/vnd.openxmlformats-officedocument';

// What WhatsApp accepts. The type comes from the extension and is confirmed
// against the file's own bytes, never from the browser's claimed type.
const TYPES: Record<string, { mime: string; kind: MediaKind; maxMb: number; ok: Signature }> = {
  jpg: { mime: 'image/jpeg', kind: 'image', maxMb: 5, ok: startsWith(0xff, 0xd8, 0xff) },
  jpeg: { mime: 'image/jpeg', kind: 'image', maxMb: 5, ok: startsWith(0xff, 0xd8, 0xff) },
  png: { mime: 'image/png', kind: 'image', maxMb: 5, ok: startsWith(0x89, 0x50, 0x4e, 0x47) },
  mp4: { mime: 'video/mp4', kind: 'video', maxMb: 16, ok: (b) => b.toString('latin1', 4, 8) === 'ftyp' },
  pdf: { mime: 'application/pdf', kind: 'document', maxMb: 100, ok: (b) => b.toString('latin1', 0, 5) === '%PDF-' },
  docx: { mime: `${OOXML}.wordprocessingml.document`, kind: 'document', maxMb: 100, ok: isZip },
  xlsx: { mime: `${OOXML}.spreadsheetml.sheet`, kind: 'document', maxMb: 100, ok: isZip },
  pptx: { mime: `${OOXML}.presentationml.presentation`, kind: 'document', maxMb: 100, ok: isZip },
  doc: { mime: 'application/msword', kind: 'document', maxMb: 100, ok: isOle },
  xls: { mime: 'application/vnd.ms-excel', kind: 'document', maxMb: 100, ok: isOle },
  ppt: { mime: 'application/vnd.ms-powerpoint', kind: 'document', maxMb: 100, ok: isOle },
  txt: { mime: 'text/plain', kind: 'document', maxMb: 100, ok: (b) => !b.includes(0) },
};

/** `head` is the start of the file; the whole file is never read into memory. */
export const inspectAttachment = (originalName: string, head: Buffer, size: number) => {
  const filename =
    String(originalName || '')
      .replace(/^.*[\\/]/, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '')
      .trim()
      .slice(-120) || 'file';
  const type = TYPES[(filename.split('.').pop() || '').toLowerCase()];
  if (!type) throw new BadRequestError('This file type can’t be sent. Use a photo (JPG/PNG), PDF, Word, Excel, PowerPoint, text or MP4 file.');
  if (!size) throw new BadRequestError('The file is empty.');
  if (!type.ok(head)) throw new BadRequestError('The file’s contents don’t match its name. It may be damaged or renamed.');
  if (size > type.maxMb * MB) {
    throw new BadRequestError(`Too large: the limit is ${type.maxMb} MB for this kind of file.`);
  }
  return { filename, mimeType: type.mime, kind: type.kind };
};

const readHead = async (path: string): Promise<Buffer> => {
  const handle = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
};

/**
 * Every reason not to send (DND, window, switch, setup) is checked before the
 * file leaves our server; sendFreeformMessage then enforces them all again.
 */
export const sendAttachment = async (
  to: string,
  file: { originalName: string; path: string; size: number },
  caption: string,
  meta: WhatsAppSendMeta
): Promise<WhatsAppSendResult> => {
  const { filename, mimeType, kind } = inspectAttachment(file.originalName, await readHead(file.path), file.size);
  const waTo = formatPhone(to);
  if (await isRecipientMuted('whatsapp', waTo)) return { ok: false, reason: 'dnd' };
  const runtime = await getWhatsAppRuntime();
  if (!runtime.enabled) return { ok: false, reason: 'disabled' };
  if (!runtime.configured) return { ok: false, reason: 'not_configured' };
  if (!(await canSendFreeform(waTo))) return { ok: false, reason: 'outside_window' };

  let mediaId: string | undefined;
  try {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', await openAsBlob(file.path, { type: mimeType }), filename); // streamed from disk
    const { data } = await axios.post(`${runtime.graphBase}/${runtime.phoneNumberId}/media`, form, {
      headers: { Authorization: `Bearer ${runtime.accessToken}` },
      timeout: 180000,
      maxBodyLength: Infinity,
      maxRedirects: 0, // with redirects allowed, the whole body is kept in memory
    });
    mediaId = data?.id;
  } catch (error: any) {
    const detail = error.response?.data?.error?.message || error.message;
    console.error('[whatsapp] media upload failed:', detail);
    return { ok: false, reason: 'api_error', error: `file upload failed: ${detail}` };
  }
  if (!mediaId) return { ok: false, reason: 'api_error', error: 'file upload returned no ID' };

  return sendFreeformMessage(
    waTo,
    {
      type: kind,
      [kind]: { id: mediaId, ...(caption ? { caption } : {}), ...(kind === 'document' ? { filename } : {}) },
    },
    { ...meta, media: { id: mediaId, mimeType, filename, caption: caption || undefined } }
  );
};

/** Media on an inbound message, for MessageLog. Untrusted: stored as plain data. */
export const inboundMedia = (msg: any) => {
  if (!['image', 'video', 'document', 'audio', 'sticker'].includes(msg?.type)) return undefined;
  const m = msg[msg.type];
  if (!/^\d{1,40}$/.test(String(m?.id || ''))) return undefined;
  return {
    id: String(m.id),
    mimeType: String(m.mime_type || '').split(';')[0].trim().toLowerCase().slice(0, 100),
    filename: m.filename ? String(m.filename).slice(0, 200) : undefined,
    caption: m.caption ? String(m.caption).slice(0, 1024) : undefined,
  };
};

// Only these open in the browser; anything else (HTML, SVG, …) downloads, so
// a file a stranger sent can never run as a page on our own domain.
const INLINE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'video/mp4', 'video/3gpp', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr']);

export const mediaResponseHeaders = (mimeType: string, filename?: string): Record<string, string> => {
  const inline = INLINE.has(mimeType);
  // Lone surrogates would make encodeURIComponent throw.
  const name = encodeURIComponent((filename || 'whatsapp-file').replace(/[\ud800-\udfff]/g, '_'));
  return {
    'Content-Type': inline ? mimeType : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400',
  };
};

const isMetaHost = (url: string): boolean => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/.test(u.hostname);
  } catch {
    return false;
  }
};

/** Streams a media file from Meta. The token only ever goes to Meta's hosts. */
export const openMedia = async (mediaId: string): Promise<Readable> => {
  const runtime = await getWhatsAppRuntime();
  const headers = { Authorization: `Bearer ${runtime.accessToken}` };
  let url: string;
  try {
    const { data } = await axios.get(`${runtime.graphBase}/${mediaId}`, { headers, timeout: 15000 });
    url = String(data?.url || '');
  } catch (error: any) {
    if (error.response?.status === 400 || error.response?.status === 404) {
      throw new NotFoundError('This file is no longer available. WhatsApp only keeps files for a limited time.');
    }
    throw new BadGatewayError('Could not get the file from WhatsApp. Try again.');
  }
  if (!isMetaHost(url)) throw new BadGatewayError('WhatsApp returned an unexpected file address.');
  try {
    const { data } = await axios.get(url, { headers, timeout: 60000, responseType: 'stream' });
    return data as Readable;
  } catch {
    throw new BadGatewayError('Could not download the file from WhatsApp. Try again.');
  }
};
