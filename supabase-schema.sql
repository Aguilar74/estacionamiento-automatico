-- ============================================================================
-- SCHEMA COMPLETO - SISTEMA DE ESTACIONAMIENTO AUTOMÁTICO IoT (SMARTPARK)
-- Proyecto Supabase: https://qidwrxlfovuchxgzcdln.supabase.co
-- Tablas aisladas con prefijo "parking_" para convivir sin conflictos.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Configuración general del sistema ($50 MXN / hora por defecto)
CREATE TABLE IF NOT EXISTS public.parking_config (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    nombre_estacionamiento TEXT NOT NULL DEFAULT 'SmartPark Automático IoT',
    tarifa_hora NUMERIC(10, 2) NOT NULL DEFAULT 50.00,
    modo_cobro TEXT NOT NULL DEFAULT 'proporcional'
        CHECK (modo_cobro IN ('proporcional', 'hora_iniciada', 'demo_acelerado')),
    moneda TEXT NOT NULL DEFAULT 'MXN',
    tiempo_gracia_salida_seg INTEGER NOT NULL DEFAULT 300,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Administradores del panel de control
CREATE TABLE IF NOT EXISTS public.parking_admins (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    nombre TEXT NOT NULL,
    rol TEXT NOT NULL DEFAULT 'admin',
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Estado en vivo de los 4 cajones (mapeo exacto del código Arduino)
CREATE TABLE IF NOT EXISTS public.parking_spots (
    id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 4),
    codigo TEXT UNIQUE NOT NULL,
    nombre TEXT NOT NULL,
    pin_sensor INTEGER NOT NULL,
    pin_verde INTEGER NOT NULL,
    pin_rojo INTEGER NOT NULL,
    ocupado BOOLEAN NOT NULL DEFAULT FALSE,
    sesion_actual_id UUID NULL,
    ultimo_cambio TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ultimo_pulso TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    origen_actualizacion TEXT NOT NULL DEFAULT 'sistema'
);

-- 4. Sesiones / Tickets de estacionamiento
CREATE TABLE IF NOT EXISTS public.parking_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    folio TEXT NOT NULL,
    cajon_id INTEGER NOT NULL REFERENCES public.parking_spots(id) ON DELETE CASCADE,
    estado TEXT NOT NULL DEFAULT 'activo'
        CHECK (estado IN ('activo', 'pagado_en_cajon', 'completado', 'sin_pagar')),
    hora_entrada TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    hora_pago TIMESTAMPTZ NULL,
    hora_salida TIMESTAMPTZ NULL,
    tiempo_segundos INTEGER NOT NULL DEFAULT 0,
    tarifa_hora NUMERIC(10, 2) NOT NULL DEFAULT 50.00,
    modo_cobro TEXT NOT NULL DEFAULT 'proporcional',
    monto_calculado NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    monto_pagado NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    pagado BOOLEAN NOT NULL DEFAULT FALSE,
    metodo_pago TEXT NULL,
    placa_referencia TEXT NOT NULL DEFAULT '',
    origen_sensor TEXT NOT NULL DEFAULT 'arduino',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Alertas de seguridad ("Se fue sin pagar")
CREATE TABLE IF NOT EXISTS public.parking_alerts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_id UUID NULL REFERENCES public.parking_sessions(id) ON DELETE SET NULL,
    cajon_id INTEGER NOT NULL REFERENCES public.parking_spots(id) ON DELETE CASCADE,
    tipo TEXT NOT NULL DEFAULT 'salida_sin_pago',
    titulo TEXT NOT NULL,
    mensaje TEXT NOT NULL,
    hora_entrada TIMESTAMPTZ NULL,
    hora_salida TIMESTAMPTZ NULL,
    tiempo_segundos INTEGER NOT NULL DEFAULT 0,
    monto_adeudado NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    atendida BOOLEAN NOT NULL DEFAULT FALSE,
    atendida_por TEXT NULL,
    atendida_en TIMESTAMPTZ NULL,
    resolucion TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Índices para consultas rápidas
CREATE INDEX IF NOT EXISTS idx_parking_sessions_cajon_estado
    ON public.parking_sessions (cajon_id, estado);
CREATE INDEX IF NOT EXISTS idx_parking_sessions_created
    ON public.parking_sessions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_parking_alerts_atendida
    ON public.parking_alerts (atendida, created_at DESC);

-- ============================================================================
-- SEGURIDAD RLS (Acceso para app pública + panel admin con llave publishable)
-- ============================================================================
ALTER TABLE public.parking_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parking_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parking_spots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parking_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parking_alerts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public full access parking_config" ON public.parking_config;
CREATE POLICY "Public full access parking_config"
    ON public.parking_config FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public full access parking_admins" ON public.parking_admins;
CREATE POLICY "Public full access parking_admins"
    ON public.parking_admins FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public full access parking_spots" ON public.parking_spots;
CREATE POLICY "Public full access parking_spots"
    ON public.parking_spots FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public full access parking_sessions" ON public.parking_sessions;
CREATE POLICY "Public full access parking_sessions"
    ON public.parking_sessions FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Public full access parking_alerts" ON public.parking_alerts;
CREATE POLICY "Public full access parking_alerts"
    ON public.parking_alerts FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

-- ============================================================================
-- DATOS INICIALES (Configuración, Admin y los 4 Cajones del Arduino)
-- ============================================================================
INSERT INTO public.parking_config (id, nombre_estacionamiento, tarifa_hora, modo_cobro, moneda)
VALUES (1, 'SmartPark Automático IoT', 50.00, 'proporcional', 'MXN')
ON CONFLICT (id) DO NOTHING;

-- Contraseña por defecto: "admin123" (se valida también con SHA-256 en frontend)
INSERT INTO public.parking_admins (username, email, password_hash, nombre, rol)
VALUES (
    'admin',
    'admin@smartpark.mx',
    '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
    'Administrador General',
    'admin'
)
ON CONFLICT (username) DO NOTHING;

-- Mapeo exacto de pines del sketch de Arduino:
-- Cajón 1: sensor 2, verde 4, rojo 5
-- Cajón 2: sensor 3, verde 6, rojo 7
-- Cajón 3: sensor 8, verde 9, rojo 10
-- Cajón 4: sensor 11, verde 12, rojo 13
INSERT INTO public.parking_spots (id, codigo, nombre, pin_sensor, pin_verde, pin_rojo, ocupado)
VALUES
    (1, 'C1', 'Cajón 1', 2,  4,  5,  FALSE),
    (2, 'C2', 'Cajón 2', 3,  6,  7,  FALSE),
    (3, 'C3', 'Cajón 3', 8,  9,  10, FALSE),
    (4, 'C4', 'Cajón 4', 11, 12, 13, FALSE)
ON CONFLICT (id) DO UPDATE SET
    pin_sensor = EXCLUDED.pin_sensor,
    pin_verde  = EXCLUDED.pin_verde,
    pin_rojo   = EXCLUDED.pin_rojo;

-- ============================================================================
-- HABILITAR SUPABASE REALTIME EN TODAS LAS TABLAS DE ESTACIONAMIENTO
-- ============================================================================
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.parking_spots;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.parking_sessions;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.parking_alerts;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.parking_config;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
    END IF;
END $$;
