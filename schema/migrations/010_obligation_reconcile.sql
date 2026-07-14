-- Add category to obligations so reconciled transactions get auto-categorized
ALTER TABLE obligations ADD COLUMN categoryId INTEGER REFERENCES categories(id);

-- Link a transaction to the obligation it paid (set by auto-reconcile or manually)
ALTER TABLE transactions ADD COLUMN obligationId INTEGER REFERENCES obligations(id);
