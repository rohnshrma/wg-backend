import AiUsage from '../models/AiUsage';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';
import env from '../config/env';

// USD per million tokens. Re-check https://www.anthropic.com/pricing before go-live.
// Cache writes cost 1.25x input. An unknown model is priced like the dearest one,
// so the monthly cap errs on the safe side.
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 5, output: 25, cacheRead: 0.5 },
};

export const monthKey = (d = new Date()): string => d.toISOString().slice(0, 7);

export const spentThisMonthInr = async (): Promise<number> => {
  const [row] = await AiUsage.aggregate([
    { $match: { month: monthKey() } },
    { $group: { _id: null, total: { $sum: '$costInr' } } },
  ]);
  return row?.total ?? 0;
};

export type AiBlockReason = 'whatsapp_off' | 'ai_off' | 'no_key' | 'cap_reached';

/** Every reason the AI must stay quiet, checked before each reply. */
export const aiAllowed = async (): Promise<{ ok: true } | { ok: false; reason: AiBlockReason }> => {
  const s = await getWhatsAppSettings();
  if (!s.enabled) return { ok: false, reason: 'whatsapp_off' };
  if (!s.aiEnabled) return { ok: false, reason: 'ai_off' };
  if (!env.ANTHROPIC_API_KEY) return { ok: false, reason: 'no_key' };
  if ((await spentThisMonthInr()) >= (s.aiMonthlyCapInr ?? 1000)) return { ok: false, reason: 'cap_reached' };
  return { ok: true };
};

export const recordUsage = async (
  enquiryId: string,
  model: string,
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }
): Promise<void> => {
  const s = await getWhatsAppSettings();
  const p = PRICES[model] ?? PRICES['claude-opus-5-5'];
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const usd = (usage.input_tokens * p.input + cacheWrite * p.input * 1.25 + usage.output_tokens * p.output + cacheRead * p.cacheRead) / 1e6;
  await AiUsage.create({
    enquiryId,
    modelName: model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: cacheRead,
    costInr: usd * (s.usdToInr ?? 85),
    month: monthKey(),
  });
};
