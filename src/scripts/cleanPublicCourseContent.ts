/**
 * Brings the live Course records in line with the owner's 2026-12-03 rules:
 * no fee or instalment FAQs, no placement promises, every course online and
 * offline, and the confirmed durations.
 *
 *   node dist/scripts/cleanPublicCourseContent.js            (dry run: prints changes)
 *   node dist/scripts/cleanPublicCourseContent.js --apply    (writes them)
 *
 * Safe to run twice. Never touches `fees`, which students and admins still use.
 */
import mongoose from 'mongoose';
import connectDB from '../config/database';
import Course, { ICourse } from '../models/Course';

const MONEY = /₹|\bfees?\b|\bEMI\b|instal?lment/i;
const PLACEMENT = /placement|guarante/i;
const JOB_ASSISTANCE = {
  question: 'Do you provide job assistance?',
  answer:
    'Yes, 100% job assistance: help with your LinkedIn and GitHub profiles, plus mock interviews on selected courses. It is assistance, not a job guarantee.',
};
const DURATIONS: Record<string, string> = {
  'ms-excel': '2 Months',
  'mobile-app-development': '3–6 Months',
};
// Only in the Python Full Stack / Java Full Stack courses.
const FULL_STACK_ONLY: Record<string, RegExp> = { 'python-programming': /flask|django/i, 'java-programming': /spring ?boot/i };
const SHORT_DESCRIPTIONS: Record<string, string> = {
  'python-programming': 'From setup to OOP, decorators, generators, web scraping and automation. 2 milestone projects and a capstone for your portfolio.',
  'java-programming': 'Learn Java from scratch: OOP, Collections, exception and file handling, JDBC and Swing, with two complete projects.',
};

// Search-result text and long descriptions that made claims or are now wrong.
const TEXT: Record<string, { metaTitle?: string; metaDescription?: string; fullDescription?: string }> = {
  'mern-stack-development': {
    metaDescription: '7-month MERN Stack course in Sector-14, Gurugram or online. React, Node, MongoDB, real projects and 100% job assistance. Batches of 15.',
  },
  'python-programming': {
    metaDescription: 'Learn Python from scratch in Gurugram or online: OOP, web scraping, automation, milestone projects and 100% job assistance.',
    fullDescription:
      'A comprehensive Python programme covering everything from setup and fundamentals to OOP, decorators, generators, web scraping and automation. Learn with hands-on projects and build a portfolio. Flask and Django are part of Python Full Stack.',
  },
  'java-programming': {
    metaTitle: 'Java Course in Gurugram | Core to Advanced',
    metaDescription: '3-month Java programming course in Gurugram or online: OOP, Collections, JDBC and Swing, with two complete projects.',
    fullDescription:
      'Learn Java from scratch: OOP, collections, exception and file handling, JDBC with MySQL, and desktop apps with Swing. Spring Boot is part of Java Full Stack.',
  },
  'c-cpp-programming': {
    metaDescription: '2-month C/C++ classes in Gurugram or online, building strong pointer, memory-management and OOP fundamentals.',
  },
  'ms-excel': {
    metaDescription: '2-month Excel course in Gurugram or online: formulas, PivotTables, Power Query, DAX and dashboards, basic to advanced.',
  },
};

type Content = Pick<ICourse, 'slug' | 'title' | 'mode' | 'duration' | 'shortDescription' | 'technologies' | 'curriculum' | 'faqs'>;

export const cleanCourse = (c: Content) => {
  const kept = c.faqs.filter((f) => !MONEY.test(`${f.question} ${f.answer}`) && !/available online\?/i.test(f.question));
  const hadPlacement = kept.some((f) => PLACEMENT.test(`${f.question} ${f.answer}`));
  const faqs = kept
    .filter((f) => !PLACEMENT.test(`${f.question} ${f.answer}`))
    .map((f) => ({
      question: f.question,
      answer: /^How long is/i.test(f.question)
        ? `The ${c.title} course runs for ${DURATIONS[c.slug] || c.duration}.`
        : /landed jobs/i.test(f.answer)
          ? 'Yes, freshers can join.'
          : /enough to get a job/i.test(f.question)
            ? 'It gives you the skills and a project portfolio. Getting a job also depends on your effort and interviews.'
            : f.answer.replace(/web apps with Flask\/Django, /i, ''),
    }));
  if (c.faqs.some((f) => /available online\?/i.test(f.question))) {
    faqs.push({
      question: `Is the ${c.title} course available online?`,
      answer: 'Yes. You can join live online or attend at our Sector-14, Gurugram campus.',
    });
  }
  if (hadPlacement) faqs.push(JOB_ASSISTANCE);
  const only = FULL_STACK_ONLY[c.slug];
  return {
    mode: 'hybrid' as const,
    duration: DURATIONS[c.slug] || c.duration,
    shortDescription: SHORT_DESCRIPTIONS[c.slug] || c.shortDescription,
    ...TEXT[c.slug],
    technologies: [...c.technologies].filter((t) => !only?.test(t)).flatMap((t) => (c.slug === 'sql' && t === 'MySQL' ? ['SQL Server', 'PostgreSQL'] : [t])),
    curriculum: c.curriculum
      .filter((m) => !only?.test(m.moduleTitle))
      .map((m) => ({ moduleTitle: m.moduleTitle, topics: [...m.topics].filter((t) => !only?.test(t)).map((t) => (c.slug === 'sql' ? t.replace('Setting up MySQL / MongoDB', 'Setting up SQL Server or PostgreSQL') : t)) })),
    faqs,
  };
};

const run = async () => {
  const apply = process.argv.includes('--apply');
  await connectDB();
  for (const doc of await Course.find()) {
    const before = doc.toObject() as unknown as Content;
    const after = cleanCourse(before);
    const changes: string[] = [];
    if (before.mode !== after.mode) changes.push(`mode ${before.mode} -> ${after.mode}`);
    if (before.duration !== after.duration) changes.push(`duration ${before.duration} -> ${after.duration}`);
    if (before.shortDescription !== after.shortDescription) changes.push('short description');
    if (before.technologies.length !== after.technologies.length) changes.push('technologies');
    for (const [key, value] of Object.entries(TEXT[before.slug] || {})) {
      if ((before as unknown as Record<string, unknown>)[key] !== value) changes.push(`${key} -> ${value}`);
    }
    const modules = (x: { moduleTitle: string; topics: string[] }[]) => JSON.stringify(x.map((m) => [m.moduleTitle, [...m.topics]]));
    if (modules(before.curriculum) !== modules(after.curriculum)) changes.push('curriculum');
    const faqs = (x: { question: string; answer: string }[]) => x.map((f) => `${f.question}|${f.answer}`).sort();
    const [b, a] = [faqs(before.faqs), faqs(after.faqs)];
    for (const f of b.filter((x) => !a.includes(x))) changes.push(`- FAQ ${f}`);
    for (const f of a.filter((x) => !b.includes(x))) changes.push(`+ FAQ ${f}`);
    console.log(`${changes.length ? '*' : ' '} ${before.slug}`);
    for (const line of changes) console.log(`    ${line}`);
    if (apply && changes.length) await Course.updateOne({ _id: doc._id }, { $set: after });
  }
  console.log(apply ? '\nSaved.' : '\nDry run: nothing written. Add --apply to save.');
  await mongoose.disconnect();
};

if (require.main === module) {
  run().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
