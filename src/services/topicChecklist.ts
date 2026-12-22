import type { ICurriculumModule } from '../models/Course';

// The student topic checklist is built from the course's own curriculum:
// each module is a topic and each of its entries is a subtopic the student
// can tick off. Progress is stored on the Student as a list of keys.
//
// A key is made from the module title and the subtopic text, not from array
// positions or subdocument ids. Saving the course from the admin editor
// rewrites the curriculum array (new ids, possibly new order), and progress
// must survive that. The trade-off: renaming a subtopic, or the module it
// sits in, clears the tick for that one subtopic only.

const normalise = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();

export const topicKey = (moduleTitle: string, topic: string): string =>
  `${normalise(moduleTitle)}::${normalise(topic)}`;

export interface ChecklistTopic {
  key: string;
  title: string;
  done: boolean;
}

export interface ChecklistModule {
  title: string;
  topics: ChecklistTopic[];
  completed: number;
  total: number;
}

export interface Checklist {
  modules: ChecklistModule[];
  completed: number;
  total: number;
}

export function buildChecklist(curriculum: ICurriculumModule[] | undefined, completedKeys: string[] | undefined): Checklist {
  const done = new Set(completedKeys ?? []);
  const modules: ChecklistModule[] = (curriculum ?? [])
    .filter((m) => m.moduleTitle?.trim())
    .map((m) => {
      const seen = new Set<string>();
      const topics = (m.topics ?? [])
        .filter((t) => typeof t === 'string' && t.trim())
        .map((t) => ({ key: topicKey(m.moduleTitle, t), title: t.trim(), done: false }))
        // The same subtopic twice in one module would share a key; show it once.
        .filter((t) => (seen.has(t.key) ? false : (seen.add(t.key), true)))
        .map((t) => ({ ...t, done: done.has(t.key) }));
      return {
        title: m.moduleTitle.trim(),
        topics,
        completed: topics.filter((t) => t.done).length,
        total: topics.length,
      };
    });

  return {
    modules,
    completed: modules.reduce((n, m) => n + m.completed, 0),
    total: modules.reduce((n, m) => n + m.total, 0),
  };
}

// Every key that belongs to the curriculum as it stands now.
export function validKeys(curriculum: ICurriculumModule[] | undefined): Set<string> {
  return new Set(buildChecklist(curriculum, []).modules.flatMap((m) => m.topics.map((t) => t.key)));
}
