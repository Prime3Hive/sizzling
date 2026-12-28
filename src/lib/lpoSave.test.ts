import { describe, expect, it } from 'vitest';
import { addLpoItems, replaceLpoItems } from './lpoSave';

// A tiny stand-in for the two tables, with switchable refusals.
function fake(refuse: { insert?: boolean; remove?: boolean } = {}) {
  let rows = [{ id: 'old1', lpo_id: 'L', item_name: 'Rice' }, { id: 'old2', lpo_id: 'L', item_name: 'Oil' }];
  const orders = new Set(['L']);
  let n = 0;
  const db = {
    from: (table: string) => ({
      insert: (items: any[]) => {
        const made = refuse.insert ? [] : items.map((i) => ({ ...i, id: `new${++n}` }));
        rows = [...rows, ...made];
        const res = { data: made.map((r) => ({ id: r.id })), error: refuse.insert ? new Error('refused') : null };
        return { ...res, select: () => Promise.resolve(res) };
      },
      delete: () => {
        const run = (keep: (r: any) => boolean) => {
          if (refuse.remove) return Promise.resolve({ error: new Error('not allowed') });
          rows = rows.filter(keep);
          return Promise.resolve({ error: null });
        };
        return {
          in: (_c: string, ids: string[]) => run((r) => !ids.includes(r.id)),
          eq: (_c: string, id: string) => {
            if (table === 'lpos') { orders.delete(id); return Promise.resolve({ error: null }); }
            return { not: (_a: string, _b: string, list: string) => run((r) => r.lpo_id !== id || list.slice(1, -1).split(',').includes(r.id)) };
          },
        };
      },
    }),
  };
  return { db, names: () => rows.map((r) => r.item_name), orders };
}
const line = { lpo_id: 'L', item_name: 'Beans' };
const headerOk = () => Promise.resolve({ error: null });

describe('saving order lines', () => {
  it('replaces the lines', async () => {
    const f = fake();
    await replaceLpoItems(f.db, 'L', [line], headerOk);
    expect(f.names()).toEqual(['Beans']);
  });
  it('keeps the old lines, and leaves the order alone, when a new line is refused', async () => {
    const f = fake({ insert: true });
    let headerSaved = false;
    await expect(replaceLpoItems(f.db, 'L', [line], () => { headerSaved = true; return headerOk(); })).rejects.toThrow('refused');
    expect(f.names()).toEqual(['Rice', 'Oil']);
    expect(headerSaved).toBe(false);
  });
  it('puts the lines back as they were when the order itself is refused', async () => {
    const f = fake();
    await expect(replaceLpoItems(f.db, 'L', [line], () => Promise.resolve({ error: new Error('no') }))).rejects.toThrow('no');
    expect(f.names()).toEqual(['Rice', 'Oil']);
  });
  it('says so when the old lines could not be removed', async () => {
    const f = fake({ remove: true });
    await expect(replaceLpoItems(f.db, 'L', [line], headerOk)).rejects.toThrow(/lists both/);
  });
  it('refuses to empty an order', async () => {
    const f = fake();
    await expect(replaceLpoItems(f.db, 'L', [], headerOk)).rejects.toThrow(/at least one/);
    expect(f.names()).toEqual(['Rice', 'Oil']);
  });
  it('removes a new order whose lines were refused', async () => {
    const f = fake({ insert: true });
    await expect(addLpoItems(f.db, 'L', [line])).rejects.toThrow('refused');
    expect(f.orders.has('L')).toBe(false);
  });
});
