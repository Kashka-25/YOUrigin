import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, SCHEMA_VERSION, YOUriginDB } from './db';
import {
  addBufferPlan,
  addItem,
  addSection,
  createChecklist,
  deleteChecklist,
  deleteItem,
  deleteSection,
  moveItem,
  moveSection,
  toggleChip,
  toggleItem,
  updateChecklist,
  updateItem,
  updateSection,
} from './checklists';
import { exportBackup } from './backup';
import { SYNC_TABLES } from '../sync/tracking';
import { appOutbox, setSyncEnabled } from '../sync/runtime';
import { BUFFER_PLAN_AT, BUFFER_PLAN_ID } from '../checklists/bufferPlan';
import { byOrder, chipsText, parseChips, tally } from '../checklists/model';
import { newId } from '../domain/text';

beforeEach(async () => {
  await Promise.all([db.checklists.clear(), db.checklistItems.clear(), db.settings.clear()]);
});

const itemsOf = async (checklistId: string, sectionId?: string) =>
  (await db.checklistItems.where('checklistId').equals(checklistId).toArray())
    .filter((i) => !sectionId || i.sectionId === sectionId)
    .sort(byOrder);

describe('the three-month buffer plan', () => {
  it('is added with every section and item, nothing ticked', async () => {
    await addBufferPlan();
    const plan = (await db.checklists.get(BUFFER_PLAN_ID))!;
    expect(plan.title).toBe('Your three-month buffer (January to March 2027)');
    expect(plan.sections.map((s) => [s.who, s.title])).toEqual([
      ['you', 'Write your poem lines'],
      ['you', 'Film in three sessions'],
      ['you', 'Make five decisions'],
      ['claude', 'What Claude prepares'],
    ]);
    const items = await itemsOf(BUFFER_PLAN_ID);
    expect(tally(items)).toEqual({ done: 0, total: 46 });
    const film = await itemsOf(BUFFER_PLAN_ID, 'film');
    expect(film.map((i) => i.title)).toEqual([
      'Session 1 · Launch',
      'YOU beta call',
      'Wandering beta call',
      'Voice over the YOU tour video',
      'Session 2 · Apps and you',
      'App Shorts',
      'Talking heads',
      'Session 3 · Poems aloud',
      'Poem readings',
    ]);
    expect((await itemsOf(BUFFER_PLAN_ID, 'lines'))[0].chips).toEqual(['1–12', '13–24', '25–36', '37–48', '49–60', '61–72', '73–84']);
    expect(film.find((i) => i.title === 'Poem readings')?.chips).toHaveLength(12);
  });

  it('adding it again (or on a second device) never duplicates it or undoes a tick', async () => {
    await addBufferPlan();
    await toggleItem(`${BUFFER_PLAN_ID}-metricool`);
    await toggleChip(`${BUFFER_PLAN_ID}-app-shorts`, '3');
    await addBufferPlan();
    expect(await db.checklists.count()).toBe(1);
    expect(await db.checklistItems.count()).toBe(22);
    expect((await db.checklistItems.get(`${BUFFER_PLAN_ID}-metricool`))?.done).toBe(true);
    expect((await db.checklistItems.get(`${BUFFER_PLAN_ID}-app-shorts`))?.ticked).toEqual(['3']);
  });

  it("is sent for sync with the plan's own old time, so real edits elsewhere always win", async () => {
    appOutbox.clear();
    setSyncEnabled(true);
    try {
      await addBufferPlan();
      expect(appOutbox.get('checklists', BUFFER_PLAN_ID)?.at).toBe(BUFFER_PLAN_AT);
      expect(appOutbox.get('checklistItems', `${BUFFER_PLAN_ID}-metricool`)?.at).toBe(BUFFER_PLAN_AT);
      // A real tick goes through the normal tracked path, stamped now, so it wins everywhere.
      await toggleItem(`${BUFFER_PLAN_ID}-metricool`);
      expect(appOutbox.get('checklistItems', `${BUFFER_PLAN_ID}-metricool`)!.at).toBeGreaterThan(BUFFER_PLAN_AT);
      expect(appOutbox.get('checklistItems', `${BUFFER_PLAN_ID}-lines`)?.at).toBe(BUFFER_PLAN_AT);
    } finally {
      setSyncEnabled(false);
      appOutbox.clear();
    }
  });
});

describe('ticking', () => {
  it('ticks and unticks a task, and each small number on its own', async () => {
    await addBufferPlan();
    const id = `${BUFFER_PLAN_ID}-you-beta-call`;
    await toggleItem(id);
    expect((await db.checklistItems.get(id))?.done).toBe(true);
    await toggleItem(id);
    expect((await db.checklistItems.get(id))?.done).toBe(false);

    const lines = `${BUFFER_PLAN_ID}-lines`;
    await toggleChip(lines, '25–36');
    await toggleChip(lines, '1–12');
    expect((await db.checklistItems.get(lines))?.ticked).toEqual(['1–12', '25–36']);
    await toggleChip(lines, '1–12');
    await toggleChip(lines, 'not a chip');
    expect((await db.checklistItems.get(lines))?.ticked).toEqual(['25–36']);
    expect(tally(await itemsOf(BUFFER_PLAN_ID, 'lines'))).toEqual({ done: 1, total: 7 });
  });

  it('headings hold nothing to tick', async () => {
    await addBufferPlan();
    await toggleItem(`${BUFFER_PLAN_ID}-session-1`);
    expect((await db.checklistItems.get(`${BUFFER_PLAN_ID}-session-1`))?.done).toBeUndefined();
  });
});

describe('making and changing checklists', () => {
  it('creates, renames and removes a checklist, and Undo brings it all back', async () => {
    const id = await createChecklist('  Spring plan ');
    const list = (await db.checklists.get(id))!;
    expect(list.title).toBe('Spring plan');
    await updateChecklist(id, { title: '   ' });
    expect((await db.checklists.get(id))?.title).toBe('Spring plan');
    await updateChecklist(id, { title: 'Summer plan' });
    const item = await addItem(id, list.sections[0].id, { title: 'Book the hall' });
    const undo = await deleteChecklist(id);
    expect(await db.checklists.get(id)).toBeUndefined();
    expect(await db.checklistItems.get(item)).toBeUndefined();
    await undo();
    expect((await db.checklists.get(id))?.title).toBe('Summer plan');
    expect((await db.checklistItems.get(item))?.title).toBe('Book the hall');
  });

  it('adds, edits, reorders and removes sections', async () => {
    const id = await createChecklist('Plan');
    const first = (await db.checklists.get(id))!.sections[0].id;
    const second = await addSection(id, { title: 'Later', who: 'claude' });
    await updateSection(id, second, { note: 'When the clips are in', who: '' });
    await moveSection(id, second, -1);
    let sections = (await db.checklists.get(id))!.sections;
    expect(sections.map((s) => s.id)).toEqual([second, first]);
    expect(sections[0]).toMatchObject({ title: 'Later', note: 'When the clips are in' });
    expect(sections[0].who).toBeUndefined();
    await moveSection(id, second, -1);
    expect((await db.checklists.get(id))!.sections[0].id).toBe(second);

    const item = await addItem(id, second, { title: 'Edit' });
    const undo = await deleteSection(id, second);
    expect((await db.checklists.get(id))!.sections.map((s) => s.id)).toEqual([first]);
    expect(await db.checklistItems.get(item)).toBeUndefined();
    await undo();
    sections = (await db.checklists.get(id))!.sections;
    expect(sections.map((s) => s.id)).toEqual([second, first]);
    expect(await db.checklistItems.get(item)).toBeDefined();
  });

  it('adds items at the end, edits, moves and removes them', async () => {
    const id = await createChecklist('Plan');
    const section = (await db.checklists.get(id))!.sections[0].id;
    const a = await addItem(id, section, { title: 'A' });
    const b = await addItem(id, section, { title: 'B', note: 'one line', who: 'you' });
    const c = await addItem(id, section, { kind: 'chips', title: 'Shorts', chips: parseChips('4') });
    expect((await itemsOf(id)).map((i) => i.id)).toEqual([a, b, c]);
    await moveItem(c, -1);
    await moveItem(a, -1); // already first
    expect((await itemsOf(id)).map((i) => i.id)).toEqual([a, c, b]);

    await toggleChip(c, '2');
    await toggleChip(c, '4');
    await updateItem(c, { chips: parseChips('3') });
    expect((await db.checklistItems.get(c))?.ticked).toEqual(['2']);
    await updateItem(b, { title: ' ', note: '', who: '' });
    expect(await db.checklistItems.get(b)).toMatchObject({ title: 'B', note: undefined, who: undefined });

    const undo = await deleteItem(a);
    expect(await db.checklistItems.get(a)).toBeUndefined();
    await undo();
    expect((await itemsOf(id)).map((i) => i.id)).toEqual([a, c, b]);
  });

  it('reads the small numbers the way they are typed', () => {
    expect(parseChips('6')).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(parseChips(' 1–12, 13–24 ,, ')).toEqual(['1–12', '13–24']);
    expect(chipsText(parseChips('6'))).toBe('6');
    expect(chipsText(['1–12', '13–24'])).toBe('1–12, 13–24');
  });
});

describe('storage', () => {
  it('sync to every device and are kept in backups', async () => {
    expect(SYNC_TABLES).toContain('checklists');
    expect(SYNC_TABLES).toContain('checklistItems');
    await addBufferPlan();
    const backup = await exportBackup();
    expect(backup.tables.checklists).toHaveLength(1);
    expect(backup.tables.checklistItems).toHaveLength(22);
  });

  it('upgrading from version 11 keeps everything and adds empty checklists', async () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(12);
    const name = `upgrade-${newId()}`;
    const old = new Dexie(name);
    old.version(110).stores({ posts: 'id, updatedAt, status, scheduledAt, world, *pieceIds', postAccounts: 'id, updatedAt' });
    await old.open();
    await old.table('posts').add({ id: 'keep', updatedAt: 1, status: 'draft', scheduledAt: null, world: 'healing', pieceIds: [] });
    old.close();
    const upgraded = new YOUriginDB(name);
    await upgraded.open();
    expect((await upgraded.posts.get('keep'))?.status).toBe('draft');
    expect(await upgraded.checklists.count()).toBe(0);
    expect(await upgraded.checklistItems.count()).toBe(0);
    upgraded.close();
    await Dexie.delete(name);
  });
});
