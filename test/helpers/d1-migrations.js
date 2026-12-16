// Keep SQLite trigger bodies together while applying one D1 statement at a time.
export async function applyD1Migration(db, sql) {
  const triggers = [];
  const statements = sql.replace(/^CREATE TRIGGER[\s\S]*?^END;/gm, (trigger) => {
    triggers.push(trigger);
    return `__TRIGGER_${triggers.length - 1}__;`;
  });
  for (const part of statements.replace(/^\s*--.*$/gm, '').split(';').map((part) => part.trim()).filter(Boolean)) {
    const marker = part.match(/^__TRIGGER_(\d+)__$/);
    await db.prepare(marker ? triggers[Number(marker[1])] : part).run();
  }
}
