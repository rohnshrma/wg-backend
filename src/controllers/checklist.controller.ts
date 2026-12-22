import { Request, Response } from 'express';
import Student from '../models/Student';
import Course from '../models/Course';
import asyncHandler from '../utils/asyncHandler';
import { sendResponse } from '../utils/apiResponse';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/apiError';
import { buildChecklist, validKeys } from '../services/topicChecklist';

// Only approved students with a course get a checklist. A pending admission
// has no confirmed course yet, and a cancelled one is closed.
async function loadMyStudentAndCourse(req: Request) {
  const student = await Student.findOne({ userId: req.user!._id });
  if (!student) throw new NotFoundError('Student profile not found');
  if (student.status !== 'approved' || !student.courseId) {
    throw new ForbiddenError('Your topic checklist opens once your admission is approved.');
  }
  const course = await Course.findById(student.courseId).select('title curriculum');
  if (!course) throw new NotFoundError('Course not found');
  return { student, course };
}

/**
 * @desc    The signed-in student's topic checklist for their course
 * @route   GET /api/students/me/checklist
 * @access  Student
 */
export const getMyChecklist = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { student, course } = await loadMyStudentAndCourse(req);
  sendResponse(res, {
    message: 'Checklist fetched',
    data: { courseTitle: course.title, ...buildChecklist(course.curriculum, student.completedTopics) },
  });
});

/**
 * @desc    Mark one subtopic done or not done
 * @route   PATCH /api/students/me/checklist   body: { key, done }
 * @access  Student
 */
export const setMyTopicDone = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { key, done } = req.body as { key: string; done: boolean };
  const { student, course } = await loadMyStudentAndCourse(req);

  // Unticking is always allowed (it also clears keys left over from a
  // renamed subtopic); ticking only works for subtopics in the curriculum.
  if (done && !validKeys(course.curriculum).has(key)) {
    throw new BadRequestError('That topic is not in your course curriculum any more. Refresh the page.');
  }

  // $addToSet / $pull rather than read-modify-save, so two quick clicks
  // (or two open tabs) can't overwrite each other's ticks.
  const updated = await Student.findByIdAndUpdate(
    student._id,
    done ? { $addToSet: { completedTopics: key } } : { $pull: { completedTopics: key } },
    { new: true }
  ).select('completedTopics');

  sendResponse(res, {
    message: done ? 'Marked as done' : 'Marked as not done',
    data: { courseTitle: course.title, ...buildChecklist(course.curriculum, updated?.completedTopics) },
  });
});

/**
 * @desc    A student's topic checklist, read-only, for the admin
 * @route   GET /api/students/:id/checklist
 * @access  Admin
 */
export const getStudentChecklist = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const student = await Student.findById(req.params.id).select('completedTopics courseId');
  if (!student) throw new NotFoundError('Student not found');
  const course = student.courseId ? await Course.findById(student.courseId).select('title curriculum') : null;
  sendResponse(res, {
    message: 'Checklist fetched',
    data: { courseTitle: course?.title ?? null, ...buildChecklist(course?.curriculum, student.completedTopics) },
  });
});
