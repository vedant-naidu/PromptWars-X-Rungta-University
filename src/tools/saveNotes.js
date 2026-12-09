import { addStep, normalizeSubTopicKey } from '../session.js';
import { normalizeTopic } from '../validation.js';

/**
 * Save up to 5 validated sub-topic notes into the per-request Session,
 * keyed by lower-cased trimmed sub-topic and overwriting duplicate keys consistently.
 * @param {import('../session.js').createSession extends (...args: any[]) => infer S ? S : any} session
 * @param {Array<{ subTopic: string, note: string }>} notes
 * @returns {{ savedCount: number, totalNotes: number }}
 */
export function saveNotes(session, notes) {
  const updatedKeys = new Set();

  for (const item of notes) {
    const cleanSubTopic = normalizeTopic(item.subTopic);
    const key = normalizeSubTopicKey(cleanSubTopic);
    session.notes.set(key, {
      subTopic: cleanSubTopic,
      note: item.note.trim(),
    });
    updatedKeys.add(key);
  }

  const savedCount = updatedKeys.size;
  addStep(session, {
    step: 'SAVING_NOTES',
    tool: 'save_notes',
    status: 'success',
    message: `Saved notes for ${savedCount} sub-topic${savedCount === 1 ? '' : 's'}.`,
  });

  return {
    savedCount,
    totalNotes: session.notes.size,
  };
}
