import { Router, Request, Response } from 'express';
import { protect, authorize } from '../middleware/auth.middleware';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import { BadRequestError } from '../utils/apiError';
import PushSubscription from '../models/PushSubscription';
import { getVapidKeys, sendPushToUsers } from '../services/pushService';

/**
 * Web Push for staff (admins and counsellors): phone notifications for new
 * WhatsApp messages. The browser asks for permission, subscribes with our
 * public key, and sends the subscription here.
 */
const router = Router();
router.use(protect, authorize('admin', 'counsellor'));

const isPushEndpoint = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

router.get(
  '/public-key',
  asyncHandler(async (_req: Request, res: Response) => {
    const { publicKey } = await getVapidKeys();
    sendResponse(res, { message: 'Push public key', data: { publicKey } });
  })
);

router.post(
  '/subscribe',
  asyncHandler(async (req: Request, res: Response) => {
    const { endpoint, keys } = req.body || {};
    if (!isPushEndpoint(endpoint) || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string' ||
        keys.p256dh.length > 300 || keys.auth.length > 100) {
      throw new BadRequestError('Invalid push subscription');
    }
    // Upsert by endpoint: re-subscribing (or another user logging in on the
    // same phone) moves the subscription to the current user.
    await PushSubscription.updateOne(
      { endpoint },
      {
        $set: {
          userId: req.user!._id,
          keys: { p256dh: keys.p256dh, auth: keys.auth },
          userAgent: String(req.headers['user-agent'] || '').slice(0, 400),
        },
      },
      { upsert: true }
    );
    sendResponse(res, { statusCode: 201, message: 'Notifications enabled on this device' });
  })
);

router.post(
  '/unsubscribe',
  asyncHandler(async (req: Request, res: Response) => {
    const { endpoint } = req.body || {};
    if (typeof endpoint !== 'string') throw new BadRequestError('endpoint is required');
    await PushSubscription.deleteOne({ endpoint, userId: req.user!._id });
    sendResponse(res, { message: 'Notifications turned off on this device' });
  })
);

/** How many devices the signed-in user has notifications on. */
router.get(
  '/status',
  asyncHandler(async (req: Request, res: Response) => {
    const devices = await PushSubscription.countDocuments({ userId: req.user!._id });
    sendResponse(res, { message: 'Push status', data: { devices } });
  })
);

/** Sends a test notification to the signed-in user's own devices. */
router.post(
  '/test',
  asyncHandler(async (req: Request, res: Response) => {
    const base = req.user!.role === 'counsellor' ? '/counsellor/whatsapp' : '/admin/crm/whatsapp';
    const result = await sendPushToUsers([req.user!._id], {
      title: '💬 WebiGeeks notifications are on',
      body: 'New WhatsApp messages and replies will show up here.',
      url: base,
      tag: 'wa-test',
    });
    sendResponse(res, { message: result.sent ? 'Test notification sent' : 'No device received it', data: result });
  })
);

export default router;
