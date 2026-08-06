// Returns an object of machine-owned fields that changed, or null if nothing to update.
// User-owned fields (categoryId, reviewStatus, memo, goal/obligation links) are never touched.
export function getMachineUpdates(existing, incoming, normalizedMerchant) {
  const updates = {};

  if (existing.postedDate !== incoming.postedDate)
    updates.postedDate = incoming.postedDate;

  if (existing.amountCents !== incoming.amountCents)
    updates.amountCents = incoming.amountCents;

  if ((existing.merchant ?? null) !== (incoming.merchant ?? null))
    updates.merchant = incoming.merchant ?? null;

  if (existing.normalizedMerchant !== normalizedMerchant)
    updates.normalizedMerchant = normalizedMerchant;

  if ((existing.rawDescription ?? null) !== (incoming.rawDescription ?? null))
    updates.rawDescription = incoming.rawDescription ?? null;

  const incomingPending = incoming.isPending ? 1 : 0;
  if (existing.isPending !== incomingPending)
    updates.isPending = incomingPending;

  if (Object.keys(updates).length === 0) return null;

  updates.rawImportData = JSON.stringify(incoming);
  return updates;
}
