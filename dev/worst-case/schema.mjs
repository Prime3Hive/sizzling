// Tables, columns, foreign keys and allowed values, read from the generated
// types and the migrations. No database is contacted.
import fs from 'node:fs';
import path from 'node:path';

export function readSchema(root) {
  const tables = {};
  const col = (t, c, info) => {
    tables[t] ??= {};
    tables[t][c] = { ...(tables[t][c] ?? {}), ...Object.fromEntries(Object.entries(info).filter(([, v]) => v != null)) };
  };

  const ts = fs.readFileSync(path.join(root, 'src/integrations/supabase/types.ts'), 'utf8').replace(/\r\n/g, '\n');
  const enums = {};
  const enumBlock = /Enums: \{\n([\s\S]*?)\n {4}\}/.exec(ts)?.[1] ?? '';
  for (const m of enumBlock.matchAll(/(\w+):([^:]*?)(?=\n\s+\w+:|$)/g)) enums[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  for (const m of ts.matchAll(/\n {6}(\w+): \{\n {8}Row: \{\n([\s\S]*?)\n {8}\}([\s\S]*?)\n {6}\}/g)) {
    for (const c of m[2].matchAll(/^\s+(\w+): (.+)$/gm)) {
      const en = /\["(\w+)"\]\s*(\| null)?$/.exec(c[2]);
      col(m[1], c[1], { type: /number/.test(c[2]) ? 'numeric' : /boolean/.test(c[2]) ? 'boolean' : /Json/.test(c[2]) ? 'jsonb' : /\[\]/.test(c[2]) ? 'text[]' : 'text', nullable: /null/.test(c[2]), values: en ? enums[en[1]] : null });
    }
    for (const r of m[3].matchAll(/columns: \["(\w+)"\][\s\S]*?referencedRelation: "(\w+)"/g)) if (r[2] !== 'users') col(m[1], r[1], { ref: r[2] });
  }

  const dir = path.join(root, 'supabase/migrations');
  const column = (t, line) => {
    const m = /^"?(\w+)"?\s+((?:public\.)?[a-z_]+(?:\s*\([\d,\s]+\))?(?:\s+(?:with|without) time zone)?(?:\[\])?)/i.exec(line.trim());
    if (!m || /^(constraint|primary|unique|foreign|check|exclude|like)$/i.test(m[1])) return;
    const vals = /CHECK\s*\([^)]*?\bIN\s*\(([^)]+)\)/i.exec(line)?.[1];
    const ref = /REFERENCES\s+(?:(auth|public)\.)?"?(\w+)/i.exec(line);
    col(t, m[1], {
      type: m[2].toLowerCase().replace('public.', ''),
      nullable: !/NOT NULL|PRIMARY KEY/i.test(line),
      values: vals && /'/.test(vals) ? [...vals.matchAll(/'([^']*)'/g)].map((x) => x[1]) : enums[m[2].toLowerCase().replace('public.', '')] ?? null,
      ref: ref ? (ref[1] === 'auth' ? 'users' : ref[2]) : null,
    });
  };
  const split = (s) => {           // at commas outside brackets and quotes
    const out = []; let d = 0, q = false, cur = '';
    for (const ch of s) {
      if (ch === "'") q = !q;
      if (!q && ch === '(') d++; if (!q && ch === ')') d--;
      if (ch === ',' && !d && !q) { out.push(cur); cur = ''; } else cur += ch;
    }
    return [...out, cur];
  };
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').replace(/--.*$/gm, '');
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?"?(\w+)"?\s*\(([\s\S]*?)\n\s*\)\s*;/gi)) for (const l of split(m[2])) column(m[1], l);
    for (const m of sql.matchAll(/ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(?:public\.)?"?(\w+)"?\s+([\s\S]*?);/gi)) {
      for (const l of split(m[2])) { const a = /^\s*ADD COLUMN\s+(?:IF NOT EXISTS\s+)?([\s\S]+)/i.exec(l); if (a) column(m[1], a[1]); }
      const chk = /CHECK\s*\(\s*"?(\w+)"?(?:::text)?\s+(?:IN\s*\(|=\s*ANY\s*\(ARRAY\[)([^)\]]+)/i.exec(m[2]);
      if (chk && tables[m[1]]?.[chk[1]]) col(m[1], chk[1], { values: [...chk[2].matchAll(/'([^']*)'/g)].map((x) => x[1]) });
    }
  }
  return tables;
}
