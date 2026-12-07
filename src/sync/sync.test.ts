import { describe, expect, it } from 'vitest';
import { YOUriginDB, ensureBuiltIns } from '../db/db';
import { Outbox, type KeyValueStore } from './outbox';
import { installChangeTracking, SYNC_TABLES } from './tracking';
import { newPortfolio } from '../portfolio/model';
import { needsFullPull, SyncEngine, type PushRow, type RemoteRow, type RevGap, type SyncTransport } from './engine';
import { createKeyInfo, unlockWithPassphrase } from './crypto';
import { newId } from '../domain/text';
import type { ContentItem, Tag } from '../domain/types';

/** In-memory stand-in for the Supabase table + push function (same LWW rule). */
class FakeServer implements SyncTransport {
  rows = new Map<string, RemoteRow>();
  private rev = 0;
  /** When set, the next push gets its revision numbers now but becomes visible only on `release()`, like a slow save. */
  holdNext = false;
  private held: (() => void) | null = null;
  private onHeld: (() => void) | null = null;
  /** Resolves once a push is being held. */
  heldPush = () => new Promise<void>((resolve) => (this.held ? resolve() : (this.onHeld = resolve)));
  async push(rows: PushRow[]) {
    const accepted: RemoteRow[] = [];
    for (const r of rows) {
      const prev = this.rows.get(`${r.tbl}:${r.id}`);
      if (!prev || r.updated_at > prev.updated_at) accepted.push({ ...r, rev: ++this.rev });
    }
    const commit = () => accepted.forEach((r) => this.rows.set(`${r.tbl}:${r.id}`, r));
    if (!this.holdNext) return commit();
    this.holdNext = false;
    await new Promise<void>((resolve) => {
      this.held = () => (commit(), resolve());
      this.onHeld?.();
      this.onHeld = null;
    });
  }
  release() {
    this.held?.();
    this.held = null;
  }
  async pull(after: number, limit: number) {
    return [...this.rows.values()].filter((r) => r.rev > after).sort((a, b) => a.rev - b.rev).slice(0, limit);
  }
  async pullRevs(revs: number[]) {
    return [...this.rows.values()].filter((r) => revs.includes(r.rev));
  }
}

class MemStore implements KeyValueStore {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

async function device(name: string, server: FakeServer, key: CryptoKey) {
  const db = new YOUriginDB(`${name}-${newId()}`);
  const outbox = new Outbox('outbox', new MemStore());
  installChangeTracking(db, outbox, () => true);
  await db.open();
  await ensureBuiltIns(db);
  let cursor = 0;
  let gaps: RevGap[] = [];
  const engine = new SyncEngine(db, outbox, server, key, {
    get: async () => cursor,
    set: async (r) => void (cursor = r),
    getGaps: async () => gaps,
    setGaps: async (g) => void (gaps = g),
  });
  return { db, outbox, engine };
}

function piece(body: string, tagIds: string[] = [], at = Date.now()): ContentItem {
  return {
    id: newId(),
    title: '',
    body,
    type: 'poem',
    status: 'seed',
    tagIds,
    notes: '',
    source: { kind: 'capture' },
    keepUnassigned: false,
    archived: false,
    deletedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}

function tag(name: string, id = newId()): Tag {
  return { id, name, familyId: null, createdAt: 1, updatedAt: 1 };
}

describe('end-to-end encryption', () => {
  it('unlocks only with the right passphrase', async () => {
    const { key, info } = await createKeyInfo('correct horse battery');
    expect(key).toBeTruthy();
    expect(await unlockWithPassphrase('wrong passphrase', info)).toBeNull();
    expect(await unlockWithPassphrase('correct horse battery', info)).not.toBeNull();
  });

  it('never sends readable writing to the server', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const a = await device('a', server, key);
    await a.db.content.add(piece('The ocean does not ask the shore'));
    await a.engine.syncOnce();
    const stored = JSON.stringify([...server.rows.values()]);
    expect(stored).not.toContain('ocean');
    expect(stored).not.toContain('shore');
  });
});

describe('two-device sync', () => {
  it('carries captures, edits and deletes between phone and laptop', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const phone = await device('phone', server, key);
    const laptop = await device('laptop', server, key);

    const p = piece('written on the phone');
    await phone.db.content.add(p);
    await phone.engine.syncOnce();
    await laptop.engine.syncOnce();
    expect((await laptop.db.content.get(p.id))?.body).toBe('written on the phone');

    await laptop.db.content.update(p.id, { body: 'edited on the laptop', updatedAt: Date.now() + 5 });
    await laptop.engine.syncOnce();
    await phone.engine.syncOnce();
    expect((await phone.db.content.get(p.id))?.body).toBe('edited on the laptop');

    await phone.db.content.delete(p.id);
    await phone.engine.syncOnce();
    await laptop.engine.syncOnce();
    expect(await laptop.db.content.get(p.id)).toBeUndefined();

    // Applying remote changes must not queue them to be pushed back.
    expect(laptop.outbox.size).toBe(0);
  });

  it('tracks deletes done through queries (e.g. removing a book)', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const a = await device('a', server, key);
    const b = await device('b', server, key);
    const bookId = newId();
    await a.db.sections.bulkAdd([
      { id: newId(), bookId, title: 'One', order: 0, notes: '', createdAt: 1, updatedAt: 1 },
      { id: newId(), bookId, title: 'Two', order: 1, notes: '', createdAt: 1, updatedAt: 1 },
    ]);
    await a.engine.syncOnce();
    await b.engine.syncOnce();
    expect(await b.db.sections.where('bookId').equals(bookId).count()).toBe(2);
    await a.db.sections.where('bookId').equals(bookId).delete();
    await a.engine.syncOnce();
    await b.engine.syncOnce();
    expect(await b.db.sections.where('bookId').equals(bookId).count()).toBe(0);
  });

  // A piece set to rest (or taken out of a book) and placed back gets a new place with a new
  // id. Whichever way the two ids sort, the other device must end up with the piece in the book.
  for (const [label, oldId, newPlace] of [
    ['new id sorts after the old one', '00000000-old', 'ffffffff-new'],
    ['new id sorts before the old one', 'ffffffff-old', '00000000-new'],
  ] as const) {
    it(`a piece rested and placed back stays in the book on the other device (${label})`, async () => {
      const server = new FakeServer();
      const { key } = await createKeyInfo('pass phrase one');
      const laptop = await device('laptop', server, key);
      const phone = await device('phone', server, key);
      const bookId = newId();
      const p = piece('salt on the window');
      const staying = piece('the other poem');
      await laptop.db.content.bulkAdd([p, staying]);
      await laptop.db.entries.bulkAdd([
        { id: oldId, bookId, sectionId: null, contentId: p.id, order: 0, createdAt: 1, updatedAt: 1 },
        { id: newId(), bookId, sectionId: null, contentId: staying.id, order: 1, createdAt: 1, updatedAt: 1 },
      ]);
      await laptop.engine.syncOnce();
      await phone.engine.syncOnce();
      expect(await phone.db.entries.where('bookId').equals(bookId).count()).toBe(2);

      // On the laptop, while the phone is away: rest it, then place it back.
      await laptop.db.entries.delete(oldId);
      await laptop.db.entries.add({ id: newPlace, bookId, sectionId: null, contentId: p.id, order: 2, createdAt: 5, updatedAt: 5 });
      await laptop.engine.syncOnce();
      await phone.engine.syncOnce();

      const onPhone = await phone.db.entries.where('bookId').equals(bookId).toArray();
      expect(onPhone.map((e) => e.id).sort()).toEqual([newPlace, onPhone.find((e) => e.contentId === staying.id)!.id].sort());
      expect(onPhone.some((e) => e.contentId === p.id)).toBe(true);
      expect(phone.outbox.size).toBe(0);
    });
  }

  it('a piece moved to another book on one device and replaced there on the other does not clash', async () => {
    // The phone has entry X for (book A, piece). The laptop moves X to book B and adds a new
    // entry Y for (book A, piece) in the same sync: both must arrive.
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const laptop = await device('laptop', server, key);
    const phone = await device('phone', server, key);
    const [bookA, bookB] = [newId(), newId()];
    const p = piece('tide');
    await laptop.db.content.add(p);
    await laptop.db.entries.add({ id: 'ffff-x', bookId: bookA, sectionId: null, contentId: p.id, order: 0, createdAt: 1, updatedAt: 1 });
    await laptop.engine.syncOnce();
    await phone.engine.syncOnce();
    await laptop.db.entries.update('ffff-x', { bookId: bookB, updatedAt: 5 });
    await laptop.db.entries.add({ id: '0000-y', bookId: bookA, sectionId: null, contentId: p.id, order: 0, createdAt: 5, updatedAt: 5 });
    await laptop.engine.syncOnce();
    await phone.engine.syncOnce();
    expect((await phone.db.entries.get('ffff-x'))?.bookId).toBe(bookB);
    expect((await phone.db.entries.get('0000-y'))?.bookId).toBe(bookA);
  });

  it('keeps the newer version when both devices edited offline', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const a = await device('a', server, key);
    const b = await device('b', server, key);
    const p = piece('original');
    await a.db.content.add(p);
    await a.engine.syncOnce();
    await b.engine.syncOnce();

    await a.db.content.update(p.id, { body: 'A edit (earlier)' });
    await new Promise((r) => setTimeout(r, 5));
    await b.db.content.update(p.id, { body: 'B edit (later)' });
    await a.engine.syncOnce();
    await b.engine.syncOnce();
    await a.engine.syncOnce();
    expect((await a.db.content.get(p.id))?.body).toBe('B edit (later)');
    expect((await b.db.content.get(p.id))?.body).toBe('B edit (later)');
  });

  it('an edit made after receiving a change wins, even on a device whose clock runs behind', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const laptop = await device('laptop', server, key);
    const phone = await device('phone', server, key);
    const p = piece('original');
    await laptop.db.content.add(p);
    await laptop.engine.syncOnce();
    await phone.engine.syncOnce();

    // The phone's clock is 5 minutes behind the laptop's.
    const realNow = Date.now;
    await laptop.db.content.update(p.id, { body: 'laptop edit' });
    await laptop.engine.syncOnce();
    Date.now = () => realNow() - 5 * 60_000;
    try {
      await phone.engine.syncOnce();
      expect((await phone.db.content.get(p.id))?.body).toBe('laptop edit');
      await phone.db.content.update(p.id, { body: 'phone edit, made afterwards' });
      await phone.engine.syncOnce();
    } finally {
      Date.now = realNow;
    }
    await laptop.engine.syncOnce();
    expect((await laptop.db.content.get(p.id))?.body).toBe('phone edit, made afterwards');
    expect((await phone.db.content.get(p.id))?.body).toBe('phone edit, made afterwards');
  });

  it('a change still being saved while the other device pulls is not skipped', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const laptop = await device('laptop', server, key);
    const phone = await device('phone', server, key);
    await laptop.db.content.add(piece('warm-up'));
    await laptop.engine.syncOnce();
    await phone.engine.syncOnce();

    // The laptop starts a slow save (say, photos)…
    const slow = piece('saved slowly on the laptop');
    await laptop.db.content.add(slow);
    server.holdNext = true;
    const saving = laptop.engine.syncOnce();
    await server.heldPush();
    // …the phone saves something quick and pulls, past the laptop's revision…
    const quick = piece('quick note on the phone');
    await phone.db.content.add(quick);
    await phone.engine.syncOnce();
    await phone.engine.syncOnce();
    // …then the laptop's save finishes.
    server.release();
    await saving;

    await phone.engine.syncOnce();
    expect((await phone.db.content.get(slow.id))?.body).toBe('saved slowly on the laptop');
    await laptop.engine.syncOnce();
    expect((await laptop.db.content.get(quick.id))?.body).toBe('quick note on the phone');
  });

  it('saves the losing offline edit to History instead of losing it', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const a = await device('a', server, key);
    const b = await device('b', server, key);
    const p = piece('original');
    await a.db.content.add(p);
    await a.engine.syncOnce();
    await b.engine.syncOnce();

    await a.db.content.update(p.id, { body: 'my phone wording' }); // not yet synced
    await new Promise((r) => setTimeout(r, 5));
    await b.db.content.update(p.id, { body: 'my laptop wording' });
    await b.engine.syncOnce();
    await a.engine.syncOnce();

    expect((await a.db.content.get(p.id))?.body).toBe('my laptop wording');
    const history = await a.db.revisions.where('contentId').equals(p.id).toArray();
    expect(history.map((h) => h.body)).toContain('my phone wording');
  });

  it('merges a tag created separately on each device', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const a = await device('a', server, key);
    const b = await device('b', server, key);
    const [lowId, highId] = [newId(), newId()].sort();
    await a.db.tags.add(tag('water', lowId));
    await b.db.tags.add(tag('water', highId));
    const pa = piece('from a', [lowId]);
    const pb = piece('from b', [highId]);
    await a.db.content.add(pa);
    await b.db.content.add(pb);

    for (let i = 0; i < 3; i++) {
      await a.engine.syncOnce();
      await b.engine.syncOnce();
    }
    for (const d of [a, b]) {
      const waters = await d.db.tags.where('name').equals('water').toArray();
      expect(waters.map((t) => t.id)).toEqual([lowId]);
      expect((await d.db.content.get(pa.id))?.tagIds).toEqual([lowId]);
      expect((await d.db.content.get(pb.id))?.tagIds).toEqual([lowId]);
    }
  });

  it('first sync on a second device merges both libraries without losing anything', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const laptop = await device('laptop', server, key);
    const phone = await device('phone', server, key);
    const l = piece('laptop poem', [], 1000);
    const ph = piece('phone poem', [], 2000);
    await laptop.db.content.add(l);
    await phone.db.content.add(ph);
    laptop.outbox.clear();
    phone.outbox.clear();
    await laptop.engine.seed();
    await phone.engine.seed();
    await laptop.engine.syncOnce();
    await phone.engine.syncOnce();
    await laptop.engine.syncOnce();
    for (const d of [laptop, phone]) {
      expect((await d.db.content.toArray()).map((c) => c.body).sort()).toEqual(['laptop poem', 'phone poem']);
      expect(await d.db.templates.count()).toBeGreaterThanOrEqual(6);
    }
  });
});

describe('portfolios', () => {
  it('sync between devices, encrypted like the rest of the library', async () => {
    const server = new FakeServer();
    const { key } = await createKeyInfo('pass phrase one');
    const phone = await device('phone', server, key);
    const laptop = await device('laptop', server, key);

    const draft = { ...newPortfolio('professional', 'Ana'), intro: 'Hello from a private draft' };
    await phone.db.portfolios.add(draft);
    await phone.engine.syncOnce();
    for (const r of server.rows.values()) expect(r.payload ?? '').not.toContain('private draft');
    await laptop.engine.syncOnce();
    expect(await laptop.db.portfolios.get(draft.id)).toMatchObject({ intro: 'Hello from a private draft', publication: null });
  });

  it('a device that never synced a newer table pulls everything once', () => {
    expect(needsFullPull(undefined)).toBe(true);
    expect(needsFullPull(SYNC_TABLES.filter((t) => t !== 'portfolios'))).toBe(true);
    expect(needsFullPull([...SYNC_TABLES])).toBe(false);
  });
});

describe('sending pictures', () => {
  /** A server that, like the real one, gives up on requests that take too long: here, more than 2 pictures. */
  class SlowServer extends FakeServer {
    requests: PushRow[][] = [];
    failAfter = Infinity;
    async push(rows: PushRow[]) {
      if (this.requests.length >= this.failAfter) throw new Error('canceling statement due to statement timeout');
      if (rows.filter((r) => r.tbl === 'assets' && r.payload).length > 2) throw new Error('canceling statement due to statement timeout');
      this.requests.push(rows);
      return super.push(rows);
    }
  }
  const picture = (i: number) => ({ id: `pic-${i}`, name: `photo ${i}.webp`, mime: 'image/webp', dataUrl: `data:image/webp;base64,${'A'.repeat(200_000)}${i}`, width: 1600, height: 2000, bytes: 150_000, createdAt: i, updatedAt: i });

  it('sends a book full of photos a few pictures at a time, so none is too slow for the server', async () => {
    const server = new SlowServer();
    const { key } = await createKeyInfo('pass phrase one');
    const laptop = await device('laptop', server, key);
    const phone = await device('phone', server, key);
    await laptop.db.assets.bulkAdd(Array.from({ length: 9 }, (_, i) => picture(i)));
    await laptop.db.content.add(piece('the poem on the photo'));
    await laptop.engine.syncOnce();
    expect(laptop.outbox.size).toBe(0);
    for (const r of server.requests) {
      expect(r.filter((x) => x.tbl === 'assets').length).toBeLessThanOrEqual(2);
      expect(r.reduce((n, x) => n + (x.payload?.length ?? 0), 0)).toBeLessThanOrEqual(1_000_000);
    }
    await phone.engine.syncOnce();
    expect(await phone.db.assets.count()).toBe(9);
  });

  it('keeps what got through when a later request fails, and carries on from there next time', async () => {
    const server = new SlowServer();
    const { key } = await createKeyInfo('pass phrase one');
    const laptop = await device('laptop', server, key);
    await laptop.db.assets.bulkAdd(Array.from({ length: 6 }, (_, i) => picture(i)));
    server.failAfter = 1;
    await expect(laptop.engine.syncOnce()).rejects.toThrow(/timeout/);
    expect(laptop.outbox.size).toBe(4);
    server.failAfter = Infinity;
    const sentBefore = server.requests.flat().length;
    await laptop.engine.syncOnce();
    expect(laptop.outbox.size).toBe(0);
    // Only the four that were still waiting went out the second time.
    expect(server.requests.flat().length - sentBefore).toBe(4);
  });
});
