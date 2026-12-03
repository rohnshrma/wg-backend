import { Router } from 'express';
import { getInboundStatus, listInboundLeads, receiveSms } from '../controllers/inbound.controller';
import { protect, authorize } from '../middleware/auth.middleware';

const router = Router();

// Called by the SMS-forwarder phone; authenticated by shared secret inside.
router.post('/sms', receiveSms);

router.get('/leads', protect, authorize('admin'), listInboundLeads);
router.get('/status', protect, authorize('admin'), getInboundStatus);

export default router;
