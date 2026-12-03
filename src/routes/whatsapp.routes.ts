import { Router } from 'express';
import {
  getStatus,
  getSettings,
  updateSettings,
  listTemplates,
  submitTemplateHandler,
  syncTemplatesHandler,
  testSendTemplate,
} from '../controllers/whatsapp.controller';
import { protect, authorize } from '../middleware/auth.middleware';

const router = Router();

router.use(protect, authorize('admin'));

router.get('/status', getStatus);
router.route('/settings').get(getSettings).put(updateSettings);
router.get('/templates', listTemplates);
router.post('/templates/sync', syncTemplatesHandler);
router.post('/templates/:name/submit', submitTemplateHandler);
router.post('/templates/:name/test', testSendTemplate);

export default router;
