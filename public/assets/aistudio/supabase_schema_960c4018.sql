-- ============================================================================
-- SKEMA DATABASE LENGKAP APLIKASI POS DONET CELL
-- Kompatibel untuk: Supabase (PostgreSQL Cloud) & PostgreSQL Lokal (Laragon)
-- ============================================================================

-- 1. Tabel Utama State Aplikasi POS (Multi-Tenant Sync JSONB)
CREATE TABLE IF NOT EXISTS donet_cell_state (
    id TEXT PRIMARY KEY,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    version BIGINT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_donet_cell_state_updated_at
    ON donet_cell_state (updated_at DESC);

-- 2. Tabel Pencatatan Setoran Toko (Terisolasi dari Kas Utama / Saldo)
CREATE TABLE IF NOT EXISTS setoran_toko (
    id BIGSERIAL PRIMARY KEY,
    nomor_setoran TEXT NOT NULL UNIQUE,
    tenant_id TEXT NOT NULL DEFAULT 'DEFAULT',
    toko TEXT NOT NULL,
    tanggal DATE NOT NULL,
    jam TIME NOT NULL,
    waktu_setoran TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    kasir TEXT NOT NULL,
    rincian_pecahan JSONB NOT NULL DEFAULT '[]'::jsonb,
    total_setoran BIGINT NOT NULL DEFAULT 0 CHECK (total_setoran >= 0),
    catatan TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_setoran_toko_tanggal
    ON setoran_toko (tanggal DESC, jam DESC);
CREATE INDEX IF NOT EXISTS idx_setoran_toko_toko
    ON setoran_toko (toko);
CREATE INDEX IF NOT EXISTS idx_setoran_toko_tenant_tgl
    ON setoran_toko (tenant_id, tanggal DESC);

-- 3. Tabel Pencatatan Hitung Kas Laci (Terisolasi dari Kas Utama / Saldo)
CREATE TABLE IF NOT EXISTS kas_laci (
    id BIGSERIAL PRIMARY KEY,
    nomor_hitung TEXT NOT NULL UNIQUE,
    tenant_id TEXT NOT NULL DEFAULT 'DEFAULT',
    toko TEXT NOT NULL,
    tanggal DATE NOT NULL,
    jam TIME NOT NULL,
    waktu_hitung TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    kasir TEXT NOT NULL,
    rincian_pecahan JSONB NOT NULL DEFAULT '[]'::jsonb,
    total_kas_laci BIGINT NOT NULL DEFAULT 0 CHECK (total_kas_laci >= 0),
    catatan TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Tersimpan',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kas_laci_tanggal
    ON kas_laci (tanggal DESC, jam DESC);
CREATE INDEX IF NOT EXISTS idx_kas_laci_toko
    ON kas_laci (toko);
CREATE INDEX IF NOT EXISTS idx_kas_laci_tenant_tgl
    ON kas_laci (tenant_id, tanggal DESC);

-- 4. Row Level Security (RLS)
-- Di Supabase, mengaktifkan RLS + policy untuk role anon & authenticated.
-- Di PostgreSQL lokal (Laragon), role anon tidak ada sehingga RLS dilewati agar query lokal lancar.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        ALTER TABLE donet_cell_state ENABLE ROW LEVEL SECURITY;
        ALTER TABLE setoran_toko ENABLE ROW LEVEL SECURITY;
        ALTER TABLE kas_laci ENABLE ROW LEVEL SECURITY;

        DROP POLICY IF EXISTS "donet_cell_state_all_access" ON donet_cell_state;
        CREATE POLICY "donet_cell_state_all_access"
            ON donet_cell_state FOR ALL TO anon, authenticated
            USING (true) WITH CHECK (true);

        DROP POLICY IF EXISTS "setoran_toko_all_access" ON setoran_toko;
        CREATE POLICY "setoran_toko_all_access"
            ON setoran_toko FOR ALL TO anon, authenticated
            USING (true) WITH CHECK (true);

        DROP POLICY IF EXISTS "kas_laci_all_access" ON kas_laci;
        CREATE POLICY "kas_laci_all_access"
            ON kas_laci FOR ALL TO anon, authenticated
            USING (true) WITH CHECK (true);
    ELSE
        ALTER TABLE donet_cell_state DISABLE ROW LEVEL SECURITY;
        ALTER TABLE setoran_toko DISABLE ROW LEVEL SECURITY;
        ALTER TABLE kas_laci DISABLE ROW LEVEL SECURITY;
    END IF;
END $$;
