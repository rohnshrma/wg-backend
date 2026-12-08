import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { protect, authorize } from '../middleware/auth.middleware';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import { BadRequestError, NotFoundError } from '../utils/apiError';
import FaqEntry from '../models/FaqEntry';
import DemoSlot from '../models/DemoSlot';
import Enquiry from '../models/Enquiry';
import AiUsage from '../models/AiUsage';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { monthKey, spentThisMonthInr } from '../services/aiBudget';
import { mentionsFees, mentionsMoney } from '../ai/guard';

const router = Router();

const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestError(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
};

const faqSchema = z.object({
  topic: z.string().trim().min(1).max(80),
  question: z.string().trim().min(1).max(500).refine((q) => !mentionsMoney(q), 'FAQ questions must not contain prices'),
  answer: z.string().trim().min(1).max(2000).refine((a) => !mentionsFees(a), 'FAQ answers must not mention fees, prices, discounts or EMI'),
  isActive: z.boolean().optional(),
});

const slotSchema = z.object({
  startsAt: z.coerce.date(),
  durationMinutes: z.number().int().min(15).max(300).optional(),
  course: z.string().trim().max(120).optional(),
  seats: z.number().int().min(1).max(100).optional(),
  host: z.string().trim().max(120).optional(),
  isActive: z.boolean().optional(),
});

const settingsSchema = z.object({
  aiEnabled: z.boolean().optional(),
  aiMonthlyCapInr: z.number().min(0).max(100000).optional(),
  usdToInr: z.number().min(1).max(1000).optional(),
});

// Hand back to the AI: admins, or the counsellor who owns the enquiry.
router.patch('/handback/:enquiryId', protect, authorize('admin', 'counsellor'), asyncHandler(async (req: Request, res: Response) => {
  const filter: Record<string, unknown> = { _id: req.params.enquiryId };
  if (req.user!.role === 'counsellor') filter.owner = req.user!._id;
  const enquiry = await Enquiry.findOneAndUpdate(filter, { $set: { 'whatsapp.aiPaused': false }, $unset: { 'whatsapp.handoffReason': 1 } }, { new: true });
  if (!enquiry) throw new NotFoundError('Enquiry not found');
  sendResponse(res, { message: 'Handed back to the AI', data: enquiry.whatsapp });
}));

router.use(protect, authorize('admin'));

// FAQ
router.get('/faq', asyncHandler(async (_req: Request, res: Response) => {
  sendResponse(res, { message: 'FAQ fetched', data: await FaqEntry.find().sort({ topic: 1, createdAt: 1 }) });
}));
router.post('/faq', asyncHandler(async (req: Request, res: Response) => {
  const data = parse(faqSchema, req.body);
  sendResponse(res, { statusCode: 201, message: 'FAQ created', data: await FaqEntry.create({ ...data, updatedBy: req.user!._id }) });
}));
router.put('/faq/:id', asyncHandler(async (req: Request, res: Response) => {
  const data = parse(faqSchema.partial(), req.body);
  const faq = await FaqEntry.findByIdAndUpdate(req.params.id, { ...data, updatedBy: req.user!._id }, { new: true, runValidators: true });
  if (!faq) throw new NotFoundError('FAQ not found');
  sendResponse(res, { message: 'FAQ updated', data: faq });
}));
router.delete('/faq/:id', asyncHandler(async (req: Request, res: Response) => {
  const faq = await FaqEntry.findByIdAndDelete(req.params.id);
  if (!faq) throw new NotFoundError('FAQ not found');
  sendResponse(res, { message: 'FAQ deleted' });
}));

// Demo slots
router.get('/demo-slots', asyncHandler(async (_req: Request, res: Response) => {
  const slots = await DemoSlot.find({ startsAt: { $gt: new Date(Date.now() - 86400e3) } })
    .sort({ startsAt: 1 })
    .populate('bookings.enquiryId', 'name mobile course stage');
  sendResponse(res, { message: 'Demo slots fetched', data: slots });
}));
router.post('/demo-slots', asyncHandler(async (req: Request, res: Response) => {
  const data = parse(slotSchema, req.body);
  sendResponse(res, { statusCode: 201, message: 'Demo slot created', data: await DemoSlot.create(data) });
}));
router.put('/demo-slots/:id', asyncHandler(async (req: Request, res: Response) => {
  const data = parse(slotSchema.partial(), req.body);
  const slot = await DemoSlot.findByIdAndUpdate(req.params.id, data, { new: true, runValidators: true });
  if (!slot) throw new NotFoundError('Demo slot not found');
  sendResponse(res, { message: 'Demo slot updated', data: slot });
}));
// Never deletes a slot that has bookings: deactivates it instead.
router.delete('/demo-slots/:id', asyncHandler(async (req: Request, res: Response) => {
  const slot = await DemoSlot.findById(req.params.id);
  if (!slot) throw new NotFoundError('Demo slot not found');
  if (slot.bookings.length) {
    slot.isActive = false;
    await slot.save();
    return sendResponse(res, { message: 'Slot has bookings, so it was deactivated instead of deleted', data: slot });
  }
  await slot.deleteOne();
  sendResponse(res, { message: 'Demo slot deleted' });
}));

// AI switch, cap and spend
router.get('/settings', asyncHandler(async (_req: Request, res: Response) => {
  const s = await getWhatsAppSettings();
  sendResponse(res, {
    message: 'AI settings fetched',
    data: { aiEnabled: s.aiEnabled, aiMonthlyCapInr: s.aiMonthlyCapInr, usdToInr: s.usdToInr, spentThisMonthInr: await spentThisMonthInr() },
  });
}));
router.put('/settings', asyncHandler(async (req: Request, res: Response) => {
  const data = parse(settingsSchema, req.body);
  const s = await getWhatsAppSettings();
  Object.assign(s, data, { updatedBy: req.user!._id });
  await s.save();
  sendResponse(res, { message: 'AI settings saved', data: { aiEnabled: s.aiEnabled, aiMonthlyCapInr: s.aiMonthlyCapInr, usdToInr: s.usdToInr } });
}));
router.get('/usage', asyncHandler(async (_req: Request, res: Response) => {
  const byDay = await AiUsage.aggregate([
    { $match: { month: monthKey() } },
    { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, costInr: { $sum: '$costInr' }, calls: { $sum: 1 } } },
    { $sort: { _id: 1 } },
  ]);
  sendResponse(res, { message: 'AI usage fetched', data: { month: monthKey(), totalInr: await spentThisMonthInr(), byDay } });
}));

export default router;
