/**
 * Lógica de la Versión Administrativa (Panel de Control con Login, Web Serial Arduino y Alertas).
 */
(function () {
  const Store = window.ParkingStore;
  const Core = window.ParkingCore;

  let currentSnapshot = null;
  let activeTab = 'monitor';
  let soundEnabled = true;
  let knownUnresolvedAlertIds = new Set();
  let alertsInitialized = false;
  let settingsPopulated = false;

  // Web Serial API state
  let serialPort = null;
  let serialReader = null;
  let serialKeepReading = false;
  let lastSerialStates = {};
  let lastHeartbeatTs = 0;
  let serialLogLines = [];
  let wakeLockSentinel = null;
  let serialPipeDone = null;

  const els = {
    adminBrandTitle: document.getElementById('adminBrandTitle'),
    adminCloudDot: document.getElementById('adminCloudDot'),
    adminCloudText: document.getElementById('adminCloudText'),
    soundToggleBtn: document.getElementById('soundToggleBtn'),
    logoutBtn: document.getElementById('logoutBtn'),
    adminLoginSection: document.getElementById('adminLoginSection'),
    adminDashboardSection: document.getElementById('adminDashboardSection'),
    adminLoginForm: document.getElementById('adminLoginForm'),
    loginUser: document.getElementById('loginUser'),
    loginPass: document.getElementById('loginPass'),
    loginErrorBox: document.getElementById('loginErrorBox'),
    fillDemoLoginBtn: document.getElementById('fillDemoLoginBtn'),
    schemaWarningBanner: document.getElementById('schemaWarningBanner'),
    goToSetupBtn: document.getElementById('goToSetupBtn'),
    evasionBanner: document.getElementById('evasionBanner'),
    evasionBannerTitle: document.getElementById('evasionBannerTitle'),
    evasionBannerDetail: document.getElementById('evasionBannerDetail'),
    viewAlertsBannerBtn: document.getElementById('viewAlertsBannerBtn'),
    kpiOccupancy: document.getElementById('kpiOccupancy'),
    kpiOccupancySub: document.getElementById('kpiOccupancySub'),
    kpiRevenue: document.getElementById('kpiRevenue'),
    kpiRevenueSub: document.getElementById('kpiRevenueSub'),
    kpiAlertsCount: document.getElementById('kpiAlertsCount'),
    kpiAlertsDebt: document.getElementById('kpiAlertsDebt'),
    kpiRate: document.getElementById('kpiRate'),
    kpiRateMode: document.getElementById('kpiRateMode'),
    alertsTabBadge: document.getElementById('alertsTabBadge'),
    adminSpotsGrid: document.getElementById('adminSpotsGrid'),
    recentActivityBody: document.getElementById('recentActivityBody'),
    alertsListContainer: document.getElementById('alertsListContainer'),
    testAlarmBtn: document.getElementById('testAlarmBtn'),
    filterSpot: document.getElementById('filterSpot'),
    filterState: document.getElementById('filterState'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    fullHistoryBody: document.getElementById('fullHistoryBody'),
    serialQuickBadge: document.getElementById('serialQuickBadge'),
    quickConnectArduinoBtn: document.getElementById('quickConnectArduinoBtn'),
    connectSerialBtn: document.getElementById('connectSerialBtn'),
    disconnectSerialBtn: document.getElementById('disconnectSerialBtn'),
    serialConsole: document.getElementById('serialConsole'),
    systemConfigForm: document.getElementById('systemConfigForm'),
    cfgParkingName: document.getElementById('cfgParkingName'),
    cfgRate: document.getElementById('cfgRate'),
    cfgBillingMode: document.getElementById('cfgBillingMode'),
    changePasswordForm: document.getElementById('changePasswordForm'),
    pwdCurrent: document.getElementById('pwdCurrent'),
    pwdNew: document.getElementById('pwdNew'),
    supabaseConfigForm: document.getElementById('supabaseConfigForm'),
    cfgSupabaseUrl: document.getElementById('cfgSupabaseUrl'),
    cfgSupabaseKey: document.getElementById('cfgSupabaseKey'),
    testSupabaseBtn: document.getElementById('testSupabaseBtn'),
    supabaseDiagResult: document.getElementById('supabaseDiagResult'),
    resetDemoBtn: document.getElementById('resetDemoBtn'),
    toastStack: document.getElementById('toastStack')
  };

  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    els.toastStack.appendChild(toast);
    setTimeout(() => toast.remove(), 4500);
  }

  function playAlertAlarm() {
    if (!soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const notes = [880, 660, 880, 660];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        const start = ctx.currentTime + idx * 0.16;
        gain.gain.setValueAtTime(0.18, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.15);
      });
    } catch (_) {}
  }

  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
    });
    document.querySelectorAll('.tab-pane').forEach((pane) => {
      pane.classList.toggle('hidden', pane.id !== `tab-${tabName}`);
    });
  }

  function checkAuthAndUnlock() {
    const adminSession = Store.getAdminSession();
    const isLoggedIn = Boolean(adminSession);

    els.adminLoginSection.classList.toggle('hidden', isLoggedIn);
    els.adminDashboardSection.classList.toggle('hidden', !isLoggedIn);
    els.logoutBtn.classList.toggle('hidden', !isLoggedIn);
    els.soundToggleBtn.classList.toggle('hidden', !isLoggedIn);

    if (isLoggedIn) {
      Store.startRealtime({ enableDurationWriter: true });
      tryAutoReconnectSerial();
    }
  }

  function renderHeaderAndAlertsCheck(snapshot) {
    const cfg = snapshot.config;
    els.adminBrandTitle.textContent = `${cfg.nombre_estacionamiento || 'SmartPark'} — Admin`;

    if (snapshot.status.cloudOnline) {
      els.adminCloudDot.className = 'dot-pulse';
      els.adminCloudText.textContent = 'Supabase Conectado';
      els.schemaWarningBanner.classList.add('hidden');
    } else if (snapshot.status.cloudConfigured) {
      els.adminCloudDot.className = 'dot-pulse offline';
      els.adminCloudText.textContent = 'Modo Local (Falta SQL)';
      els.schemaWarningBanner.classList.remove('hidden');
    } else {
      els.adminCloudDot.className = 'dot-pulse offline';
      els.adminCloudText.textContent = 'Modo Local';
      els.schemaWarningBanner.classList.add('hidden');
    }

    const unresolved = snapshot.alerts.filter((a) => !a.atendida);

    if (!alertsInitialized) {
      unresolved.forEach((a) => knownUnresolvedAlertIds.add(a.id));
      alertsInitialized = true;
    } else {
      const newlyArrived = unresolved.filter((a) => !knownUnresolvedAlertIds.has(a.id));
      if (newlyArrived.length > 0) {
        newlyArrived.forEach((a) => knownUnresolvedAlertIds.add(a.id));
        playAlertAlarm();
        showToast(newlyArrived[0].titulo, 'danger');
      }
    }

    if (unresolved.length > 0) {
      const latest = unresolved[0];
      els.evasionBanner.classList.remove('hidden');
      els.evasionBannerTitle.textContent = `ALERTA (${unresolved.length}): ${latest.titulo}`;
      els.evasionBannerDetail.textContent = latest.mensaje;
      els.alertsTabBadge.textContent = String(unresolved.length);
      els.alertsTabBadge.classList.remove('hidden');
    } else {
      els.evasionBanner.classList.add('hidden');
      els.alertsTabBadge.classList.add('hidden');
    }
  }

  function renderKpis(snapshot) {
    const cfg = snapshot.config;
    const occupied = snapshot.spots.filter((s) => s.ocupado).length;
    const free = snapshot.spots.length - occupied;
    const paidSessions = snapshot.sessions.filter((s) => s.pagado);
    const totalRevenue = paidSessions.reduce((sum, s) => sum + Number(s.monto_pagado || 0), 0);
    const unresolvedAlerts = snapshot.alerts.filter((a) => !a.atendida);
    const totalDebt = unresolvedAlerts.reduce((sum, a) => sum + Number(a.monto_adeudado || 0), 0);

    els.kpiOccupancy.textContent = `${occupied} / ${snapshot.spots.length}`;
    els.kpiOccupancySub.textContent = `${free} cajones libres ahora`;
    els.kpiRevenue.textContent = Core.formatCurrency(totalRevenue, cfg.moneda);
    els.kpiRevenueSub.textContent = `${paidSessions.length} pagos registrados`;
    els.kpiAlertsCount.textContent = String(unresolvedAlerts.length);
    els.kpiAlertsDebt.textContent = `Adeudo pendiente: ${Core.formatCurrency(totalDebt, cfg.moneda)}`;
    els.kpiRate.textContent = `$${Number(cfg.tarifa_hora || 50).toFixed(2)}/h`;
    els.kpiRateMode.textContent = Core.BILLING_MODES[cfg.modo_cobro]?.label || 'Proporcional';
  }

  function renderSpots(snapshot) {
    const cfg = snapshot.config;
    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);

    els.adminSpotsGrid.innerHTML = snapshot.spots.map((spot) => {
      const sess = spot.activeSession;
      let stateClass = 'free';
      let statusLabel = 'LIBRE (0)';
      let statusTagClass = 'tag-done';
      let greenOn = true;
      let redOn = false;

      let entryText = '—';
      let exitText = '—';
      let durationText = '00:00:00';
      let amountText = '$0.00 MXN';
      let payStatusText = 'Sin vehículo';
      let folioText = '—';

      if (spot.ocupado && sess) {
        greenOn = false;
        redOn = true;
        entryText = Core.formatDateTime(sess.hora_entrada);
        folioText = sess.folio;

        if (sess.pagado) {
          stateClass = 'paid';
          statusLabel = 'PAGADO (En cajón)';
          statusTagClass = 'tag-paid';
          exitText = Core.formatDateTime(sess.hora_pago || sess.hora_salida);
          durationText = Core.formatDuration(sess.tiempo_segundos).hhmmss;
          amountText = Core.formatCurrency(sess.monto_pagado, cfg.moneda);
          payStatusText = `Pagado (${sess.metodo_pago || 'ok'})`;
        } else {
          stateClass = 'occupied';
          statusLabel = 'OCUPADO (1)';
          statusTagClass = 'tag-active';
          const secs = Core.computeElapsedSeconds(sess.hora_entrada, nowMs);
          const fee = Core.calculateFee(secs, sess.tarifa_hora || cfg.tarifa_hora, sess.modo_cobro || cfg.modo_cobro);
          exitText = Core.formatDateTime(nowIso);
          durationText = Core.formatDuration(secs).hhmmss;
          amountText = Core.formatCurrency(fee.amount, cfg.moneda);
          payStatusText = 'Pendiente de pago';
        }
      } else if (spot.ocupado) {
        stateClass = 'occupied';
        statusLabel = 'OCUPADO (1)';
        statusTagClass = 'tag-active';
        greenOn = false;
        redOn = true;
      }

      const buttonsHtml = spot.ocupado
        ? `
          <div style="display:flex;gap:0.45rem;margin-top:0.35rem;flex-wrap:wrap;">
            ${sess && !sess.pagado ? `<button type="button" class="btn btn-success btn-sm" style="flex:1;" data-admin-pay="${spot.id}">Cobro Manual</button>` : ''}
            <button type="button" class="btn btn-danger btn-sm" style="flex:1;" data-sim-exit="${spot.id}">Simular Salida (0)</button>
          </div>
        `
        : `
          <div style="display:flex;gap:0.45rem;margin-top:0.35rem;">
            <button type="button" class="btn btn-primary btn-sm" style="width:100%;" data-sim-enter="${spot.id}">Simular Entrada (1)</button>
          </div>
        `;

      return `
        <article class="admin-spot-card ${stateClass}">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <div>
              <div style="font-weight:800;font-size:1.08rem;">${spot.nombre} (${spot.codigo})</div>
              <div class="pin-chips" style="margin-top:0.25rem;">
                <span class="pin-chip">S:${spot.pin_sensor}</span>
                <span class="pin-chip">V:${spot.pin_verde}</span>
                <span class="pin-chip">R:${spot.pin_rojo}</span>
              </div>
            </div>
            <div class="led-pair" title="LEDs físicos Arduino">
              <span class="led-bulb green ${greenOn ? 'on' : ''}"></span>
              <span class="led-bulb red ${redOn ? 'on' : ''}"></span>
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="status-tag ${statusTagClass}">${statusLabel}</span>
            <span class="mono" style="font-size:0.74rem;color:var(--text-admin-muted);">${folioText}</span>
          </div>

          <div>
            <div class="admin-data-row"><span>Entrada</span><span class="mono">${entryText}</span></div>
            <div class="admin-data-row"><span>Salida / Corte</span><span class="mono" data-admin-exit="${spot.id}">${exitText}</span></div>
            <div class="admin-data-row"><span>Tiempo Total</span><strong class="mono" data-admin-timer="${spot.id}">${durationText}</strong></div>
            <div class="admin-data-row"><span>Monto ($${Number(cfg.tarifa_hora).toFixed(0)}/h)</span><strong class="mono" style="color:#34d399;" data-admin-amount="${spot.id}">${amountText}</strong></div>
            <div class="admin-data-row" style="border-bottom:none;"><span>Pago</span><span>${payStatusText}</span></div>
          </div>

          ${buttonsHtml}
        </article>
      `;
    }).join('');

    els.adminSpotsGrid.querySelectorAll('[data-sim-enter]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.getAttribute('data-sim-enter'));
        btn.disabled = true;
        await Store.applySpotReading(id, true, 'simulador_admin');
        showToast(`Sensor Cajón ${id} activado (1 = OCUPADO).`, 'info');
      });
    });

    els.adminSpotsGrid.querySelectorAll('[data-sim-exit]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.getAttribute('data-sim-exit'));
        btn.disabled = true;
        const res = await Store.applySpotReading(id, false, 'simulador_admin');
        if (res && res.action === 'EXIT_UNPAID_ALERT') {
          showToast(`¡ALERTA! Cajón ${id} quedó LIBRE sin haber pagado.`, 'danger');
        } else {
          showToast(`Salida verificada en Cajón ${id} (Pagado).`, 'success');
        }
      });
    });

    els.adminSpotsGrid.querySelectorAll('[data-admin-pay]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.getAttribute('data-admin-pay'));
        btn.disabled = true;
        try {
          await Store.paySpotSession({ cajonId: id, byAdmin: true });
          showToast(`Cobro manual registrado en Cajón ${id}.`, 'success');
        } catch (err) {
          showToast(err.message || 'Error al registrar cobro.', 'danger');
        }
      });
    });
  }

  function sessionStatusBadge(sess) {
    if (sess.estado === 'sin_pagar') return '<span class="status-tag tag-unpaid">Se fue sin pagar</span>';
    if (sess.estado === 'pagado_en_cajon') return '<span class="status-tag tag-paid">Pagado (en cajón)</span>';
    if (sess.estado === 'completado') return '<span class="status-tag tag-done">Completado</span>';
    return '<span class="status-tag tag-active">Activo (pendiente)</span>';
  }

  function renderTables(snapshot) {
    const cfg = snapshot.config;
    const nowMs = Date.now();
    const recent = snapshot.sessions.slice(0, 8);

    els.recentActivityBody.innerHTML = recent.length === 0
      ? '<tr><td colspan="7" style="text-align:center;color:var(--text-admin-muted);padding:1.25rem;">Aún no hay movimientos registrados.</td></tr>'
      : recent.map((s) => {
          const secs = s.estado === 'activo' && !s.pagado
            ? Core.computeElapsedSeconds(s.hora_entrada, nowMs)
            : s.tiempo_segundos;
          const amount = s.pagado
            ? s.monto_pagado
            : (s.estado === 'activo'
              ? Core.calculateFee(secs, s.tarifa_hora || cfg.tarifa_hora, s.modo_cobro || cfg.modo_cobro).amount
              : s.monto_calculado);
          return `
            <tr>
              <td class="mono">${s.folio}</td>
              <td>Cajón ${s.cajon_id}</td>
              <td class="mono">${Core.formatDateTime(s.hora_entrada)}</td>
              <td class="mono">${s.hora_salida ? Core.formatDateTime(s.hora_salida) : 'En curso'}</td>
              <td class="mono">${Core.formatDuration(secs).hhmmss}</td>
              <td class="mono">${Core.formatCurrency(amount, cfg.moneda)}</td>
              <td>${sessionStatusBadge(s)}</td>
            </tr>
          `;
        }).join('');

    const spotFilter = els.filterSpot.value;
    const stateFilter = els.filterState.value;
    const filtered = snapshot.sessions.filter((s) => {
      if (spotFilter !== 'all' && String(s.cajon_id) !== spotFilter) return false;
      if (stateFilter !== 'all' && s.estado !== stateFilter) return false;
      return true;
    });

    els.fullHistoryBody.innerHTML = filtered.length === 0
      ? '<tr><td colspan="10" style="text-align:center;color:var(--text-admin-muted);padding:1.25rem;">No hay registros que coincidan con el filtro.</td></tr>'
      : filtered.map((s) => {
          const secs = s.estado === 'activo' && !s.pagado
            ? Core.computeElapsedSeconds(s.hora_entrada, nowMs)
            : s.tiempo_segundos;
          const amount = s.pagado
            ? s.monto_pagado
            : (s.estado === 'activo'
              ? Core.calculateFee(secs, s.tarifa_hora || cfg.tarifa_hora, s.modo_cobro || cfg.modo_cobro).amount
              : s.monto_calculado);
          return `
            <tr>
              <td class="mono">${s.folio}</td>
              <td>Cajón ${s.cajon_id}</td>
              <td class="mono">${s.placa_referencia || '—'}</td>
              <td class="mono">${Core.formatDateTime(s.hora_entrada)}</td>
              <td class="mono">${s.hora_salida ? Core.formatDateTime(s.hora_salida) : (s.hora_pago ? Core.formatDateTime(s.hora_pago) : 'En curso')}</td>
              <td class="mono">${Core.formatDuration(secs).hhmmss}</td>
              <td class="mono">${Core.formatCurrency(amount, cfg.moneda)}</td>
              <td>${s.metodo_pago || '—'}</td>
              <td>${sessionStatusBadge(s)}</td>
              <td>
                ${!s.pagado && s.estado === 'activo'
                  ? `<button type="button" class="btn btn-success btn-sm" data-hist-pay="${s.cajon_id}">Cobrar</button>`
                  : '—'}
              </td>
            </tr>
          `;
        }).join('');

    els.fullHistoryBody.querySelectorAll('[data-hist-pay]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cajonId = Number(btn.getAttribute('data-hist-pay'));
        await Store.paySpotSession({ cajonId, byAdmin: true });
        showToast(`Cobro registrado en Cajón ${cajonId}.`, 'success');
      });
    });
  }

  function renderAlertsList(snapshot) {
    const alerts = snapshot.alerts || [];
    if (alerts.length === 0) {
      els.alertsListContainer.innerHTML = `
        <div style="text-align:center;padding:2rem;color:var(--text-admin-muted);">
          Sin alertas de salida sin pago registradas. Todo en orden.
        </div>
      `;
      return;
    }

    els.alertsListContainer.innerHTML = alerts.map((a) => `
      <div class="alert-item ${a.atendida ? 'resolved' : ''}">
        <div style="max-width:740px;">
          <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.35rem;">
            <span class="status-tag ${a.atendida ? 'tag-done' : 'tag-unpaid'}">
              ${a.atendida ? 'Atendida' : 'ACTIVA — SIN PAGAR'}
            </span>
            <strong>${a.titulo}</strong>
          </div>
          <div style="font-size:0.85rem;color:#e2e8f0;line-height:1.45;">${a.mensaje}</div>
          <div class="mono" style="font-size:0.75rem;color:var(--text-admin-muted);margin-top:0.35rem;">
            Fecha: ${Core.formatDateTime(a.created_at)}
            ${a.atendida ? `• Resuelta por ${a.atendida_por || 'Admin'} (${a.resolucion}) el ${Core.formatDateTime(a.atendida_en)}` : ''}
          </div>
        </div>
        ${!a.atendida ? `
          <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
            <button type="button" class="btn btn-success btn-sm" data-resolve-pay="${a.id}">Regularizar Pago</button>
            <button type="button" class="btn btn-ghost-light btn-sm" data-resolve-close="${a.id}">Cerrar Incidencia</button>
          </div>
        ` : ''}
      </div>
    `).join('');

    const adminName = Store.getAdminSession()?.nombre || 'Administrador';
    els.alertsListContainer.querySelectorAll('[data-resolve-pay]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await Store.resolveAlert(btn.getAttribute('data-resolve-pay'), 'pagado_en_caseta', adminName);
        showToast('Alerta regularizada y pago contabilizado.', 'success');
      });
    });

    els.alertsListContainer.querySelectorAll('[data-resolve-close]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await Store.resolveAlert(btn.getAttribute('data-resolve-close'), 'incidencia_cerrada', adminName);
        showToast('Incidencia marcada como atendida.', 'info');
      });
    });
  }

  function populateSettingsOnce(snapshot) {
    if (settingsPopulated) return;
    settingsPopulated = true;
    const cfg = snapshot.config;
    els.cfgParkingName.value = cfg.nombre_estacionamiento || 'SmartPark Automático IoT';
    els.cfgRate.value = Number(cfg.tarifa_hora || 50);
    els.cfgBillingMode.value = cfg.modo_cobro || 'proporcional';
    els.cfgSupabaseUrl.value = Store.connection.supabaseUrl || '';
    els.cfgSupabaseKey.value = Store.connection.supabaseKey || '';
  }

  function updateAdminTimersOnly(snapshot) {
    const cfg = snapshot.config;
    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);

    snapshot.spots.forEach((spot) => {
      const sess = spot.activeSession;
      if (!spot.ocupado || !sess || sess.pagado) return;
      const secs = Core.computeElapsedSeconds(sess.hora_entrada, nowMs);
      const fee = Core.calculateFee(secs, sess.tarifa_hora || cfg.tarifa_hora, sess.modo_cobro || cfg.modo_cobro);

      const tEl = els.adminSpotsGrid.querySelector(`[data-admin-timer="${spot.id}"]`);
      const eEl = els.adminSpotsGrid.querySelector(`[data-admin-exit="${spot.id}"]`);
      const aEl = els.adminSpotsGrid.querySelector(`[data-admin-amount="${spot.id}"]`);

      if (tEl) tEl.textContent = Core.formatDuration(secs).hhmmss;
      if (eEl) eEl.textContent = Core.formatDateTime(nowIso);
      if (aEl) aEl.textContent = Core.formatCurrency(fee.amount, cfg.moneda);
    });
  }

  // ===================== WEB SERIAL ARDUINO (SIN MODIFICAR EL .INO) =====================

  function appendSerialLog(line) {
    const stamp = new Date().toLocaleTimeString('es-MX', { hour12: false });
    serialLogLines.push(`[${stamp}] ${line}`);
    if (serialLogLines.length > 75) {
      serialLogLines = serialLogLines.slice(-75);
    }
    els.serialConsole.textContent = serialLogLines.join('\n');
    els.serialConsole.scrollTop = els.serialConsole.scrollHeight;
  }

  function setSerialUiConnected(connected) {
    els.serialQuickBadge.textContent = connected ? 'Arduino USB: Conectado' : 'Arduino USB: Desconectado';
    els.serialQuickBadge.style.borderColor = connected ? 'rgba(16,185,129,0.6)' : 'rgba(148,163,184,0.22)';
    els.quickConnectArduinoBtn.textContent = connected ? 'Desconectar Arduino' : 'Conectar Arduino USB';
    els.connectSerialBtn.classList.toggle('hidden', connected);
    els.disconnectSerialBtn.classList.toggle('hidden', !connected);
  }

  async function requestScreenWakeLock() {
    try {
      if ('wakeLock' in navigator && !wakeLockSentinel) {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
      }
    } catch (_) {}
  }

  async function releaseScreenWakeLock() {
    try {
      if (wakeLockSentinel) {
        await wakeLockSentinel.release();
        wakeLockSentinel = null;
      }
    } catch (_) {}
  }

  function seedSerialStatesFromSnapshot() {
    lastSerialStates = {};
    if (currentSnapshot && Array.isArray(currentSnapshot.spots)) {
      currentSnapshot.spots.forEach((sp) => {
        lastSerialStates[sp.id] = Boolean(sp.ocupado);
      });
    }
  }

  async function openAndReadSerialPort(port) {
    if (!port || serialKeepReading) return;
    try {
      serialPort = port;
      await serialPort.open({ baudRate: 9600 });
      serialKeepReading = true;
      seedSerialStatesFromSnapshot();
      setSerialUiConnected(true);
      await requestScreenWakeLock();

      const connectedAt = Date.now();
      const WARMUP_MS = 1500;
      let lastFullFrameKey = '';
      let stableFrameCount = 0;

      appendSerialLog('Puerto serial abierto a 9600 baudios. Estabilizando Arduino (1.5s)...');
      showToast('Arduino conectado por USB (9600 baudios). Modo Plug & Play activo.', 'success');

      const decoder = new TextDecoderStream();
      serialPipeDone = serialPort.readable.pipeTo(decoder.writable).catch(() => {});
      serialReader = decoder.readable.getReader();

      let buffer = '';
      while (serialKeepReading) {
        const { value, done } = await serialReader.read();
        if (done) break;
        if (!value) continue;
        buffer += value;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const clean = rawLine.trim();
          if (!clean) continue;

          // Ignorar ruido DTR durante los primeros 1.5s de reinicio del Arduino
          if (Date.now() - connectedAt < WARMUP_MS) {
            continue;
          }

          const parsed = Core.parseArduinoSerialLine(clean);
          if (!parsed || Object.keys(parsed).length < 4) {
            appendSerialLog(clean);
            continue;
          }

          // Exigir 2 tramas completas idénticas antes de aplicar cambios reales
          const frameKey = `${parsed[1]}|${parsed[2]}|${parsed[3]}|${parsed[4]}`;
          if (frameKey === lastFullFrameKey) {
            stableFrameCount++;
          } else {
            lastFullFrameKey = frameKey;
            stableFrameCount = 1;
            continue;
          }
          if (stableFrameCount < 2) continue;

          let changed = false;
          for (const idStr of Object.keys(parsed)) {
            const spotId = Number(idStr);
            const isOcc = Boolean(parsed[spotId]);
            if (lastSerialStates[spotId] !== isOcc) {
              lastSerialStates[spotId] = isOcc;
              changed = true;
              Store.applySpotReading(spotId, isOcc, 'arduino_serial');
            }
          }

          const now = Date.now();
          if (changed || now - lastHeartbeatTs > 10000) {
            appendSerialLog(clean);
            if (!changed) {
              Store.touchArduinoHeartbeat('arduino_serial');
            }
            lastHeartbeatTs = now;
          }
        }
      }
    } catch (err) {
      if (err && err.name !== 'NotFoundError') {
        showToast(`Error Serial: ${err.message}`, 'danger');
        appendSerialLog(`ERROR: ${err.message}`);
      }
      await disconnectArduinoSerial();
    }
  }

  async function tryAutoReconnectSerial() {
    if (!('serial' in navigator) || serialPort || serialKeepReading) return;
    try {
      const ports = await navigator.serial.getPorts();
      if (ports && ports.length > 0) {
        appendSerialLog('Puerto Arduino autorizado detectado. Reconectando automáticamente...');
        await openAndReadSerialPort(ports[0]);
      }
    } catch (_) {}
  }

  if ('serial' in navigator) {
    navigator.serial.addEventListener('connect', () => {
      if (Store.getAdminSession() && !serialPort) {
        appendSerialLog('Dispositivo USB conectado. Intentando reconexión...');
        setTimeout(tryAutoReconnectSerial, 600);
      }
    });
    navigator.serial.addEventListener('disconnect', (evt) => {
      if (serialPort && evt.target === serialPort) {
        appendSerialLog('Cable USB desconectado. Esperando reconexión...');
        disconnectArduinoSerial();
      }
    });
  }

  async function connectArduinoSerial() {
    if (!('serial' in navigator)) {
      showToast('Tu navegador no soporta Web Serial. Usa Chrome/Edge o bridge\\INICIAR_PUENTE_ARDUINO.bat.', 'warn');
      switchTab('hardware');
      return;
    }

    try {
      const port = await navigator.serial.requestPort();
      await openAndReadSerialPort(port);
    } catch (err) {
      if (err && err.name !== 'NotFoundError') {
        showToast(`Error Serial: ${err.message}`, 'danger');
        appendSerialLog(`ERROR: ${err.message}`);
      }
    }
  }

  async function disconnectArduinoSerial() {
    serialKeepReading = false;
    await releaseScreenWakeLock();
    try {
      if (serialReader) {
        await serialReader.cancel();
        serialReader.releaseLock();
      }
    } catch (_) {}
    try {
      if (serialPipeDone) {
        await serialPipeDone;
      }
    } catch (_) {}
    try {
      if (serialPort) {
        await serialPort.close();
      }
    } catch (_) {}
    serialReader = null;
    serialPipeDone = null;
    serialPort = null;
    setSerialUiConnected(false);
    appendSerialLog('Puerto serial desconectado.');
  }

  // ===================== EXPORTACIÓN CSV =====================

  function exportHistoryCsv() {
    if (!currentSnapshot || currentSnapshot.sessions.length === 0) {
      showToast('No hay sesiones para exportar.', 'warn');
      return;
    }
    const headers = ['Folio', 'Cajon', 'Placa', 'Entrada', 'Salida', 'Tiempo_Seg', 'Monto_MXN', 'Pagado', 'Metodo', 'Estado'];
    const rows = currentSnapshot.sessions.map((s) => [
      s.folio,
      `Cajon ${s.cajon_id}`,
      s.placa_referencia || '',
      s.hora_entrada,
      s.hora_salida || s.hora_pago || '',
      s.tiempo_segundos,
      s.pagado ? s.monto_pagado : s.monto_calculado,
      s.pagado ? 'SI' : 'NO',
      s.metodo_pago || '',
      s.estado
    ]);

    const csvContent = [headers, ...rows]
      .map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `smartpark_reporte_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ===================== EVENT LISTENERS =====================

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });

  els.fillDemoLoginBtn.addEventListener('click', () => {
    els.loginUser.value = 'admin';
    els.loginPass.value = 'admin123';
  });

  els.adminLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.loginErrorBox.classList.add('hidden');
    const res = await Store.loginAdmin(els.loginUser.value, els.loginPass.value);
    if (!res.success) {
      els.loginErrorBox.textContent = res.error;
      els.loginErrorBox.classList.remove('hidden');
      return;
    }
    showToast(`Bienvenido, ${res.user.nombre}`, 'success');
    checkAuthAndUnlock();
  });

  els.logoutBtn.addEventListener('click', async () => {
    await disconnectArduinoSerial();
    Store.stopRealtime();
    Store.logoutAdmin();
    checkAuthAndUnlock();
  });

  els.soundToggleBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    els.soundToggleBtn.textContent = soundEnabled ? 'Sonido: ON' : 'Sonido: OFF';
  });

  els.goToSetupBtn.addEventListener('click', () => switchTab('settings'));
  els.viewAlertsBannerBtn.addEventListener('click', () => switchTab('alerts'));
  els.testAlarmBtn.addEventListener('click', () => {
    playAlertAlarm();
    showToast('Prueba de alarma sonora ejecutada.', 'warn');
  });

  els.filterSpot.addEventListener('change', () => currentSnapshot && renderTables(currentSnapshot));
  els.filterState.addEventListener('change', () => currentSnapshot && renderTables(currentSnapshot));
  els.exportCsvBtn.addEventListener('click', exportHistoryCsv);

  els.quickConnectArduinoBtn.addEventListener('click', () => {
    if (serialPort) disconnectArduinoSerial();
    else connectArduinoSerial();
  });
  els.connectSerialBtn.addEventListener('click', connectArduinoSerial);
  els.disconnectSerialBtn.addEventListener('click', disconnectArduinoSerial);

  els.systemConfigForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await Store.updateConfig({
        nombre_estacionamiento: els.cfgParkingName.value,
        tarifa_hora: Number(els.cfgRate.value),
        modo_cobro: els.cfgBillingMode.value
      });
      showToast('Tarifa y configuración actualizadas.', 'success');
    } catch (err) {
      showToast(err.message || 'No se pudo guardar configuración.', 'danger');
    }
  });

  els.changePasswordForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await Store.changeAdminPassword(els.pwdCurrent.value, els.pwdNew.value);
      els.pwdCurrent.value = '';
      els.pwdNew.value = '';
      showToast('Contraseña de administrador actualizada.', 'success');
    } catch (err) {
      showToast(err.message || 'No se pudo cambiar la contraseña.', 'danger');
    }
  });

  els.testSupabaseBtn.addEventListener('click', async () => {
    els.supabaseDiagResult.textContent = 'Probando conexión...';
    const res = await Store.testSupabaseConnection(els.cfgSupabaseUrl.value, els.cfgSupabaseKey.value);
    els.supabaseDiagResult.textContent = res.success ? res.message : res.error;
    els.supabaseDiagResult.style.color = res.success ? '#34d399' : '#fca5a5';
  });

  els.supabaseConfigForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await Store.saveConnection(els.cfgSupabaseUrl.value, els.cfgSupabaseKey.value, true);
    showToast('Credenciales Supabase guardadas y reconectadas.', 'success');
  });

  els.resetDemoBtn.addEventListener('click', async () => {
    if (!confirm('¿Reiniciar todas las sesiones, alertas y dejar los 4 cajones libres?')) return;
    await Store.resetAllDemoData();
    knownUnresolvedAlertIds.clear();
    showToast('Datos reiniciados correctamente.', 'info');
  });

  Store.subscribe((snapshot) => {
    currentSnapshot = snapshot;
    if (!Store.getAdminSession()) return;
    renderHeaderAndAlertsCheck(snapshot);
    renderKpis(snapshot);
    renderSpots(snapshot);
    renderTables(snapshot);
    renderAlertsList(snapshot);
    populateSettingsOnce(snapshot);
  });

  checkAuthAndUnlock();

  setInterval(() => {
    if (currentSnapshot && Store.getAdminSession()) {
      updateAdminTimersOnly(currentSnapshot);
    }
  }, 1000);
})();
