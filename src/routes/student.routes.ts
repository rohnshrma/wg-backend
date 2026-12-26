import { Router } from 'express';
import { protect, authorize } from '../middleware/auth.middleware';
import validate from '../middleware/validate.middleware';
import {
  pauseStudentSchema,
  setNotificationsMutedSchema,
  cancelAdmissionSchema,
  resumeStudentSchema,
  studentProfileSchema,
  topicChecklistSchema,
} from '../validations/student.validation';
import {
  getAllStudents,
  getStudentById,
  updateStudent,
  updateMyProfile,
  approveStudent,
  rejectStudent,
  pauseStudent,
  resumeStudent,
  setStudentNotificationsMuted,
  cancelAdmission,
  reinstateAdmission,
  getStudentCommunications,
  deleteStudent,
  getMyDashboard,
} from '../controllers/student.controller';
import { getMyChecklist, getStudentChecklist, setStudentTopicDone } from '../controllers/checklist.controller';

const router = Router();

// Student self-service
router.get('/me/dashboard', protect, authorize('student'), getMyDashboard);
router.get('/me/checklist', protect, authorize('student'), getMyChecklist);
router.put(
  '/profile',
  protect,
  authorize('student'),
  validate(studentProfileSchema),
  updateMyProfile
);

// Admin routes
router.get('/', protect, authorize('admin'), getAllStudents);
router.get('/:id/checklist', protect, authorize('admin'), getStudentChecklist);
router.patch('/:id/checklist', protect, authorize('admin'), validate(topicChecklistSchema), setStudentTopicDone);
router.get('/:id', protect, authorize('admin', 'student'), getStudentById);
router.put('/:id', protect, updateStudent);
router.patch('/:id/approve', protect, authorize('admin'), approveStudent);
router.patch('/:id/reject', protect, authorize('admin'), rejectStudent);
router.patch(
  '/:id/pause',
  protect,
  authorize('admin'),
  validate(pauseStudentSchema),
  pauseStudent
);
router.patch(
  '/:id/resume',
  protect,
  authorize('admin'),
  validate(resumeStudentSchema),
  resumeStudent
);
router.patch(
  '/:id/notifications',
  protect,
  authorize('admin'),
  validate(setNotificationsMutedSchema),
  setStudentNotificationsMuted
);
router.patch(
  '/:id/cancel-admission',
  protect,
  authorize('admin'),
  validate(cancelAdmissionSchema),
  cancelAdmission
);
router.patch('/:id/reinstate', protect, authorize('admin'), reinstateAdmission);
router.get('/:id/communications', protect, authorize('admin'), getStudentCommunications);
router.delete('/:id', protect, authorize('admin'), deleteStudent);

export default router;
