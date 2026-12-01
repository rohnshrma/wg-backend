import { Router } from 'express';
import { handleRazorpayWebhook } from '../controllers/webhook.controller';
import { handleWhatsAppWebhook, verifyWhatsAppWebhook } from '../controllers/whatsapp.controller';

const router = Router();

// No `protect` — these are called server-to-server. Authenticity is
// verified via HMAC signature inside each handler, not session/JWT auth.
router.post('/razorpay', handleRazorpayWebhook);

// WhatsApp Cloud API: GET is Meta's one-time verification handshake,
// POST carries messages, delivery/read receipts and template updates.
router.get('/whatsapp', verifyWhatsAppWebhook);
router.post('/whatsapp', handleWhatsAppWebhook);

export default router;
