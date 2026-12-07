// @vitest-environment node
//
// Device A and device B, signed in as the same account, syncing through the real
// sync migration on PGlite (real Postgres, in process) with Supabase-like roles,
// auth and row-level security. Uses the app's own SupabaseTransport and SyncEngine;
// only the HTTP layer of supabase-js is replaced by direct SQL.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { YOUriginDB, ensureBuiltIns } from '../../src/db/db';
import { Outbox, type KeyValueStore } from '../../src/sync/outbox';
import { installChangeTracking } from '../../src/sync/tracking';
import { SyncEngine, type RevGap } from '../../src/sync/engine';
import { SupabaseTransport } from '../../src/sync/supabase';
import { createKeyInfo } from '../../src/sync/crypto';
import { newId } from '../../src/domain/text';
import type { ContentItem } from '../../src/domain/types';

const SYNC = readFileSync(new URL('../migrations/20261008000000_yourigin_sync.sql', import.meta.url), 'utf8');

const ANA = '00000000-0000-0000-0000-00000000000a';
const BEN = '00000000-0000-0000-0000-00000000000b';
type User = { id: string; email: string };
const ana: User = { id: ANA, email: 'ana@example.com' };
const ben: User = { id: BEN, email: 'ben@example.com' };

let pg: PGlite;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role anon nologin;
    create role authenticated nologin;
    grant anon, authenticated to current_user;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    grant usage on schema auth to anon, authenticated;
    grant usage on schema public to anon, authenticated;
    insert into auth.users values ('${ANA}', 'ana@example.com'), ('${BEN}', 'ben@example.com');
  `);
  await pg.exec(SYNC);
}, 120_000);

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.exec(`
    reset role;
    delete from public.yourigin_records;
    delete from yourigin_private.yourigin_allowed_users;
    insert into yourigin_private.yourigin_allowed_users values ('ana@example.com');
  `);
});

/** Runs SQL as a signed-in user, the way PostgREST does. */
async function as<T>(who: User, sql: string, params: unknown[] = []): Promise<T[]> {
  await pg.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)`, [
    who.id,
    JSON.stringify({ sub: who.id, email: who.email, role: 'authenticated' }),
  ]);
  await pg.exec('set role authenticated');
  try {
    return (await pg.query<T>(sql, params)).rows;
  } finally {
    await pg.exec('reset role');
  }
}

type Result = { data: unknown; error: { message: string; code?: string } | null };
const fail = (e: unknown): Result => ({ data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code } });

/** Just enough of supabase-js for SupabaseTransport, translated to SQL. */
function clientFor(who: User): SupabaseClient {
  const from = (table: string) => {
    let cols = '*';
    const where: string[] = [];
    const params: unknown[] = [];
    let order = '';
    let limit = '';
    const q = {
      select(c: string) {
        cols = c;
        return q;
      },
      gt: (c: string, v: unknown) => (params.push(v), where.push(`${c} > $${params.length}`), q),
      gte: (c: string, v: unknown) => (params.push(v), where.push(`${c} >= $${params.length}`), q),
      lte: (c: string, v: unknown) => (params.push(v), where.push(`${c} <= $${params.length}`), q),
      in: (c: string, v: unknown[]) => (params.push(v), where.push(`${c} = any($${params.length})`), q),
      order: (c: string, o: { ascending: boolean }) => ((order = ` order by ${c} ${o.ascending ? 'asc' : 'desc'}`), q),
      limit: (n: number) => ((limit = ` limit ${n}`), q),
      then(resolve: (r: Result) => void) {
        const sql = `select ${cols} from public.${table}${where.length ? ` where ${where.join(' and ')}` : ''}${order}${limit}`;
        as(who, sql, params).then((data) => resolve({ data, error: null }), (e) => resolve(fail(e)));
      },
    };
    return q;
  };
  const rpc = async (fn: string, args: { rows: unknown }): Promise<Result> => {
    try {
      const data = await as(who, `select public.${fn}($1::jsonb) as n`, [JSON.stringify(args.rows)]);
      return { data, error: null };
    } catch (e) {
      return fail(e);
    }
  };
  return { from, rpc } as unknown as SupabaseClient;
}

class MemStore implements KeyValueStore {
  m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}

async function device(name: string, who: User, key: CryptoKey) {
  const db = new YOUriginDB(`${name}-${newId()}`);
  const outbox = new Outbox('outbox', new MemStore());
  installChangeTracking(db, outbox, () => true);
  await db.open();
  await ensureBuiltIns(db);
  let cursor = 0;
  let gaps: RevGap[] = [];
  const engine = new SyncEngine(db, outbox, new SupabaseTransport(clientFor(who)), key, {
    get: async () => cursor,
    set: async (r) => void (cursor = r),
    getGaps: async () => gaps,
    setGaps: async (g) => void (gaps = g),
  });
  return { db, outbox, engine };
}

function piece(body: string): ContentItem {
  const at = Date.now();
  return {
    id: newId(),
    title: 'Sync check',
    body,
    type: 'poem',
    status: 'seed',
    tagIds: [],
    notes: '',
    source: { kind: 'capture' },
    keepUnassigned: false,
    archived: false,
    deletedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}

describe('device A → device B, same account, real database', () => {
  it('a record created, updated and deleted on A matches on B (and back)', async () => {
    const { key } = await createKeyInfo('a long sync passphrase');
    const a = await device('laptop', ana, key);
    const b = await device('phone', ana, key);

    // create
    const p = piece('created on device A');
    await a.db.content.add(p);
    await a.engine.syncOnce();
    await b.engine.syncOnce();
    expect(await b.db.content.get(p.id)).toEqual(await a.db.content.get(p.id));

    // update on A
    await a.db.content.update(p.id, { body: 'updated on device A', updatedAt: Date.now() });
    await a.engine.syncOnce();
    await b.engine.syncOnce();
    expect((await b.db.content.get(p.id))?.body).toBe('updated on device A');

    // update on B travels back to A
    await b.db.content.update(p.id, { body: 'updated on device B', updatedAt: Date.now() });
    await b.engine.syncOnce();
    await a.engine.syncOnce();
    expect((await a.db.content.get(p.id))?.body).toBe('updated on device B');

    // delete on A
    await a.db.content.delete(p.id);
    await a.engine.syncOnce();
    await b.engine.syncOnce();
    expect(await b.db.content.get(p.id)).toBeUndefined();
    expect(a.outbox.size + b.outbox.size).toBe(0);

    // the server only ever held ciphertext
    const stored = JSON.stringify(await pg.query('select * from public.yourigin_records').then((r) => r.rows));
    expect(stored).not.toContain('device A');
    expect(stored).not.toContain('device B');
  });

  it('fetches records by exact revision (used to recheck saves that were still in progress)', async () => {
    const { key } = await createKeyInfo('a long sync passphrase');
    const a = await device('laptop', ana, key);
    const p = piece('looked up by revision');
    await a.db.content.add(p);
    await a.engine.syncOnce();
    const [{ rev }] = await pg.query<{ rev: number }>('select rev::int from public.yourigin_records where id = $1', [p.id]).then((r) => r.rows);
    const found = await new SupabaseTransport(clientFor(ana)).pullRevs([rev, rev + 999]);
    expect(found.map((r) => [r.id, r.rev, r.deleted, !!r.payload])).toEqual([[p.id, rev, false, true]]);
    expect(await new SupabaseTransport(clientFor(ben)).pullRevs([rev])).toEqual([]);
  });

  it('another account sees and changes nothing; an account off the allowlist cannot sync', async () => {
    const { key } = await createKeyInfo('a long sync passphrase');
    const a = await device('laptop', ana, key);
    await a.db.content.add(piece('private'));
    await a.engine.syncOnce();

    expect(await as(ben, 'select id from public.yourigin_records')).toEqual([]);
    await as(ben, 'delete from public.yourigin_records');
    expect((await pg.query<{ n: number }>('select count(*)::int as n from public.yourigin_records')).rows[0].n).toBeGreaterThan(0);

    const intruder = await device('other', ben, key);
    await intruder.db.content.add(piece('should not upload'));
    await expect(intruder.engine.syncOnce()).rejects.toThrow(/not allowed/);
  });
});
