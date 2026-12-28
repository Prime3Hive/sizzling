// Saving a purchase order's lines without ever losing them.
//
// An edit used to delete the old lines and then add the new ones, and did not
// look at the result: a refused line (wrong unit, an item on the selling list)
// left the order empty. The new lines now go in first, and the old ones are
// removed only once everything else has been accepted.

type Result = { data?: any; error: any };

/** Replace an order's lines. `saveHeader` runs after the new lines are accepted. */
export async function replaceLpoItems(
  db: any, lpoId: string, items: Record<string, unknown>[], saveHeader: () => PromiseLike<Result>,
): Promise<void> {
  if (items.length === 0) throw new Error('Add at least one item to the order.');

  const added: Result = await db.from('lpo_items').insert(items).select('id');
  if (added.error) throw added.error;
  const newIds: string[] = (added.data ?? []).map((r: { id: string }) => r.id);
  if (newIds.length !== items.length) throw new Error('The order lines could not be confirmed. Reopen the order and check it.');

  const header = await saveHeader();
  if (header.error) {
    await db.from('lpo_items').delete().in('id', newIds);
    throw header.error;
  }

  const removed: Result = await db.from('lpo_items').delete().eq('lpo_id', lpoId).not('id', 'in', `(${newIds.join(',')})`);
  if (removed.error) {
    throw new Error(`The new lines were saved but the old ones could not be removed, so the order lists both. Reopen it and remove the extra lines. (${removed.error.message})`);
  }
}

/** Add the lines of an order just created; if they are refused, take the empty order away again. */
export async function addLpoItems(db: any, lpoId: string, items: Record<string, unknown>[]): Promise<void> {
  const { error } = await db.from('lpo_items').insert(items) as Result;
  if (!error) return;
  await db.from('lpos').delete().eq('id', lpoId);
  throw error;
}
