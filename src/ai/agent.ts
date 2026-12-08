import Anthropic from '@anthropic-ai/sdk';
import MessageLog from '../models/MessageLog';
import Enquiry from '../models/Enquiry';
import env from '../config/env';
import { SYSTEM_PROMPT } from './prompt';
import { TOOLS, runTool } from './tools';
import { aiAllowed, recordUsage } from '../services/aiBudget';

const MAX_STEPS = 6;
let client: Anthropic | null = null;
const anthropic = (): Anthropic => (client ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }));

/** Last 20 WhatsApp messages of this enquiry, as alternating user/assistant turns. */
const buildHistory = async (enquiryId: string): Promise<Anthropic.MessageParam[]> => {
  const logs = await MessageLog.find({ enquiryId, channel: 'whatsapp', status: { $in: ['sent', 'received'] } })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();
  const turns: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const log of logs.reverse()) {
    const role = log.direction === 'inbound' ? 'user' : 'assistant';
    const text = role === 'user' ? `<student_message>${log.preview}</student_message>` : log.preview;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.text += `\n${text}`;
    else turns.push({ role, text });
  }
  while (turns.length && turns[0].role !== 'user') turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== 'user') return []; // nothing new from the student
  return turns.map((t) => ({ role: t.role, content: t.text }));
};

/**
 * Works out a reply to the student's latest WhatsApp message.
 * Returns the text to send, or null to stay quiet. The caller sends it
 * through sendFreeformText, so DND, the switch and MessageLog still apply.
 */
export const runAdmissionsAgent = async (enquiryId: string, waId: string): Promise<string | null> => {
  const enquiry = await Enquiry.findById(enquiryId);
  if (!enquiry || enquiry.doNotDisturb) return null;
  if (enquiry.whatsapp?.humanTakeover?.active || enquiry.whatsapp?.aiPaused) return null;
  if (enquiry.stage === 'admitted' || enquiry.stage === 'cancelled') return null;
  if (!(await aiAllowed()).ok) return null;

  const messages = await buildHistory(enquiryId);
  if (!messages.length) return null;
  const model = messages.length > 12 ? env.AI_STRONG_MODEL : env.AI_ROUTINE_MODEL;

  for (let step = 0; step < MAX_STEPS; step++) {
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
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      return text || null;
    }

    messages.push({ role: 'assistant', content: response.content }); // every block, unchanged
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      try {
        results.push({ type: 'tool_result', tool_use_id: block.id, content: await runTool(block.name, block.input, { enquiryId, waId }) });
      } catch (error) {
        results.push({ type: 'tool_result', tool_use_id: block.id, content: `Tool failed: ${(error as Error).message}`, is_error: true });
      }
    }
    messages.push({ role: 'user', content: results }); // all results in ONE message
  }
  return null; // too many steps: stay quiet
};
