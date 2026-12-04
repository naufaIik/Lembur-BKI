-- Skema Postgres (Neon) untuk Pengajuan Lembur BKI.
-- Idempoten: aman dijalankan berulang (`npm run db:migrate`).

CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, nama TEXT NOT NULL, username TEXT NOT NULL, pass_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('super','admin')), must_change INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username ON users(lower(username));
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS employees(id TEXT PRIMARY KEY, nama TEXT NOT NULL, jabatan TEXT NOT NULL, thp INTEGER NOT NULL CHECK(thp>0));
CREATE TABLE IF NOT EXISTS coordinators(id TEXT PRIMARY KEY, jabatan TEXT NOT NULL, nama TEXT NOT NULL, seq BIGINT GENERATED ALWAYS AS IDENTITY);
CREATE TABLE IF NOT EXISTS holidays(tanggal TEXT PRIMARY KEY, nama TEXT NOT NULL, cuti INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS overtime(id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE, tanggal TEXT NOT NULL, durasi DOUBLE PRECISION NOT NULL CHECK(durasi>0), wbs TEXT NOT NULL, perusahaan TEXT NOT NULL, kegiatan TEXT NOT NULL, coordinator_id TEXT, dibuat_oleh TEXT NOT NULL, user_id TEXT, tgl_pengajuan TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp());
CREATE INDEX IF NOT EXISTS ix_ot_tgl ON overtime(tanggal);
CREATE INDEX IF NOT EXISTS ix_ot_emp ON overtime(employee_id);
CREATE TABLE IF NOT EXISTS audit(id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), "user" TEXT, aksi TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS login_fails(k TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until BIGINT);
