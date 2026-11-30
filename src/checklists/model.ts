/**
 * Checklists: simple plans to work through and tick off, kept in sync on every device.
 * A checklist holds sections; items live in their own table so ticking one item on the
 * phone never overwrites a tick made on the laptop.
 */

/** Who does it. Shown as a small label; leave it out when it doesn't matter. */
export type ChecklistWho = 'you' | 'claude';

export const WHO_LABEL: Record<ChecklistWho, string> = {
  you: 'You',
  claude: 'Claude and YOUrigin',
};

export interface ChecklistSection {
  id: string;
  title: string;
  note?: string;
  who?: ChecklistWho;
}

export interface Checklist {
  id: string;
  title: string;
  note?: string;
  /** In the order they show. */
  sections: ChecklistSection[];
  createdAt: number;
  updatedAt: number;
}

/**
 * - `task`: one thing to tick.
 * - `chips`: a label with small numbers that each tick on their own ("App Shorts 1–6").
 * - `heading`: a small subheading inside a section; nothing to tick.
 */
export type ChecklistItemKind = 'task' | 'chips' | 'heading';

export interface ChecklistItem {
  id: string;
  checklistId: string;
  sectionId: string;
  /** Position inside its section, lowest first. */
  order: number;
  kind: ChecklistItemKind;
  title: string;
  note?: string;
  who?: ChecklistWho;
  /** For a task. */
  done?: boolean;
  /** For chips: each small number's label, in order. */
  chips?: string[];
  /** For chips: the labels already ticked. Kept by label, so renumbering keeps the ticks that still fit. */
  ticked?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface Tally {
  done: number;
  total: number;
}

/** How many ticks an item holds, and how many are done. A heading holds none. */
export function itemTally(item: ChecklistItem): Tally {
  if (item.kind === 'heading') return { done: 0, total: 0 };
  if (item.kind === 'chips') {
    const chips = item.chips ?? [];
    const ticked = new Set(item.ticked ?? []);
    return { done: chips.filter((c) => ticked.has(c)).length, total: chips.length };
  }
  return { done: item.done ? 1 : 0, total: 1 };
}

export function tally(items: ChecklistItem[]): Tally {
  return items.reduce<Tally>(
    (sum, i) => {
      const t = itemTally(i);
      return { done: sum.done + t.done, total: sum.total + t.total };
    },
    { done: 0, total: 0 },
  );
}

export function byOrder(a: ChecklistItem, b: ChecklistItem): number {
  return a.order - b.order || a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}

/**
 * Reads the numbers typed for a chips item. A single number gives that many ("6" → 1 to 6);
 * otherwise each comma-separated label is one chip ("1–12, 13–24").
 */
export function parseChips(text: string): string[] {
  const t = text.trim();
  if (/^\d+$/.test(t)) {
    const n = Math.min(Number(t), 100);
    return Array.from({ length: n }, (_, i) => String(i + 1));
  }
  return t
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The chips as they would be typed back in: "6" for 1 to 6, otherwise the labels. */
export function chipsText(chips: string[] = []): string {
  if (chips.length && chips.every((c, i) => c === String(i + 1))) return String(chips.length);
  return chips.join(', ');
}
