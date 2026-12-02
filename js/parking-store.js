/**
 * Capa de datos en tiempo real (Supabase BaaS + Realtime + Sync LocalStorage/BroadcastChannel).
 * Gestiona el ciclo de conteo de sensores, cobro, detección de evasión y sesión administrativa.
 */
(function (globalScope) {
  const STORAGE_KEYS = {
    connection: 'smartpark_conn_v1',
    data: 'smartpark_data_v1',
    adminSession: 'smartpark_admin_session_v1'
  };

  // Hash SHA-256 de "admin123"
  const DEFAULT_ADMIN_HASH = '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9';

  function buildInitialLocalData(defaults) {
    const nowIso = new Date().toISOString();
    return {
      config: {
        id: 1,
        nombre_estacionamiento: defaults.nombreEstacionamiento,
        tarifa_hora: defaults.tarifaHoraDefault,
        modo_cobro: defaults.modoCobroDefault,
        moneda: defaults.moneda,
        tiempo_gracia_salida_seg: 300,
        updated_at: nowIso
      },
      admins: [
        {
          id: 'admin-default-1',
          username: 'admin',
          email: 'admin@smartpark.mx',
          password_hash: DEFAULT_ADMIN_HASH,
          nombre: 'Administrador General',
          rol: 'admin',
          activo: true
        }
      ],
      spots: globalScope.ParkingCore.ARDUINO_SPOTS.map((s) => ({
        ...s,
        ocupado: false,
        sesion_actual_id: null,
        ultimo_cambio: nowIso,
        ultimo_pulso: nowIso,
        origen_actualizacion: 'sistema'
      })),
      sessions: [],
      alerts: []
    };
  }

  class ParkingStore {
    constructor() {
      this.defaults = globalScope.SMARTPARK_DEFAULTS || {
        supabaseUrl: '',
        supabaseKey: '',
        nombreEstacionamiento: 'SmartPark Automático IoT',
        tarifaHoraDefault: 50,
        modoCobroDefault: 'proporcional',
        moneda: 'MXN',
        syncIntervalMs: 3000,
        pollIntervalMs: 2500
      };
      this.connection = this.loadConnection();
      this.supabase = null;
      this.schemaReady = false;
      this.schemaError = null;
      this.cloudMode = false;
      this.state = {
        config: null,
        spots: [],
        sessions: [],
        alerts: []
      };
      this.listeners = new Set();
      this.spotQueues = new Map();
      this.realtimeChannel = null;
      this.pollTimer = null;
      this.cycleTimer = null;
      this.broadcast = typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel('smartpark_realtime_sync')
        : null;

      this.initLocalFallback();
      this.initSupabase();
      this.bindCrossTabEvents();
    }

    initLocalFallback() {
      const local = this.readLocalData();
      this.state = {
        config: local.config,
        spots: local.spots,
        sessions: local.sessions,
        alerts: local.alerts
      };
    }

    loadConnection() {
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.connection);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.supabaseUrl && parsed.supabaseKey) {
            return parsed;
          }
        }
      } catch (e) {
        console.warn('Error leyendo configuración de conexión:', e);
      }
      return {
        supabaseUrl: this.defaults.supabaseUrl,
        supabaseKey: this.defaults.supabaseKey,
        useCloud: true
      };
    }

    saveConnection(url, key, useCloud = true) {
      this.connection = {
        supabaseUrl: String(url || '').trim(),
        supabaseKey: String(key || '').trim(),
        useCloud: Boolean(useCloud)
      };
      localStorage.setItem(STORAGE_KEYS.connection, JSON.stringify(this.connection));
      this.teardownRealtime();
      this.initSupabase();
      return this.refreshAll();
    }

    initSupabase() {
      if (
        this.connection.useCloud &&
        this.connection.supabaseUrl &&
        this.connection.supabaseKey &&
        globalScope.supabase &&
        typeof globalScope.supabase.createClient === 'function'
      ) {
        try {
          this.supabase = globalScope.supabase.createClient(
            this.connection.supabaseUrl,
            this.connection.supabaseKey
          );
          this.cloudMode = true;
        } catch (err) {
          console.error('No se pudo inicializar cliente Supabase:', err);
          this.supabase = null;
          this.cloudMode = false;
        }
      } else {
        this.supabase = null;
        this.cloudMode = false;
      }
    }

    readLocalData() {
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.data);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.spots) && parsed.spots.length === 4) {
            const byId = new Map(globalScope.ParkingCore.ARDUINO_SPOTS.map((s) => [s.id, s]));
            parsed.spots = parsed.spots.map((sp) => {
              const canon = byId.get(sp.id);
              return canon
                ? { ...sp, pin_sensor: canon.pin_sensor, pin_verde: canon.pin_verde, pin_rojo: canon.pin_rojo }
                : sp;
            });
            return parsed;
          }
        }
      } catch (e) {
        console.warn('Error leyendo LocalStorage:', e);
      }
      const initial = buildInitialLocalData(this.defaults);
      this.writeLocalData(initial);
      return initial;
    }

    writeLocalData(data) {
      try {
        localStorage.setItem(STORAGE_KEYS.data, JSON.stringify(data));
      } catch (e) {
        console.warn('No se pudo guardar en LocalStorage:', e);
      }
    }

    bindCrossTabEvents() {
      if (this.broadcast) {
        this.broadcast.onmessage = (evt) => {
          if (evt && evt.data && evt.data.type === 'STATE_UPDATED') {
            if (!this.isCloudOnline()) {
              this.initLocalFallback();
              this.notify();
            } else {
              this.refreshAll();
            }
          }
        };
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('storage', (evt) => {
          if (evt.key === STORAGE_KEYS.data && !this.isCloudOnline()) {
            this.initLocalFallback();
            this.notify();
          }
        });
      }
    }

    emitCrossTabUpdate() {
      if (this.broadcast) {
        try {
          this.broadcast.postMessage({ type: 'STATE_UPDATED', ts: Date.now() });
        } catch (_) {}
      }
    }

    subscribe(listener) {
      this.listeners.add(listener);
      listener(this.getSnapshot());
      return () => this.listeners.delete(listener);
    }

    notify() {
      const snapshot = this.getSnapshot();
      this.listeners.forEach((fn) => {
        try {
          fn(snapshot);
        } catch (err) {
          console.error('Error en suscriptor:', err);
        }
      });
    }

    isCloudOnline() {
      return Boolean(this.cloudMode && this.supabase && this.schemaReady);
    }

    getSnapshot() {
      const spots = (this.state.spots || []).slice().sort((a, b) => a.id - b.id);
      const sessions = this.state.sessions || [];
      const alerts = this.state.alerts || [];
      const config = this.state.config || buildInitialLocalData(this.defaults).config;

      const sessionsById = new Map(sessions.map((s) => [s.id, s]));
      const canonById = new Map(globalScope.ParkingCore.ARDUINO_SPOTS.map((s) => [s.id, s]));
      const enrichedSpots = spots.map((spot) => {
        const canon = canonById.get(spot.id);
        let activeSession = spot.sesion_actual_id ? sessionsById.get(spot.sesion_actual_id) : null;
        if (!activeSession && spot.ocupado) {
          activeSession = sessions.find(
            (s) => s.cajon_id === spot.id && (s.estado === 'activo' || s.estado === 'pagado_en_cajon')
          ) || null;
        }
        return {
          ...spot,
          pin_sensor: canon ? canon.pin_sensor : spot.pin_sensor,
          pin_verde: canon ? canon.pin_verde : spot.pin_verde,
          pin_rojo: canon ? canon.pin_rojo : spot.pin_rojo,
          activeSession
        };
      });

      return {
        config,
        spots: enrichedSpots,
        sessions,
        alerts,
        status: {
          cloudConfigured: Boolean(this.supabase),
          cloudOnline: this.isCloudOnline(),
          schemaReady: this.schemaReady,
          schemaError: this.schemaError,
          supabaseUrl: this.connection.supabaseUrl
        }
      };
    }

    isMissingSchemaError(error) {
      if (!error) return false;
      const code = String(error.code || '');
      const msg = String(error.message || '').toLowerCase();
      return (
        code === 'PGRST205' ||
        code === '42P01' ||
        msg.includes('could not find the table') ||
        msg.includes('does not exist')
      );
    }

    async refreshAll() {
      if (this.supabase && this.connection.useCloud) {
        try {
          const [cfgRes, spotsRes, sessRes, alertsRes] = await Promise.all([
            this.supabase.from('parking_config').select('*').eq('id', 1).maybeSingle(),
            this.supabase.from('parking_spots').select('*').order('id', { ascending: true }),
            this.supabase.from('parking_sessions').select('*').order('created_at', { ascending: false }).limit(200),
            this.supabase.from('parking_alerts').select('*').order('created_at', { ascending: false }).limit(100)
          ]);

          const firstError = cfgRes.error || spotsRes.error || sessRes.error || alertsRes.error;
          if (firstError) {
            if (this.isMissingSchemaError(firstError)) {
              this.schemaReady = false;
              this.schemaError = 'Las tablas parking_* aún no se crean en Supabase. Ejecuta supabase-schema.sql.';
              this.initLocalFallback();
              this.notify();
              return this.getSnapshot();
            }
            throw firstError;
          }

          this.schemaReady = true;
          this.schemaError = null;

          const spotsData = Array.isArray(spotsRes.data) && spotsRes.data.length === 4
            ? spotsRes.data
            : buildInitialLocalData(this.defaults).spots;

          this.syncOutdatedPinsIfNeeded(spotsData);

          this.state = {
            config: cfgRes.data || buildInitialLocalData(this.defaults).config,
            spots: spotsData,
            sessions: sessRes.data || [],
            alerts: alertsRes.data || []
          };

          // Sincronizamos copia local de respaldo
          const local = this.readLocalData();
          this.writeLocalData({
            ...local,
            config: this.state.config,
            spots: this.state.spots,
            sessions: this.state.sessions,
            alerts: this.state.alerts
          });

          this.notify();
          return this.getSnapshot();
        } catch (err) {
          console.warn('Error consultando Supabase, usando caché local:', err.message || err);
          this.schemaReady = false;
          this.schemaError = err.message || 'Sin conexión a Supabase';
        }
      }

      this.initLocalFallback();
      this.notify();
      return this.getSnapshot();
    }

    async syncOutdatedPinsIfNeeded(spotsData) {
      if (this._pinsSyncedOnce || !this.supabase || !Array.isArray(spotsData)) return;
      this._pinsSyncedOnce = true;
      const canonById = new Map(globalScope.ParkingCore.ARDUINO_SPOTS.map((s) => [s.id, s]));
      for (const sp of spotsData) {
        const canon = canonById.get(sp.id);
        if (
          canon &&
          (sp.pin_sensor !== canon.pin_sensor || sp.pin_verde !== canon.pin_verde || sp.pin_rojo !== canon.pin_rojo)
        ) {
          try {
            await this.supabase
              .from('parking_spots')
              .update({
                pin_sensor: canon.pin_sensor,
                pin_verde: canon.pin_verde,
                pin_rojo: canon.pin_rojo
              })
              .eq('id', canon.id);
          } catch (_) {}
        }
      }
    }

    startRealtime({ enableDurationWriter = false } = {}) {
      this.refreshAll().then(() => {
        if (this.isCloudOnline()) {
          this.setupSupabaseRealtime();
        }
      });

      if (!this.pollTimer) {
        this.pollTimer = setInterval(() => {
          this.refreshAll();
        }, this.defaults.pollIntervalMs);
      }

      if (enableDurationWriter && !this.cycleTimer) {
        this.cycleTimer = setInterval(() => {
          this.persistActiveSessionCounters();
        }, this.defaults.syncIntervalMs);
      }
    }

    stopRealtime() {
      this.teardownRealtime();
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      if (this.cycleTimer) {
        clearInterval(this.cycleTimer);
        this.cycleTimer = null;
      }
    }

    setupSupabaseRealtime() {
      if (!this.supabase || this.realtimeChannel) return;
      try {
        this.realtimeChannel = this.supabase
          .channel('smartpark-db-changes')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'parking_spots' }, () => this.refreshAll())
          .on('postgres_changes', { event: '*', schema: 'public', table: 'parking_sessions' }, () => this.refreshAll())
          .on('postgres_changes', { event: '*', schema: 'public', table: 'parking_alerts' }, () => this.refreshAll())
          .on('postgres_changes', { event: '*', schema: 'public', table: 'parking_config' }, () => this.refreshAll())
          .subscribe();
      } catch (err) {
        console.warn('Realtime fallback a polling:', err);
      }
    }

    teardownRealtime() {
      if (this.realtimeChannel && this.supabase) {
        try {
          this.supabase.removeChannel(this.realtimeChannel);
        } catch (_) {}
        this.realtimeChannel = null;
      }
    }

    /**
     * Ciclo continuo: actualiza en BD el tiempo acumulado y el monto de los vehículos actualmente estacionados.
     */
    async persistActiveSessionCounters() {
      const Core = globalScope.ParkingCore;
      const nowIso = new Date().toISOString();
      const cfg = this.state.config || buildInitialLocalData(this.defaults).config;
      const activeSessions = (this.state.sessions || []).filter((s) => s.estado === 'activo' && !s.pagado);
      if (activeSessions.length === 0) return;

      if (this.isCloudOnline()) {
        for (const session of activeSessions) {
          const secs = Core.computeElapsedSeconds(session.hora_entrada, nowIso);
          const fee = Core.calculateFee(
            secs,
            session.tarifa_hora || cfg.tarifa_hora,
            session.modo_cobro || cfg.modo_cobro
          );
          await this.supabase
            .from('parking_sessions')
            .update({
              tiempo_segundos: secs,
              monto_calculado: fee.amount,
              updated_at: nowIso
            })
            .eq('id', session.id)
            .eq('estado', 'activo');
        }
        await this.refreshAll();
      } else {
        const local = this.readLocalData();
        local.sessions = local.sessions.map((session) => {
          if (session.estado !== 'activo' || session.pagado) return session;
          const secs = Core.computeElapsedSeconds(session.hora_entrada, nowIso);
          const fee = Core.calculateFee(
            secs,
            session.tarifa_hora || cfg.tarifa_hora,
            session.modo_cobro || cfg.modo_cobro
          );
          return {
            ...session,
            tiempo_segundos: secs,
            monto_calculado: fee.amount,
            updated_at: nowIso
          };
        });
        this.writeLocalData(local);
        this.initLocalFallback();
        this.emitCrossTabUpdate();
        this.notify();
      }
    }

    /**
     * Serializa llamadas por cajón para evitar condiciones de carrera con lecturas rápidas del Arduino.
     */
    enqueueSpotOperation(cajonId, taskFn) {
      const prev = this.spotQueues.get(cajonId) || Promise.resolve();
      const next = prev.then(taskFn, taskFn);
      this.spotQueues.set(cajonId, next.catch(() => {}));
      return next;
    }

    /**
     * Procesa una lectura 0/1 (LIBRE/OCUPADO) de un cajón proveniente de Arduino o del Simulador.
     */
    applySpotReading(cajonId, occupiedNow, source = 'arduino_serial') {
      return this.enqueueSpotOperation(Number(cajonId), async () => {
        const Core = globalScope.ParkingCore;
        const spotNum = Number(cajonId);
        const nowIso = new Date().toISOString();

        if (this.isCloudOnline()) {
          const { data: spot, error: spotErr } = await this.supabase
            .from('parking_spots')
            .select('*')
            .eq('id', spotNum)
            .single();

          if (spotErr || !spot) return { action: 'ERROR', error: spotErr };

          if (Boolean(spot.ocupado) === Boolean(occupiedNow)) {
            return { action: 'NOOP' };
          }

          let activeSession = null;
          if (spot.sesion_actual_id) {
            const { data: sData } = await this.supabase
              .from('parking_sessions')
              .select('*')
              .eq('id', spot.sesion_actual_id)
              .maybeSingle();
            activeSession = sData;
          }
          if (!activeSession && spot.ocupado) {
            const { data: fallbackSess } = await this.supabase
              .from('parking_sessions')
              .select('*')
              .eq('cajon_id', spotNum)
              .in('estado', ['activo', 'pagado_en_cajon'])
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            activeSession = fallbackSess;
          }

          const transition = Core.evaluateSensorTransition({
            spot,
            activeSession,
            occupiedNow,
            nowIso,
            config: this.state.config || this.defaults,
            source
          });

          if (transition.action === 'NOOP') return transition;

          if (transition.action === 'ENTER') {
            const { error: insErr } = await this.supabase
              .from('parking_sessions')
              .insert(transition.session);
            if (insErr) throw insErr;

            await this.supabase
              .from('parking_spots')
              .update(transition.spotPatch)
              .eq('id', spotNum);
          } else if (transition.action === 'EXIT_PAID' || transition.action === 'EXIT_UNPAID_ALERT') {
            const { data: updatedRows, error: upErr } = await this.supabase
              .from('parking_sessions')
              .update(transition.sessionPatch)
              .eq('id', activeSession.id)
              .in('estado', ['activo', 'pagado_en_cajon'])
              .select();
            if (upErr) throw upErr;

            await this.supabase
              .from('parking_spots')
              .update(transition.spotPatch)
              .eq('id', spotNum);

            if (transition.action === 'EXIT_UNPAID_ALERT' && updatedRows && updatedRows.length > 0) {
              await this.supabase.from('parking_alerts').insert(transition.alert);
            }
          } else if (transition.action === 'RESET_FREE') {
            await this.supabase
              .from('parking_spots')
              .update(transition.spotPatch)
              .eq('id', spotNum);
          }

          await this.refreshAll();
          return transition;
        }

        // Modo Local / Respaldo
        const local = this.readLocalData();
        const spotIdx = local.spots.findIndex((s) => s.id === spotNum);
        if (spotIdx === -1) return { action: 'NOOP' };
        const spot = local.spots[spotIdx];

        const activeSession = spot.sesion_actual_id
          ? local.sessions.find((s) => s.id === spot.sesion_actual_id)
          : local.sessions.find((s) => s.cajon_id === spotNum && (s.estado === 'activo' || s.estado === 'pagado_en_cajon'));

        const transition = Core.evaluateSensorTransition({
          spot,
          activeSession,
          occupiedNow,
          nowIso,
          config: local.config || this.defaults,
          source
        });

        if (transition.action === 'NOOP') return transition;

        if (transition.action === 'ENTER') {
          local.sessions.unshift(transition.session);
          local.spots[spotIdx] = { ...spot, ...transition.spotPatch };
        } else if (transition.action === 'EXIT_PAID' || transition.action === 'EXIT_UNPAID_ALERT') {
          local.sessions = local.sessions.map((s) =>
            s.id === activeSession.id ? { ...s, ...transition.sessionPatch } : s
          );
          local.spots[spotIdx] = { ...spot, ...transition.spotPatch };
          if (transition.action === 'EXIT_UNPAID_ALERT') {
            local.alerts.unshift(transition.alert);
          }
        } else if (transition.action === 'RESET_FREE') {
          local.spots[spotIdx] = { ...spot, ...transition.spotPatch };
        }

        this.writeLocalData(local);
        this.initLocalFallback();
        this.emitCrossTabUpdate();
        this.notify();
        return transition;
      });
    }

    async touchArduinoHeartbeat(source = 'arduino_serial') {
      const nowIso = new Date().toISOString();
      if (this.isCloudOnline()) {
        await this.supabase
          .from('parking_spots')
          .update({ ultimo_pulso: nowIso, origen_actualizacion: source })
          .in('id', [1, 2, 3, 4]);
      } else {
        const local = this.readLocalData();
        local.spots = local.spots.map((s) => ({
          ...s,
          ultimo_pulso: nowIso,
          origen_actualizacion: source
        }));
        this.writeLocalData(local);
      }
    }

    /**
     * Registra el pago desde el portal público (botón de pagar de la maqueta) o manual admin.
     */
    async paySpotSession({ cajonId, metodoPago = 'tarjeta', placaReferencia = '', byAdmin = false }) {
      const Core = globalScope.ParkingCore;
      const spotNum = Number(cajonId);
      const nowIso = new Date().toISOString();

      return this.enqueueSpotOperation(spotNum, async () => {
        if (this.isCloudOnline()) {
          const { data: spot } = await this.supabase
            .from('parking_spots')
            .select('*')
            .eq('id', spotNum)
            .single();

          if (!spot || !spot.ocupado) {
            throw new Error(`El Cajón ${spotNum} se encuentra libre en este momento.`);
          }

          let session = null;
          if (spot.sesion_actual_id) {
            const { data } = await this.supabase
              .from('parking_sessions')
              .select('*')
              .eq('id', spot.sesion_actual_id)
              .maybeSingle();
            session = data;
          }
          if (!session) {
            const { data } = await this.supabase
              .from('parking_sessions')
              .select('*')
              .eq('cajon_id', spotNum)
              .in('estado', ['activo', 'pagado_en_cajon'])
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            session = data;
          }

          if (!session) {
            throw new Error(`No hay una sesión activa en el Cajón ${spotNum}.`);
          }
          if (session.pagado) {
            return session;
          }

          const cfg = this.state.config || this.defaults;
          const secs = Core.computeElapsedSeconds(session.hora_entrada, nowIso);
          const fee = Core.calculateFee(
            secs,
            session.tarifa_hora || cfg.tarifa_hora,
            session.modo_cobro || cfg.modo_cobro
          );

          const patch = {
            estado: 'pagado_en_cajon',
            pagado: true,
            hora_pago: nowIso,
            hora_salida: nowIso,
            tiempo_segundos: secs,
            monto_calculado: fee.amount,
            monto_pagado: fee.amount,
            metodo_pago: byAdmin ? 'admin_manual' : metodoPago,
            placa_referencia: String(placaReferencia || session.placa_referencia || '').trim().toUpperCase(),
            updated_at: nowIso
          };

          const { data: updated, error } = await this.supabase
            .from('parking_sessions')
            .update(patch)
            .eq('id', session.id)
            .select()
            .single();

          if (error) throw error;
          await this.refreshAll();
          return updated;
        }

        // Modo local
        const local = this.readLocalData();
        const spot = local.spots.find((s) => s.id === spotNum);
        if (!spot || !spot.ocupado) {
          throw new Error(`El Cajón ${spotNum} se encuentra libre en este momento.`);
        }
        const sessIdx = local.sessions.findIndex(
          (s) => s.id === spot.sesion_actual_id || (s.cajon_id === spotNum && s.estado === 'activo')
        );
        if (sessIdx === -1) {
          throw new Error(`No hay una sesión activa en el Cajón ${spotNum}.`);
        }

        const session = local.sessions[sessIdx];
        if (session.pagado) return session;

        const cfg = local.config || this.defaults;
        const secs = Core.computeElapsedSeconds(session.hora_entrada, nowIso);
        const fee = Core.calculateFee(
          secs,
          session.tarifa_hora || cfg.tarifa_hora,
          session.modo_cobro || cfg.modo_cobro
        );

        const updatedSession = {
          ...session,
          estado: 'pagado_en_cajon',
          pagado: true,
          hora_pago: nowIso,
          hora_salida: nowIso,
          tiempo_segundos: secs,
          monto_calculado: fee.amount,
          monto_pagado: fee.amount,
          metodo_pago: byAdmin ? 'admin_manual' : metodoPago,
          placa_referencia: String(placaReferencia || session.placa_referencia || '').trim().toUpperCase(),
          updated_at: nowIso
        };

        local.sessions[sessIdx] = updatedSession;
        this.writeLocalData(local);
        this.initLocalFallback();
        this.emitCrossTabUpdate();
        this.notify();
        return updatedSession;
      });
    }

    async resolveAlert(alertId, resolution = 'pagado_en_caseta', adminName = 'Administrador') {
      const nowIso = new Date().toISOString();
      if (this.isCloudOnline()) {
        const { data: alert } = await this.supabase
          .from('parking_alerts')
          .select('*')
          .eq('id', alertId)
          .single();

        if (!alert) throw new Error('Alerta no encontrada');

        await this.supabase
          .from('parking_alerts')
          .update({
            atendida: true,
            atendida_por: adminName,
            atendida_en: nowIso,
            resolucion: resolution
          })
          .eq('id', alertId);

        if (resolution === 'pagado_en_caseta' && alert.session_id) {
          await this.supabase
            .from('parking_sessions')
            .update({
              pagado: true,
              estado: 'completado',
              hora_pago: nowIso,
              monto_pagado: alert.monto_adeudado,
              metodo_pago: 'regularizado',
              updated_at: nowIso
            })
            .eq('id', alert.session_id);
        }

        await this.refreshAll();
        return true;
      }

      const local = this.readLocalData();
      const idx = local.alerts.findIndex((a) => a.id === alertId);
      if (idx === -1) throw new Error('Alerta no encontrada');
      const alert = local.alerts[idx];

      local.alerts[idx] = {
        ...alert,
        atendida: true,
        atendida_por: adminName,
        atendida_en: nowIso,
        resolucion: resolution
      };

      if (resolution === 'pagado_en_caseta' && alert.session_id) {
        local.sessions = local.sessions.map((s) =>
          s.id === alert.session_id
            ? {
                ...s,
                pagado: true,
                estado: 'completado',
                hora_pago: nowIso,
                monto_pagado: alert.monto_adeudado,
                metodo_pago: 'regularizado',
                updated_at: nowIso
              }
            : s
        );
      }

      this.writeLocalData(local);
      this.initLocalFallback();
      this.emitCrossTabUpdate();
      this.notify();
      return true;
    }

    async updateConfig({ nombre_estacionamiento, tarifa_hora, modo_cobro }) {
      const nowIso = new Date().toISOString();
      const patch = {
        nombre_estacionamiento: String(nombre_estacionamiento || 'SmartPark Automático IoT').trim(),
        tarifa_hora: Math.max(1, Number(tarifa_hora) || 50),
        modo_cobro: modo_cobro || 'proporcional',
        updated_at: nowIso
      };

      if (this.isCloudOnline()) {
        const { error } = await this.supabase
          .from('parking_config')
          .update(patch)
          .eq('id', 1);
        if (error) throw error;
        await this.refreshAll();
        return this.state.config;
      }

      const local = this.readLocalData();
      local.config = { ...local.config, ...patch };
      this.writeLocalData(local);
      this.initLocalFallback();
      this.emitCrossTabUpdate();
      this.notify();
      return local.config;
    }

    // ===================== AUTENTICACIÓN ADMIN =====================

    getAdminSession() {
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.adminSession);
        return raw ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    }

    saveAdminSession(adminUser) {
      if (adminUser) {
        localStorage.setItem(STORAGE_KEYS.adminSession, JSON.stringify(adminUser));
      } else {
        localStorage.removeItem(STORAGE_KEYS.adminSession);
      }
    }

    logoutAdmin() {
      this.saveAdminSession(null);
    }

    async loginAdmin(identifier, password) {
      const cleanId = String(identifier || '').trim().toLowerCase();
      const cleanPass = String(password || '');
      if (!cleanId || !cleanPass) {
        return { success: false, error: 'Ingresa tu usuario y contraseña.' };
      }

      const passHash = await globalScope.ParkingCore.sha256Hex(cleanPass);

      if (this.supabase && this.connection.useCloud) {
        try {
          const { data, error } = await this.supabase
            .from('parking_admins')
            .select('*')
            .or(`username.eq.${cleanId},email.eq.${cleanId}`)
            .eq('activo', true)
            .maybeSingle();

          if (!error && data) {
            if (data.password_hash === passHash || data.password_hash === cleanPass) {
              const session = {
                id: data.id,
                username: data.username,
                email: data.email,
                nombre: data.nombre,
                rol: data.rol,
                loggedAt: new Date().toISOString()
              };
              this.saveAdminSession(session);
              return { success: true, user: session };
            }
            return { success: false, error: 'Contraseña incorrecta.' };
          }
        } catch (err) {
          console.warn('Login cloud fallback local:', err.message || err);
        }
      }

      const local = this.readLocalData();
      const admins = local.admins || buildInitialLocalData(this.defaults).admins;
      const found = admins.find(
        (a) => a.username.toLowerCase() === cleanId || a.email.toLowerCase() === cleanId
      );

      if (found && (found.password_hash === passHash || found.password_hash === cleanPass)) {
        const session = {
          id: found.id,
          username: found.username,
          email: found.email,
          nombre: found.nombre,
          rol: found.rol,
          loggedAt: new Date().toISOString()
        };
        this.saveAdminSession(session);
        return { success: true, user: session };
      }

      return { success: false, error: 'Usuario o contraseña inválidos.' };
    }

    async changeAdminPassword(currentPass, newPass) {
      const session = this.getAdminSession();
      if (!session) throw new Error('No hay sesión de administrador activa.');
      if (!newPass || newPass.length < 6) {
        throw new Error('La nueva contraseña debe tener al menos 6 caracteres.');
      }

      const currentHash = await globalScope.ParkingCore.sha256Hex(currentPass);
      const newHash = await globalScope.ParkingCore.sha256Hex(newPass);

      if (this.isCloudOnline()) {
        const { data: admin } = await this.supabase
          .from('parking_admins')
          .select('*')
          .eq('username', session.username)
          .single();

        if (!admin || (admin.password_hash !== currentHash && admin.password_hash !== currentPass)) {
          throw new Error('La contraseña actual es incorrecta.');
        }

        const { error } = await this.supabase
          .from('parking_admins')
          .update({ password_hash: newHash })
          .eq('id', admin.id);
        if (error) throw error;
        return true;
      }

      const local = this.readLocalData();
      const idx = local.admins.findIndex((a) => a.username === session.username);
      if (idx === -1) throw new Error('Administrador no encontrado.');
      if (local.admins[idx].password_hash !== currentHash && local.admins[idx].password_hash !== currentPass) {
        throw new Error('La contraseña actual es incorrecta.');
      }
      local.admins[idx].password_hash = newHash;
      this.writeLocalData(local);
      return true;
    }

    async testSupabaseConnection(url, key) {
      if (!globalScope.supabase) {
        return { success: false, error: 'Librería Supabase no disponible en el navegador.' };
      }
      try {
        const client = globalScope.supabase.createClient(url.trim(), key.trim());
        const { error } = await client.from('parking_spots').select('id').limit(1);
        if (error) {
          if (this.isMissingSchemaError(error)) {
            return {
              success: false,
              schemaMissing: true,
              error: 'Conectado a Supabase, pero faltan las tablas parking_*. Ejecuta supabase-schema.sql en el SQL Editor.'
            };
          }
          throw error;
        }
        return { success: true, message: 'Conexión verificada y tablas parking_* listas.' };
      } catch (err) {
        return { success: false, error: err.message || 'Error al conectar con Supabase.' };
      }
    }

    async resetAllDemoData() {
      const nowIso = new Date().toISOString();
      if (this.isCloudOnline()) {
        await this.supabase.from('parking_alerts').delete().neq('id', '00000000-0000-0000-0000-000000000000');
        await this.supabase.from('parking_sessions').delete().neq('id', '00000000-0000-0000-0000-000000000000');
        await this.supabase
          .from('parking_spots')
          .update({ ocupado: false, sesion_actual_id: null, ultimo_cambio: nowIso, origen_actualizacion: 'reset' })
          .in('id', [1, 2, 3, 4]);
        await this.refreshAll();
        return true;
      }

      const fresh = buildInitialLocalData(this.defaults);
      const local = this.readLocalData();
      fresh.admins = local.admins || fresh.admins;
      fresh.config = local.config || fresh.config;
      this.writeLocalData(fresh);
      this.initLocalFallback();
      this.emitCrossTabUpdate();
      this.notify();
      return true;
    }
  }

  if (globalScope) {
    globalScope.ParkingStore = new ParkingStore();
  }
})(typeof window !== 'undefined' ? window : globalThis);
