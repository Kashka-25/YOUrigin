import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './db';
import { newId } from '../domain/text';
import { untracked } from '../sync/tracking';
import { appOutbox, isSyncEnabled } from '../sync/runtime';
import { byOrder, tally, type Checklist, type ChecklistItem, type ChecklistItemKind, type ChecklistSection, type ChecklistWho, type Tally } from '../checklists/model';
import { BUFFER_PLAN_ID, bufferPlan } from '../checklists/bufferPlan';

/** Every write here goes through Dexie, so the change-tracking path records it for sync. */

export interface ChecklistSummary {
  checklist: Checklist;
  tally: Tally;
}

/** Every checklist, oldest first, with how far along each is. */
export function useChecklists(): ChecklistSummary[] | undefined {
  return useLiveQuery(async () => {
    const [lists, items] = await Promise.all([db.checklists.toArray(), db.checklistItems.toArray()]);
    return lists
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map((checklist) => ({ checklist, tally: tally(items.filter((i) => i.checklistId === checklist.id)) }));
  }, []);
}

/** One checklist and its items in order. `null` once it's known not to exist. */
export function useChecklist(id: string | undefined): { checklist: Checklist; items: ChecklistItem[] } | null | undefined {
  return useLiveQuery(async () => {
    if (!id) return null;
    const checklist = await db.checklists.get(id);
    if (!checklist) return null;
    const items = (await db.checklistItems.where('checklistId').equals(id).toArray()).sort(byOrder);
    return { checklist, items };
  }, [id]);
}

// ---- The buffer plan: offered once on each device -------------------------------------------

const OFFERED_KEY = 'checklistBufferPlanOffered';

/** Whether to offer the buffer plan: not added yet, and not already offered on this device. */
export function useBufferPlanOffer(): boolean | undefined {
  return useLiveQuery(async () => {
    if (await db.settings.get(OFFERED_KEY)) return false;
    return !(await db.checklists.get(BUFFER_PLAN_ID));
  }, []);
}

export async function dismissBufferPlanOffer(): Promise<void> {
  await db.settings.put({ key: OFFERED_KEY, value: true });
}

/**
 * Adds Cassidy's three-month buffer plan. Its ids and timestamp are fixed: adding it on a
 * second device makes the same records, and they are sent with the plan's own (old) time,
 * so they can never overwrite a tick or edit made anywhere else. Anything already here stays.
 */
export async function addBufferPlan(): Promise<void> {
  const { checklist, items } = bufferPlan();
  const added: { tbl: string; ids: string[] } [] = [];
  await db.transaction('rw', db.checklists, db.checklistItems, db.settings, async (tx) => {
    untracked(tx);
    await db.settings.put({ key: OFFERED_KEY, value: true });
    if (!(await db.checklists.get(checklist.id))) {
      await db.checklists.add(checklist);
      added.push({ tbl: 'checklists', ids: [checklist.id] });
    }
    const have = await db.checklistItems.bulkGet(items.map((i) => i.id));
    const fresh = items.filter((_, n) => !have[n]);
    if (fresh.length) {
      await db.checklistItems.bulkAdd(fresh);
      added.push({ tbl: 'checklistItems', ids: fresh.map((i) => i.id) });
    }
  });
  if (isSyncEnabled()) for (const a of added) appOutbox.mark(a.tbl, a.ids, checklist.updatedAt);
}

// ---- Checklists ------------------------------------------------------------------------------

export async function createChecklist(title: string): Promise<string> {
  const id = newId();
  const now = Date.now();
  await db.checklists.add({
    id,
    title: title.trim() || 'New checklist',
    sections: [{ id: newId(), title: 'To do' }],
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

export async function updateChecklist(id: string, edit: { title?: string; note?: string }): Promise<void> {
  const current = await db.checklists.get(id);
  if (!current) return;
  const title = edit.title === undefined ? current.title : edit.title.trim() || current.title;
  const note = edit.note === undefined ? current.note : edit.note.trim() || undefined;
  await db.checklists.put({ ...current, title, note, updatedAt: Date.now() });
}

/** Removes a checklist and its items. Returns a way to put them all back (for Undo). */
export async function deleteChecklist(id: string): Promise<() => Promise<void>> {
  return db.transaction('rw', db.checklists, db.checklistItems, async () => {
    const checklist = await db.checklists.get(id);
    const items = await db.checklistItems.where('checklistId').equals(id).toArray();
    await db.checklistItems.bulkDelete(items.map((i) => i.id));
    await db.checklists.delete(id);
    return () => restore(checklist, items);
  });
}

async function restore(checklist: Checklist | undefined, items: ChecklistItem[]): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.checklists, db.checklistItems, async () => {
    if (checklist) await db.checklists.put({ ...checklist, updatedAt: now });
    if (items.length) await db.checklistItems.bulkPut(items.map((i) => ({ ...i, updatedAt: now })));
  });
}

// ---- Sections --------------------------------------------------------------------------------

export interface SectionEdit {
  title?: string;
  note?: string;
  who?: ChecklistWho | '';
}

function applySectionEdit(section: ChecklistSection, edit: SectionEdit): ChecklistSection {
  const next: ChecklistSection = { ...section };
  if (edit.title !== undefined) next.title = edit.title.trim();
  if (edit.note !== undefined) next.note = edit.note.trim() || undefined;
  if (edit.who !== undefined) next.who = edit.who || undefined;
  return next;
}

async function changeSections(checklistId: string, change: (sections: ChecklistSection[]) => ChecklistSection[]): Promise<void> {
  const current = await db.checklists.get(checklistId);
  if (!current) return;
  await db.checklists.put({ ...current, sections: change(current.sections), updatedAt: Date.now() });
}

export async function addSection(checklistId: string, edit: SectionEdit = {}): Promise<string> {
  const id = newId();
  await changeSections(checklistId, (s) => [...s, applySectionEdit({ id, title: '' }, { title: 'New section', ...edit })]);
  return id;
}

export async function updateSection(checklistId: string, sectionId: string, edit: SectionEdit): Promise<void> {
  await changeSections(checklistId, (s) => s.map((x) => (x.id === sectionId ? applySectionEdit(x, edit) : x)));
}

export async function moveSection(checklistId: string, sectionId: string, by: -1 | 1): Promise<void> {
  await changeSections(checklistId, (s) => {
    const from = s.findIndex((x) => x.id === sectionId);
    const to = from + by;
    if (from < 0 || to < 0 || to >= s.length) return s;
    const next = [...s];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
  });
}

/** Removes a section and its items. Returns a way to put them back where they were. */
export async function deleteSection(checklistId: string, sectionId: string): Promise<() => Promise<void>> {
  return db.transaction('rw', db.checklists, db.checklistItems, async () => {
    const before = await db.checklists.get(checklistId);
    const items = (await db.checklistItems.where('checklistId').equals(checklistId).toArray()).filter((i) => i.sectionId === sectionId);
    await db.checklistItems.bulkDelete(items.map((i) => i.id));
    await changeSections(checklistId, (s) => s.filter((x) => x.id !== sectionId));
    return async () => {
      const current = await db.checklists.get(checklistId);
      const section = before?.sections.find((x) => x.id === sectionId);
      if (current && section && !current.sections.some((x) => x.id === sectionId)) {
        const at = Math.min(before!.sections.indexOf(section), current.sections.length);
        const sections = [...current.sections];
        sections.splice(at, 0, section);
        await restore({ ...current, sections }, items);
      } else await restore(undefined, items);
    };
  });
}

// ---- Items -----------------------------------------------------------------------------------

export interface ItemEdit {
  kind?: ChecklistItemKind;
  title?: string;
  note?: string;
  who?: ChecklistWho | '';
  chips?: string[];
}

function applyItemEdit(item: ChecklistItem, edit: ItemEdit): ChecklistItem {
  const next: ChecklistItem = { ...item };
  if (edit.kind !== undefined) next.kind = edit.kind;
  if (edit.title !== undefined) next.title = edit.title.trim() || item.title || 'Untitled';
  if (edit.note !== undefined) next.note = edit.note.trim() || undefined;
  if (edit.who !== undefined) next.who = edit.who || undefined;
  if (edit.chips !== undefined) next.chips = edit.chips;
  if (next.kind === 'chips') {
    next.chips = next.chips ?? [];
    // Ticks stay on the numbers that are still there.
    next.ticked = (next.ticked ?? []).filter((t) => next.chips!.includes(t));
  }
  if (next.kind === 'task') next.done = !!next.done;
  return next;
}

export async function addItem(checklistId: string, sectionId: string, edit: ItemEdit): Promise<string> {
  const id = newId();
  const now = Date.now();
  const siblings = (await db.checklistItems.where('checklistId').equals(checklistId).toArray()).filter((i) => i.sectionId === sectionId);
  const order = siblings.reduce((max, i) => Math.max(max, i.order), -1) + 1;
  const base: ChecklistItem = { id, checklistId, sectionId, order, kind: 'task', title: '', createdAt: now, updatedAt: now };
  await db.checklistItems.add(applyItemEdit(base, { title: 'Untitled', ...edit }));
  return id;
}

export async function updateItem(id: string, edit: ItemEdit): Promise<void> {
  const current = await db.checklistItems.get(id);
  if (current) await db.checklistItems.put({ ...applyItemEdit(current, edit), updatedAt: Date.now() });
}

/** Moves an item one place up or down inside its section. */
export async function moveItem(id: string, by: -1 | 1): Promise<void> {
  await db.transaction('rw', db.checklistItems, async () => {
    const item = await db.checklistItems.get(id);
    if (!item) return;
    const siblings = (await db.checklistItems.where('checklistId').equals(item.checklistId).toArray())
      .filter((i) => i.sectionId === item.sectionId)
      .sort(byOrder);
    const from = siblings.findIndex((i) => i.id === id);
    const to = from + by;
    if (to < 0 || to >= siblings.length) return;
    [siblings[from], siblings[to]] = [siblings[to], siblings[from]];
    const now = Date.now();
    // Renumber only what moved, so a tick made elsewhere on another item is never overwritten.
    for (const [order, i] of siblings.entries()) if (i.order !== order) await db.checklistItems.update(i.id, { order, updatedAt: now });
  });
}

/** Removes an item. Returns a way to put it back (for Undo). */
export async function deleteItem(id: string): Promise<() => Promise<void>> {
  const item = await db.checklistItems.get(id);
  await db.checklistItems.delete(id);
  return () => restore(undefined, item ? [item] : []);
}

/** Ticks a task, or unticks it. Tapping again is the undo. */
export async function toggleItem(id: string): Promise<void> {
  await db.transaction('rw', db.checklistItems, async () => {
    const item = await db.checklistItems.get(id);
    if (item && item.kind === 'task') await db.checklistItems.update(id, { done: !item.done, updatedAt: Date.now() });
  });
}

/** Ticks one small number of a chips item, or unticks it. */
export async function toggleChip(id: string, chip: string): Promise<void> {
  await db.transaction('rw', db.checklistItems, async () => {
    const item = await db.checklistItems.get(id);
    if (!item || item.kind !== 'chips' || !(item.chips ?? []).includes(chip)) return;
    const ticked = new Set(item.ticked ?? []);
    if (ticked.has(chip)) ticked.delete(chip);
    else ticked.add(chip);
    await db.checklistItems.update(id, { ticked: (item.chips ?? []).filter((c) => ticked.has(c)), updatedAt: Date.now() });
  });
}
