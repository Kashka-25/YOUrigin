import type { Checklist, ChecklistItem, ChecklistItemKind, ChecklistSection, ChecklistWho } from './model';

/**
 * Cassidy's three-month buffer plan (January to March 2027), the first checklist.
 *
 * Its ids are fixed, so adding it on two devices makes the same records and they merge.
 * Its timestamp is fixed too, and older than any real edit: a device that adds it late
 * can never undo a tick made on another device.
 */
export const BUFFER_PLAN_ID = 'plan-buffer-2027';
export const BUFFER_PLAN_AT = Date.UTC(2026, 10, 1);

interface PlanItem {
  key: string;
  kind?: ChecklistItemKind;
  title: string;
  note?: string;
  chips?: string[];
}

interface PlanSection extends ChecklistSection {
  items: PlanItem[];
}

const count = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));

const SECTIONS: (Omit<PlanSection, 'who'> & { who: ChecklistWho })[] = [
  {
    id: 'lines',
    who: 'you',
    title: 'Write your poem lines',
    note: 'About 84 lines, one per daily poetry post. From your Poetry Collection, notebooks or fresh. About 6 hours across December.',
    items: [{ key: 'lines', kind: 'chips', title: 'Lines', chips: ['1–12', '13–24', '25–36', '37–48', '49–60', '61–72', '73–84'] }],
  },
  {
    id: 'film',
    who: 'you',
    title: 'Film in three sessions',
    note: 'Two hours each. Talk, tap record, and send the clips over.',
    items: [
      { key: 'session-1', kind: 'heading', title: 'Session 1 · Launch' },
      { key: 'you-beta-call', title: 'YOU beta call', note: "Script ready, in YOU's voice" },
      { key: 'wandering-beta-call', title: 'Wandering beta call', note: 'Script still to write' },
      { key: 'you-tour-voice', title: 'Voice over the YOU tour video', note: 'Talk over the silent tour' },
      { key: 'session-2', kind: 'heading', title: 'Session 2 · Apps and you' },
      { key: 'app-shorts', kind: 'chips', title: 'App Shorts', chips: count(6) },
      { key: 'talking-heads', kind: 'chips', title: 'Talking heads', chips: count(6) },
      { key: 'session-3', kind: 'heading', title: 'Session 3 · Poems aloud' },
      { key: 'poem-readings', kind: 'chips', title: 'Poem readings', chips: count(12) },
    ],
  },
  {
    id: 'decisions',
    who: 'you',
    title: 'Make five decisions',
    items: [
      { key: 'name-poetry-account', title: 'Name the poetry account', note: 'Then create it on Instagram' },
      { key: 'link-in-bio', title: 'Choose where your link in bio goes', note: 'For example a page with the YOU and Wandering demos and the beta sign-up' },
      { key: 'beta-join', title: 'Choose how beta testers join', note: 'Comments, messages or a short form' },
      { key: 'beta-gets', title: 'Choose what beta testers get', note: 'For example a free founding membership' },
      { key: 'metricool', title: 'Connect Metricool', note: 'Late December, so everything posts itself' },
    ],
  },
  {
    id: 'claude',
    who: 'claude',
    title: 'What Claude prepares',
    note: 'Made from what already exists, once your lines and clips are in.',
    items: [
      { key: 'poetry-posts', title: '84 poetry posts', note: 'Your photos in black and white with one colour, and your lines in Whisper with Cassidy Rae' },
      { key: 'poetry-reels', title: '12 poetry Reels', note: 'Your readings over the matching photo or footage, with captions' },
      { key: 'travel-carousels', title: '12 travel carousels for @_freethedream_', note: 'From your colour carousels in YOUrigin; you approve the captions' },
      { key: 'creation-posts', title: '10 creation posts', note: 'Atlantean Gardens Keepers, YOUrigin, Earnest and Free Flow' },
      { key: 'app-videos', title: '8 app videos', note: 'Your recordings, the YOU tour and edited cuts' },
      { key: 'talking-music', title: '6 talking heads and music posts', note: 'Edited and captioned' },
      { key: 'calendar', title: 'Load January to March into the calendar', note: 'Ready for Metricool to post' },
    ],
  },
];

/** The plan as records, ready to add. */
export function bufferPlan(): { checklist: Checklist; items: ChecklistItem[] } {
  const at = BUFFER_PLAN_AT;
  const checklist: Checklist = {
    id: BUFFER_PLAN_ID,
    title: 'Your three-month buffer (January to March 2027)',
    sections: SECTIONS.map((s) => ({ id: s.id, title: s.title, who: s.who, ...(s.note ? { note: s.note } : {}) })),
    createdAt: at,
    updatedAt: at,
  };
  const items: ChecklistItem[] = SECTIONS.flatMap((s) =>
    s.items.map((p, order) => {
      const kind = p.kind ?? 'task';
      return {
        id: `${BUFFER_PLAN_ID}-${p.key}`,
        checklistId: BUFFER_PLAN_ID,
        sectionId: s.id,
        order,
        kind,
        title: p.title,
        ...(p.note ? { note: p.note } : {}),
        ...(kind === 'task' ? { done: false } : {}),
        ...(kind === 'chips' ? { chips: p.chips, ticked: [] } : {}),
        createdAt: at,
        updatedAt: at,
      };
    }),
  );
  return { checklist, items };
}
