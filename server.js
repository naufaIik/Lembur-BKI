'use strict';
/* Server Pengajuan Lembur - BKI Cabang Komersial Surabaya
   Database: Neon Postgres (DATABASE_URL). Butuh Node.js >= 22.13 (disarankan 24 LTS).
   Jalan di Vercel (preset Node.js) maupun Docker/VPS. */
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { neon } = require('@neondatabase/serverless');

const ON_VERCEL = !!process.env.VERCEL;
const PORT = +process.env.PORT || 3000, HOST = process.env.HOST || '0.0.0.0';
// Di Vercel selalu HTTPS dan di belakang proxy tepercaya.
const SECURE = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : ON_VERCEL;
const TRUST_PROXY = process.env.TRUST_PROXY ? process.env.TRUST_PROXY === 'true' : ON_VERCEL;
const SESSION_HOURS = +process.env.SESSION_HOURS || 12;
const MAX_HOURS = { biasa: 4, libur: 8 };
const RATE = { div: 173, m1: 1.5, m2: 2, lb: 1, ll: 4 }; // 1/173 x THP; tarif 1,5x lalu 2x

/* ---- database (Neon, lewat HTTP: cocok untuk serverless) ---- */
const DB_URL = process.env.DATABASE_URL;
if (!DB_URL) console.error('DATABASE_URL belum diset. Hubungkan integrasi Neon atau isi DATABASE_URL.');
const sql = DB_URL ? neon(DB_URL) : null;
const db = () => { if (!sql) throw new Error('DATABASE_URL belum diset'); return sql; };
// Kueri ditulis dengan placeholder "?" lalu diubah menjadi $1, $2, ... untuk Postgres.
const ph = s => { let i = 0; return s.replace(/\?/g, () => '$' + ++i); };
const Q = (s, p = []) => db().query(ph(s), p);
const all = Q;
const get = async (s, p) => (await Q(s, p))[0];
const run = async (s, p = []) => (await db().query(ph(s), p, { fullResults: true })).rowCount;
const batch = (qs, opts) => db().transaction(qs.map(([s, p = []]) => db().query(ph(s), p)), opts);

const uid = () => crypto.randomUUID(), sha = t => crypto.createHash('sha256').update(t).digest('hex');
const hash = pw => { const salt = crypto.randomBytes(16); return 's1$' + salt.toString('hex') + '$' + crypto.scryptSync(pw, salt, 64).toString('hex'); };
const verify = (pw, st) => { const [v, s, h] = String(st).split('$'); if (v !== 's1') return false; const x = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64), y = Buffer.from(h, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const DUMMY = hash('dummy-password');
const audit = (u, aksi, detail) => run('INSERT INTO audit("user",aksi,detail) VALUES(?,?,?)', [u || '-', aksi, detail ? String(detail).slice(0, 500) : null]);
const todayWIB = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });

/* ---- data awal (sekali per instance; idempoten dan aman bila instance berjalan bersamaan) ---- */
const readHolidaySeed = () => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'seed', 'holidays.json'), 'utf8')); }
  catch (e) { console.warn('seed/holidays.json tidak ditemukan/tidak valid; data hari libur awal dilewati.', e.code || e.message); return []; }
};
const seed = async () => {
  const u = process.env.INIT_ADMIN_USER || 'naufal', pw = process.env.INIT_ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const hol = readHolidaySeed();
  const KOOR = [['Koordinator Energi', 'A’an Agus Firmansyah'], ['Koordinator Marine', 'Novan A.'], ['Koordinator Industri', 'Muh. Nasir']];
  const [, admin] = await batch([
    ['SELECT pg_advisory_xact_lock(7311001)'],
    ['INSERT INTO users(id,nama,username,pass_hash,role,must_change) SELECT ?::text,?::text,?::text,?::text,\'super\',1 WHERE NOT EXISTS(SELECT 1 FROM users) ON CONFLICT DO NOTHING RETURNING username',
      [uid(), process.env.INIT_ADMIN_NAME || 'Naufal Insan Kamil', u, hash(pw)]],
    ['INSERT INTO holidays(tanggal,nama,cuti) SELECT * FROM unnest(?::text[],?::text[],?::int[]) WHERE NOT EXISTS(SELECT 1 FROM holidays) ON CONFLICT(tanggal) DO NOTHING',
      [hol.map(h => h.t), hol.map(h => h.n), hol.map(h => (h.c ? 1 : 0))]],
    ['INSERT INTO coordinators(id,jabatan,nama) SELECT * FROM unnest(?::text[],?::text[],?::text[]) WHERE NOT EXISTS(SELECT 1 FROM coordinators)',
      [KOOR.map(() => uid()), KOOR.map(k => k[0]), KOOR.map(k => k[1])]],
    ["INSERT INTO settings(k,v) VALUES('cuti','1') ON CONFLICT(k) DO NOTHING"],
  ]);
  if (admin.length) console.log(`\n=== Akun Super Admin dibuat ===\nusername: ${u}\npassword: ${process.env.INIT_ADMIN_PASSWORD ? '(dari INIT_ADMIN_PASSWORD)' : pw}\nPassword wajib diganti saat login pertama.\n`);
};
let ready = null;
const init = () => (ready ??= seed().catch(e => { ready = null; throw e; }));

/* ---- aturan hari ---- */
const cutiOn = async () => (await get("SELECT v FROM settings WHERE k='cuti'"))?.v !== '0';
const jenisOf = async t => {
  const d = new Date(t + 'T00:00:00Z').getUTCDay(); if (d === 0 || d === 6) return 'libur';
  const h = await get('SELECT cuti FROM holidays WHERE tanggal=?', [t]);
  return h && (!h.cuti || await cutiOn()) ? 'libur' : 'biasa';
};
const jenisIn = (hm, co, t) => { const d = new Date(t + 'T00:00:00Z').getUTCDay(); if (d === 0 || d === 6) return 'libur'; const c = hm.get(t); return c === undefined ? 'biasa' : (!c || co ? 'libur' : 'biasa'); };
// Perhitungan upah lembur HANYA di server, sehingga THP tidak perlu dikirim ke Admin.
const calc = (thp, jenis, dur) => { const lim = jenis === 'libur' ? RATE.ll : RATE.lb, h1 = Math.min(dur, lim), h2 = Math.max(dur - h1, 0); return { jenis, h1, h2, tot: Math.round((h1 * RATE.m1 + h2 * RATE.m2) * (thp / RATE.div)) }; };

/* ---- util HTTP ---- */
class HttpErr extends Error { constructor(c, m) { super(m); this.code = c; } }
const need = (v, name, max = 200) => { if (typeof v !== 'string' || !v.trim()) throw new HttpErr(400, name + ' wajib diisi'); if (v.trim().length > max) throw new HttpErr(400, name + ' terlalu panjang'); return v.trim(); };
const isDate = t => typeof t === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t) && !isNaN(Date.parse(t + 'T00:00:00Z'));
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split(/=(.*)/s).slice(0, 2)).filter(a => a[0]));
const clientIp = req => (TRUST_PROXY && req.headers['x-forwarded-for']) ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress;
const parseJson = buf => { if (!buf.length) return {}; try { return JSON.parse(buf); } catch { throw new HttpErr(400, 'JSON tidak valid'); } };
const readBody = req => {
  // Beberapa runtime sudah membaca body lebih dulu; pakai hasilnya bila ada.
  if (req.readableEnded && req.body !== undefined) {
    const b = req.body; if (Buffer.isBuffer(b) || typeof b === 'string') return Promise.resolve(parseJson(Buffer.from(b)));
    return Promise.resolve(b && typeof b === 'object' ? b : {});
  }
  return new Promise((res, rej) => { let n = 0; const b = []; req.on('data', c => { n += c.length; if (n > 1e5) { rej(new HttpErr(413, 'Data terlalu besar')); req.destroy(); } else b.push(c); }); req.on('end', () => { try { res(parseJson(Buffer.concat(b))); } catch (e) { rej(e); } }); req.on('error', rej); });
};
const sessionUser = async req => {
  const t = cookies(req).sid; if (!t) return null;
  return (await get('SELECT u.id,u.nama,u.username,u.role,u.must_change FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?', [sha(t), Date.now()])) || null;
};
const userOut = r => ({ id: r.id, nama: r.nama, user: r.username, role: r.role, mustChange: !!r.must_change });
const setCookie = (res, v, age) => res.setHeader('Set-Cookie', `sid=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${SECURE ? '; Secure' : ''}`);
// Penghitung gagal login disimpan di database agar berlaku di semua instance serverless.
const locked = async k => {
  const f = await get('SELECT n,until FROM login_fails WHERE k=?', [k]); if (!f) return false;
  if (f.until && Date.now() >= Number(f.until)) { await run('DELETE FROM login_fails WHERE k=?', [k]); return false; }
  return f.n >= 5;
};
const failed = k => run('INSERT INTO login_fails(k,n) VALUES(?,1) ON CONFLICT(k) DO UPDATE SET n=login_fails.n+1, until=CASE WHEN login_fails.n+1>=5 THEN ?::bigint ELSE login_fails.until END', [k, Date.now() + 15 * 60e3]);

/* ---- rute ---- */
const routes = []; const R = (m, re, role, fn) => routes.push({ m, re, role, fn });

R('POST', /^\/api\/login$/, null, async ({ req, res, body }) => {
  const u = String(body.username || '').trim(), p = String(body.password || ''), k = clientIp(req) + '|' + u.toLowerCase();
  if (await locked(k)) throw new HttpErr(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
  const row = await get('SELECT * FROM users WHERE lower(username)=lower(?)', [u]);
  const ok = row ? verify(p, row.pass_hash) : (verify(p, DUMMY), false);
  if (!ok) { await failed(k); await audit(u, 'login_gagal'); throw new HttpErr(401, 'Username atau password salah.'); }
  const now = Date.now(), token = crypto.randomBytes(32).toString('base64url');
  await batch([
    ['DELETE FROM login_fails WHERE k=? OR until<?', [k, now]],
    ['DELETE FROM sessions WHERE expires<?', [now]],
    ['INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)', [sha(token), row.id, now + SESSION_HOURS * 3600e3]],
  ]);
  setCookie(res, token, SESSION_HOURS * 3600); await audit(row.username, 'login');
  return { user: userOut(row) };
});
R('POST', /^\/api\/logout$/, null, async ({ req, res }) => { const t = cookies(req).sid; if (t) await run('DELETE FROM sessions WHERE token=?', [sha(t)]); setCookie(res, '', 0); return { ok: true }; });
R('GET', /^\/api\/me$/, null, ({ user }) => ({ user: user ? userOut(user) : null }));

R('GET', /^\/api\/data$/, 'any', async ({ user }) => {
  const sup = user.role === 'super';
  // Semua kueri dikirim dalam satu permintaan ke Neon.
  const [emp, rec, hol, cuti, koor, adm, warn] = await batch([
    // THP hanya dikirim ke Super Admin. Pengguna lain menerima hasil hitung per pengajuan (jam dan upah).
    [sup ? 'SELECT id,nama,jabatan AS jab,thp FROM employees ORDER BY nama' : 'SELECT id,nama,jabatan AS jab FROM employees ORDER BY nama'],
    ['SELECT o.id,o.employee_id AS emp,o.tanggal AS tgl,o.durasi AS dur,o.wbs,o.perusahaan AS usaha,o.kegiatan AS giat,o.coordinator_id AS koor,o.dibuat_oleh AS "by",o.tgl_pengajuan AS ajuan,e.thp FROM overtime o JOIN employees e ON e.id=o.employee_id ORDER BY o.tanggal,o.created_at'],
    ['SELECT tanggal AS t,nama AS n,cuti AS c FROM holidays ORDER BY tanggal'],
    ["SELECT v FROM settings WHERE k='cuti'"],
    ['SELECT id,jabatan AS jab,nama FROM coordinators ORDER BY seq'],
    [sup ? 'SELECT id,nama,username AS user,role FROM users ORDER BY nama' : 'SELECT 1 WHERE false'],
    [sup ? 'SELECT 1 FROM users WHERE must_change=1 LIMIT 1' : 'SELECT 1 WHERE false'],
  ], { readOnly: true });
  const co = cuti[0]?.v !== '0', hm = new Map(hol.map(h => [h.t, h.c]));
  return {
    emp,
    rec: rec.map(({ thp, ...r }) => ({ ...r, ...calc(thp, jenisIn(hm, co, r.tgl), r.dur) })),
    hol: hol.map(h => h.c ? h : { t: h.t, n: h.n }),
    cuti: co,
    koor,
    adm: sup ? adm : [{ id: user.id, nama: user.nama, user: user.username, role: user.role }],
    warn: sup && warn.length > 0,
  };
});

R('GET', /^\/api\/preview$/, 'any', async ({ user, url }) => {
  const q = url.searchParams, e = await get('SELECT thp FROM employees WHERE id=?', [q.get('emp') || '']); if (!e) throw new HttpErr(404, 'Karyawan tidak ditemukan');
  const t = q.get('tgl'); if (!isDate(t)) throw new HttpErr(400, 'Tanggal tidak valid');
  const jenis = await jenisOf(t), dur = Math.min(Math.max(+q.get('dur') || 0, 0), MAX_HOURS[jenis]), c = calc(e.thp, jenis, dur);
  return { jenis, max: MAX_HOURS[jenis], h1: c.h1, h2: c.h2, tot: c.tot, ...(user.role === 'super' ? { uph: e.thp / RATE.div } : {}) };
});

const empBody = b => { const thp = Math.round(+b.thp); if (!(thp > 0 && thp <= 1e9)) throw new HttpErr(400, 'THP tidak valid'); return [need(b.nama, 'Nama', 100), need(b.jab, 'Jabatan', 100), thp]; };
R('POST', /^\/api\/employees$/, 'super', async ({ user, body }) => { const [n, j, t] = empBody(body), id = uid(); await run('INSERT INTO employees(id,nama,jabatan,thp) VALUES(?,?,?,?)', [id, n, j, t]); await audit(user.username, 'karyawan_tambah', n); return { id }; });
R('PUT', /^\/api\/employees\/([\w-]+)$/, 'super', async ({ user, body, m }) => { const [n, j, t] = empBody(body); if (!await run('UPDATE employees SET nama=?,jabatan=?,thp=? WHERE id=?', [n, j, t, m[1]])) throw new HttpErr(404, 'Karyawan tidak ditemukan'); await audit(user.username, 'karyawan_ubah', n); return { ok: true }; });
R('DELETE', /^\/api\/employees\/([\w-]+)$/, 'super', async ({ user, m }) => { await run('DELETE FROM employees WHERE id=?', [m[1]]); await audit(user.username, 'karyawan_hapus', m[1]); return { ok: true }; });

R('POST', /^\/api\/records$/, 'any', async ({ user, body }) => {
  const emp = await get('SELECT id,nama FROM employees WHERE id=?', [String(body.emp)]); if (!emp) throw new HttpErr(400, 'Karyawan tidak ditemukan');
  if (!isDate(body.tgl)) throw new HttpErr(400, 'Tanggal tidak valid');
  const dur = +body.dur, jenis = await jenisOf(body.tgl), mx = MAX_HOURS[jenis];
  if (!(dur > 0) || Math.round(dur * 4) !== dur * 4) throw new HttpErr(400, 'Durasi tidak valid (kelipatan 0,25 jam)');
  if (dur > mx) throw new HttpErr(400, `Maksimal lembur ${mx} jam pada ${jenis === 'libur' ? 'hari libur' : 'hari biasa'}`);
  const koor = await get('SELECT id FROM coordinators WHERE id=?', [String(body.koor)]); if (!koor) throw new HttpErr(400, 'Koordinator tidak valid');
  const id = uid();
  await run('INSERT INTO overtime(id,employee_id,tanggal,durasi,wbs,perusahaan,kegiatan,coordinator_id,dibuat_oleh,user_id,tgl_pengajuan) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    [id, emp.id, body.tgl, dur, need(body.wbs, 'No. WBS', 60), need(body.usaha, 'Nama perusahaan'), need(body.giat, 'Nama kegiatan'), koor.id, user.nama, user.id, todayWIB()]);
  await audit(user.username, 'lembur_ajukan', `${emp.nama} ${body.tgl} ${dur}j`); return { id };
});
R('DELETE', /^\/api\/records\/([\w-]+)$/, 'super', async ({ user, m }) => { await run('DELETE FROM overtime WHERE id=?', [m[1]]); await audit(user.username, 'lembur_hapus', m[1]); return { ok: true }; });

R('POST', /^\/api\/holidays$/, 'super', async ({ user, body }) => { if (!isDate(body.t)) throw new HttpErr(400, 'Tanggal tidak valid'); await run('INSERT INTO holidays(tanggal,nama,cuti) VALUES(?,?,?) ON CONFLICT(tanggal) DO UPDATE SET nama=EXCLUDED.nama,cuti=EXCLUDED.cuti', [body.t, need(body.n, 'Keterangan', 100), body.c ? 1 : 0]); await audit(user.username, 'libur_tambah', body.t); return { ok: true }; });
R('DELETE', /^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/, 'super', async ({ user, m }) => { await run('DELETE FROM holidays WHERE tanggal=?', [m[1]]); await audit(user.username, 'libur_hapus', m[1]); return { ok: true }; });
R('PUT', /^\/api\/settings\/cuti$/, 'super', async ({ user, body }) => { await run("INSERT INTO settings(k,v) VALUES('cuti',?) ON CONFLICT(k) DO UPDATE SET v=EXCLUDED.v", [body.value ? '1' : '0']); await audit(user.username, 'cuti_bersama', body.value); return { ok: true }; });

R('POST', /^\/api\/coordinators$/, 'super', async ({ user, body }) => { await run('INSERT INTO coordinators(id,jabatan,nama) VALUES(?,?,?)', [uid(), need(body.jab, 'Jabatan', 100), need(body.nama, 'Nama', 100)]); await audit(user.username, 'koordinator_tambah', body.nama); return { ok: true }; });
R('DELETE', /^\/api\/coordinators\/([\w-]+)$/, 'super', async ({ user, m }) => { if ((await get('SELECT COUNT(*)::int AS c FROM coordinators')).c < 2) throw new HttpErr(400, 'Minimal satu koordinator'); await run('DELETE FROM coordinators WHERE id=?', [m[1]]); await audit(user.username, 'koordinator_hapus', m[1]); return { ok: true }; });

R('POST', /^\/api\/users$/, 'super', async ({ user, body }) => {
  const nama = need(body.nama, 'Nama', 100), un = need(body.user, 'Username', 32), pass = String(body.pass || ''), role = body.role === 'super' ? 'super' : 'admin';
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(un)) throw new HttpErr(400, 'Username 3-32 karakter: huruf, angka, titik, strip, garis bawah');
  if (pass.length < 8) throw new HttpErr(400, 'Password minimal 8 karakter');
  const ex = await get('SELECT id FROM users WHERE lower(username)=lower(?)', [un]);
  if (ex) {
    await run('UPDATE users SET nama=?,pass_hash=?,role=CASE WHEN id=? THEN role ELSE ? END,must_change=CASE WHEN id=? THEN must_change ELSE 1 END WHERE id=?', [nama, hash(pass), user.id, role, user.id, ex.id]);
    if (ex.id !== user.id) await run('DELETE FROM sessions WHERE user_id=?', [ex.id]);
    await audit(user.username, 'akun_ubah', un);
  } else { await run('INSERT INTO users(id,nama,username,pass_hash,role,must_change) VALUES(?,?,?,?,?,1)', [uid(), nama, un, hash(pass), role]); await audit(user.username, 'akun_tambah', `${un} (${role})`); }
  return { ok: true };
});
R('DELETE', /^\/api\/users\/([\w-]+)$/, 'super', async ({ user, m }) => { if (m[1] === user.id) throw new HttpErr(400, 'Tidak bisa menghapus akun sendiri'); await run('DELETE FROM users WHERE id=?', [m[1]]); await audit(user.username, 'akun_hapus', m[1]); return { ok: true }; });
R('POST', /^\/api\/password$/, 'any', async ({ req, user, body }) => {
  const row = await get('SELECT * FROM users WHERE id=?', [user.id]), nw = String(body.new || '');
  if (!verify(String(body.old || ''), row.pass_hash)) throw new HttpErr(400, 'Password saat ini salah');
  if (nw.length < 8) throw new HttpErr(400, 'Password baru minimal 8 karakter');
  if (nw === body.old) throw new HttpErr(400, 'Password baru harus berbeda dari yang lama');
  await batch([
    ['UPDATE users SET pass_hash=?,must_change=0 WHERE id=?', [hash(nw), user.id]],
    ['DELETE FROM sessions WHERE user_id=? AND token<>?', [user.id, sha(cookies(req).sid)]],
  ]);
  await audit(user.username, 'password_ganti'); return { ok: true };
});
// Format waktu dipertahankan seperti versi SQLite: "YYYY-MM-DD HH:MM:SS" (UTC).
R('GET', /^\/api\/audit$/, 'super', async () => ({ log: await all(`SELECT to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS') AS at,"user",aksi,detail FROM audit ORDER BY id DESC LIMIT 300`) }));

/* ---- server ---- */
const readPublic = f => { try { return fs.readFileSync(path.join(__dirname, 'public', f)); } catch { return null; } };
const INDEX = readPublic('index.html');
if (!INDEX) console.error('public/index.html tidak ditemukan. Upload folder public/ ke repository.');
const ICONS = { '/favicon.ico': ['image/x-icon', 'favicon.ico'], '/favicon.png': ['image/png', 'favicon.png'], '/apple-touch-icon.png': ['image/png', 'apple-touch-icon.png'] };
for (const k in ICONS) { const b = readPublic(ICONS[k][1]); if (b) ICONS[k][2] = b; else delete ICONS[k]; }
const SEC = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  ...(SECURE ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};
const send = (res, code, obj, headers = {}) => { const b = typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj); res.writeHead(code, { ...SEC, ...headers }); res.end(b); };
const TXT = { 'Content-Type': 'text/plain; charset=utf-8' };

const handler = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      if (!INDEX) return send(res, 503, 'Tampilan aplikasi belum tersedia: file public/index.html tidak ada di server.', TXT);
      return send(res, 200, INDEX, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    }
    if (req.method === 'GET' && ICONS[p]) return send(res, 200, ICONS[p][2], { 'Content-Type': ICONS[p][0], 'Cache-Control': 'public, max-age=86400' });
    if (!p.startsWith('/api/')) return send(res, 404, 'Tidak ditemukan', TXT);
    const J = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    try {
      if (req.method !== 'GET') {
        if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new HttpErr(403, 'Origin tidak diizinkan');
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpErr(415, 'Content-Type harus application/json');
      }
      const rt = routes.map(r => r.m === req.method && { r, m: p.match(r.re) }).find(x => x && x.m);
      if (!rt) throw new HttpErr(404, 'Endpoint tidak ditemukan');
      await init();
      const user = await sessionUser(req);
      if (rt.r.role && !user) throw new HttpErr(401, 'Sesi berakhir. Silakan login lagi.');
      if (rt.r.role === 'super' && user.role !== 'super') throw new HttpErr(403, 'Hanya Super Admin yang boleh melakukan ini.');
      const body = req.method === 'GET' ? {} : await readBody(req);
      return send(res, 200, await rt.r.fn({ req, res, body, user, m: rt.m, url }), J);
    } catch (e) {
      if (e instanceof HttpErr) return send(res, e.code, { error: e.message }, J);
      console.error(e); return send(res, 500, { error: 'Terjadi kesalahan pada server.' }, J);
    }
  } catch (e) { console.error(e); if (!res.headersSent) { res.writeHead(400); res.end(); } }
};

http.createServer(handler).listen(PORT, HOST, () => console.log(`Server berjalan di http://${HOST}:${PORT}  (database: Neon Postgres)`));
