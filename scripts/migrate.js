'use strict';
/* Membuat tabel di Neon dari db/schema.sql. Idempoten: aman dijalankan berulang.
   Pemakaian: npm run db:migrate   (butuh DATABASE_URL) */
const fs = require('node:fs'), path = require('node:path');
const { neon } = require('@neondatabase/serverless');

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL belum diset.'); process.exit(1); }
const sql = neon(process.env.DATABASE_URL);
const statements = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8')
  .split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
  .split(';').map(s => s.trim()).filter(Boolean);

(async () => {
  for (const s of statements) await sql.query(s);
  console.log(`Skema siap (${statements.length} perintah).`);
})().catch(e => { console.error(e); process.exit(1); });
