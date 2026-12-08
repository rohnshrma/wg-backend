import { Router } from 'express';
import { protect, authorize } from '../middleware/auth.middleware';
import {
  getOverview,
  getMonthlyAdmissions,
  getMonthlyRevenue,
  getRevenueByPaymentMethod,
  getLeadAnalytics,
  getCoursePopularity,
  getStudentAnalytics,
} from '../controllers/analytics.controller';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import { getResponseAnalytics } from '../services/responseAnalytics';

const router = Router();

router.use(protect, authorize('admin'));

router.get('/overview', getOverview);
router.get('/admissions', getMonthlyAdmissions);
router.get('/revenue', getMonthlyRevenue);
router.get('/revenue/payment-methods', getRevenueByPaymentMethod);
router.get('/leads', getLeadAnalytics);
router.get('/courses', getCoursePopularity);
router.get('/students', getStudentAnalytics);
// Response & WhatsApp: time to first reply, reply rate, demos, admissions by source; AI spend.
router.get('/response', asyncHandler(async (req, res) => {
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  sendResponse(res, { message: 'Response analytics', data: await getResponseAnalytics(days) });
}));

export default router;
