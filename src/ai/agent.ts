import Anthropic from '@anthropic-ai/sdk';
import MessageLog from '../models/MessageLog';
import Enquiry, { IEnquiry } from '../models/Enquiry';
import AiUsage from '../models/AiUsage';
import env from '../config/env';
import { SYSTEM_PROMPT } from './prompt';
import { TOOLS, runTool, ToolContext } from './tools';
import { aiAllowed, recordUsage } from '../services/aiBudget';
import { sendFreeformText } from '../services/whatsappService';
import { clampReply, fenceStudentText, mentionsMoney, promisesJob, SAFE_FALLBACK } from './guard';

const MAX_STEPS = 6; // Claude calls per reply
const MAX_TOOL_CALLS = 8; // tool runs per reply
const MAX_CALLS_PER_HOUR = 30; // Claude calls per chat per hour; above this the chat goes to a person
const MAX_RERUNS = 3; // messages that arrived while a reply was being worked out

let client: Anthropic | null = null;
const anthropic = (): Anthropic =>
  (client ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 30_000, maxRetries: 1 }));

/** Last 20 WhatsApp messages of this enquiry, as alternating user/assistant turns. */
const buildHistory = async (enquiryId: string): Promise<Anthropic.MessageParam[]> => {
  const logs = await MessageLog.find({ enquiryId, channel: 'whatsapp', status: { $in: ['sent', 'received'] } })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();
  const turns: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const log of logs.reverse()) {
    const role = log.direction === 'inbound' ? 'user' : 'assistant';
    const text = role === 'user' ? `<student_message>${fenceStudentText(log.preview)}</student_message>` : log.preview;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.text += `\n${text}`;
    else turns.push({ role, text });
  }
  while (turns.length && turns[0].role !== 'user') turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== 'user') return []; // nothing new from the student
  return turns.map((t) => ({ role: t.role, content: t.text }));
};

/** Every reason the AI must not speak in this chat right now. */
const chatIsClosed = (e: IEnquiry | null): boolean =>
  !e ||
  e.doNotDisturb ||
  Boolean(e.whatsapp?.humanTakeover?.active) ||
  e.stage === 'admitted' ||
  e.stage === 'cancelled';

const handOff = (ctx: ToolContext, reason: string, summary: string) =>
  runTool('handoff_to_human', { reason, summary }, ctx).then(() => {
    ctx.handedOff = true;
  });

/**
 * Works out a reply to the student's latest WhatsApp message.
 * Returns the text to send, or null to stay quiet. The caller sends it
 * through sendFreeformText, so DND, the switch and MessageLog still apply.
 */
export const runAdmissionsAgent = async (enquiryId: string, waId: string): Promise<string | null> => {
  const enquiry = await Enquiry.findById(enquiryId);
  if (chatIsClosed(enquiry) || enquiry!.whatsapp?.aiPaused) return null;
  if (!(await aiAllowed()).ok) return null;

  const ctx: ToolContext = { enquiryId, waId, handedOff: false, brochuresSent: 0 };

  // Someone flooding the chat would burn the monthly budget: hand it to a person.
  const recentCalls = await AiUsage.countDocuments({ enquiryId, createdAt: { $gt: new Date(Date.now() - 3600e3) } });
  if (recentCalls >= MAX_CALLS_PER_HOUR) {
    await handOff(ctx, 'Too many messages in an hour for the AI', `More than ${MAX_CALLS_PER_HOUR} AI calls in the last hour. Please check this chat.`);
    return null; // say nothing: it may be a bot
  }

  const messages = await buildHistory(enquiryId);
  if (!messages.length) return null;
  const model = messages.length > 12 ? env.AI_STRONG_MODEL : env.AI_ROUTINE_MODEL;
  let toolCalls = 0;
  let draft: string | null = null;

  for (let step = 0; step < MAX_STEPS && draft === null; step++) {
    if (step > 0 && !(await aiAllowed()).ok) return null; // cap reached or switched off mid-reply
    let response: Anthropic.Message;
    try {
      response = await anthropic().messages.create({
        model,
        max_tokens: 1024,
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        tools: TOOLS,
        tool_choice: { type: 'auto' },
        messages,
      });
    } catch (error) {
      if (error instanceof Anthropic.APIError) console.error('[ai] Claude API error', error.status, error.message);
      else console.error('[ai] Claude call failed', error);
      return null; // stay quiet: staff still see the chat
    }
    await recordUsage(enquiryId, model, response.usage);

    if (response.stop_reason !== 'tool_use') {
      if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') return null;
      draft = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      break;
    }

    messages.push({ role: 'assistant', content: response.content }); // every block, unchanged
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      if (++toolCalls > MAX_TOOL_CALLS) {
        results.push({ type: 'tool_result', tool_use_id: block.id, content: 'Tool limit reached. Reply to the student now without tools.', is_error: true });
        continue;
      }
      try {
        results.push({ type: 'tool_result', tool_use_id: block.id, content: await runTool(block.name, block.input, ctx) });
      } catch (error) {
        results.push({ type: 'tool_result', tool_use_id: block.id, content: `Tool failed: ${(error as Error).message}`, is_error: true });
      }
    }
    messages.push({ role: 'user', content: results }); // all results in ONE message
  }

  // Anything could have changed while Claude was thinking.
  const now = await Enquiry.findById(enquiryId);
  if (chatIsClosed(now)) return null;
  if (now!.whatsapp?.aiPaused && !ctx.handedOff) return null; // paused by someone else meanwhile

  if (draft === null) {
    // Ran out of steps without an answer: don't leave the student hanging.
    if (!ctx.handedOff) await handOff(ctx, 'The AI could not finish a reply', 'It used every step without answering. Please reply to this chat.');
    return SAFE_FALLBACK;
  }
  if (!draft) return null;

  // Last line of defence: never send a price or a job promise, whatever the model wrote.
  if (mentionsMoney(draft) || promisesJob(draft)) {
    if (!ctx.handedOff) await handOff(ctx, 'AI reply held back: it mentioned money or a job promise', `Held-back draft: ${draft.slice(0, 600)}`);
    return SAFE_FALLBACK;
  }
  return clampReply(draft);
};

// One reply at a time per chat. Messages that arrive while Claude is thinking
// are answered together in one follow-up run, not in parallel.
const inFlight = new Map<string, { again: boolean }>();

export const replyToStudent = async (enquiryId: string, waId: string): Promise<void> => {
  const running = inFlight.get(enquiryId);
  if (running) {
    running.again = true;
    return;
  }
  const state = { again: false };
  inFlight.set(enquiryId, state);
  try {
    let runs = 0;
    do {
      state.again = false;
      const reply = await runAdmissionsAgent(enquiryId, waId);
      if (reply) await sendFreeformText(waId, reply, { enquiryId });
    } while (state.again && ++runs < MAX_RERUNS);
  } finally {
    inFlight.delete(enquiryId);
  }
};

/** For tests: true while a reply is being worked out for any chat. */
export const agentBusy = (): boolean => inFlight.size > 0;
