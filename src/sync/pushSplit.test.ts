import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SupabaseTransport } from './supabase';
import type { PushRow } from './engine';

const row = (id: string): PushRow => ({ tbl: 'assets', id, updated_at: 1, deleted: false, payload: 'x', iv: 'y' });

/** A database that runs out of time on any request of more than `max` rows. */
function client(max: number, error = { code: '57014', message: 'canceling statement due to statement timeout' }) {
  const calls: number[] = [];
  const c = {
    rpc: async (_fn: string, args: { rows: PushRow[] }) => {
      calls.push(args.rows.length);
      return { error: args.rows.length > max ? error : null };
    },
  } as unknown as SupabaseClient;
  return { c, calls };
}

describe('pushing to the sync server', () => {
  it('sends a request again in halves when the database runs out of time', async () => {
    const { c, calls } = client(1);
    await new SupabaseTransport(c).push([row('a'), row('b'), row('c'), row('d')]);
    expect(calls).toEqual([4, 2, 1, 1, 2, 1, 1]);
  });

  it('gives up on a single record that still times out, and on other errors at once', async () => {
    await expect(new SupabaseTransport(client(0).c).push([row('a')])).rejects.toThrow(/timeout/);
    const other = client(0, { code: '42501', message: 'not allowed' });
    await expect(new SupabaseTransport(other.c).push([row('a'), row('b')])).rejects.toThrow('not allowed');
    expect(other.calls).toEqual([2]);
  });
});
