import mongoose from 'mongoose';
import Enquiry, { ENQUIRY_SOURCES, EnquirySource } from '../models/Enquiry';
import MessageLog from '../models/MessageLog';
import { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { spentThisMonthInr } from './aiBudget';

export interface SourceResponseStats {
  source: EnquirySource;
  enquiries: number;
  gotReply: number; // we sent at least one WhatsApp message
  medianFirstReplySeconds: number | null;
  repliedBack: number; // they wrote to us on WhatsApp
  demosBooked: number;
  demosAttended: number;
  admitted: number;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/**
 * "Response & WhatsApp" analytics for enquiries created in the last `days`
 * days, by source. Time to first reply counts from when the enquiry was
 * created (not its backdatable enquiryDate) to our first accepted WhatsApp
 * message. Demos and admissions count enquiries that ever reached the stage.
 */
export const getResponseAnalytics = async (days: number) => {
  const since = new Date(Date.now() - days * 86400e3);
  const enquiries = await Enquiry.find({ createdAt: { $gte: since } })
    .select('source createdAt stage stageHistory.toStage')
    .lean<{ _id: mongoose.Types.ObjectId; source: EnquirySource; createdAt: Date; stage: string; stageHistory?: { toStage: string }[] }[]>();

  const ids = enquiries.map((e) => e._id);
  const msgs = ids.length
    ? await MessageLog.aggregate<{ _id: mongoose.Types.ObjectId; firstOutboundAt: Date | null; inbound: number }>([
        { $match: { channel: 'whatsapp', enquiryId: { $in: ids } } },
        {
          $group: {
            _id: '$enquiryId',
            firstOutboundAt: { $min: { $cond: [{ $and: [{ $eq: ['$direction', 'outbound'] }, { $eq: ['$status', 'sent'] }] }, '$createdAt', null] } },
            inbound: { $sum: { $cond: [{ $eq: ['$direction', 'inbound'] }, 1, 0] } },
          },
        },
      ])
    : [];
  const byEnquiry = new Map(msgs.map((m) => [String(m._id), m]));

  const reached = (e: (typeof enquiries)[number], stages: string[]) =>
    stages.includes(e.stage) || (e.stageHistory || []).some((h) => stages.includes(h.toStage));

  const sources: SourceResponseStats[] = ENQUIRY_SOURCES.map((source) => {
    const rows = enquiries.filter((e) => e.source === source);
    const waits: number[] = [];
    let gotReply = 0;
    let repliedBack = 0;
    for (const e of rows) {
      const m = byEnquiry.get(String(e._id));
      if (m?.firstOutboundAt) {
        gotReply++;
        waits.push(Math.max(0, Math.round((new Date(m.firstOutboundAt).getTime() - new Date(e.createdAt).getTime()) / 1000)));
      }
      if (m?.inbound) repliedBack++;
    }
    return {
      source,
      enquiries: rows.length,
      gotReply,
      medianFirstReplySeconds: median(waits),
      repliedBack,
      demosBooked: rows.filter((e) => reached(e, ['demo_scheduled', 'demo_done', 'admitted'])).length,
      demosAttended: rows.filter((e) => reached(e, ['demo_done', 'admitted'])).length,
      admitted: rows.filter((e) => reached(e, ['admitted'])).length,
    };
  }).filter((s) => s.enquiries > 0);

  const byCategory = await MessageLog.aggregate<{ _id: string | null; count: number }>([
    { $match: { channel: 'whatsapp', direction: 'outbound', status: 'sent', createdAt: { $gte: since } } },
    { $group: { _id: { $ifNull: ['$pricingCategory', '$messageType'] }, count: { $sum: 1 } } },
    { $sort: { count: -1 } },
  ]);

  const settings = await getWhatsAppSettings();
  return {
    days,
    sources,
    metaMessages: byCategory.map((c) => ({ category: c._id || 'unknown', count: c.count })),
    ai: { spentThisMonthInr: await spentThisMonthInr(), capInr: settings.aiMonthlyCapInr ?? 1000, enabled: Boolean(settings.aiEnabled) },
  };
};
