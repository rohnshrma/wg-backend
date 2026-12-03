import { Router } from 'express';
import {
  createEnquiry,
  getEnquiries,
  getEnquiryById,
  updateEnquiry,
  moveEnquiryStage,
  deleteEnquiry,
  getEnquiryStats,
} from '../controllers/enquiry.controller';
import {
  checkAttachmentAllowed,
  getWhatsAppInbox,
  getWhatsAppMedia,
  getWhatsAppThread,
  getWhatsAppUnread,
  markWhatsAppRead,
  receiveAttachment,
  replyOnWhatsApp,
  replySchema,
  sendWhatsAppAttachment,
  sendWhatsAppTemplate,
  setWhatsAppTakeover,
  takeoverSchema,
  templateSendSchema,
} from '../controllers/whatsappChat.controller';
import { protect, authorize } from '../middleware/auth.middleware';
import validate from '../middleware/validate.middleware';
import {
  createEnquirySchema,
  updateEnquirySchema,
  moveStageSchema,
} from '../validations/enquiry.validation';

const router = Router();

// Every CRM route requires a logged-in admin or counsellor.
router.use(protect, authorize('admin', 'counsellor'));

router.get('/stats', getEnquiryStats);

// WhatsApp chat view (before '/:id' so these paths aren't read as IDs).
router.get('/whatsapp-inbox', getWhatsAppInbox);
router.get('/whatsapp-unread', getWhatsAppUnread);

router
  .route('/')
  .get(getEnquiries)
  .post(validate(createEnquirySchema), createEnquiry);

router
  .route('/:id')
  .get(getEnquiryById)
  .put(validate(updateEnquirySchema), updateEnquiry)
  .delete(authorize('admin'), deleteEnquiry);

router.patch('/:id/stage', validate(moveStageSchema), moveEnquiryStage);

router.get('/:id/whatsapp', getWhatsAppThread);
router.post('/:id/whatsapp/read', markWhatsAppRead);
router.post('/:id/whatsapp/reply', validate(replySchema), replyOnWhatsApp);
router.post('/:id/whatsapp/attachment', checkAttachmentAllowed, receiveAttachment, sendWhatsAppAttachment);
router.get('/:id/whatsapp/media/:messageId', getWhatsAppMedia);
router.post('/:id/whatsapp/template', validate(templateSendSchema), sendWhatsAppTemplate);
router.patch('/:id/whatsapp/takeover', validate(takeoverSchema), setWhatsAppTakeover);

export default router;
