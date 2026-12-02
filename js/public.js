/**
 * Lógica de la Versión Pública (Portal de Conductor / Pago de Estacionamiento).
 */
(function () {
  const Store = window.ParkingStore;
  const Core = window.ParkingCore;

  let currentSnapshot = null;
  let selectedSpotId = null;
  let selectedPayMethod = 'tarjeta';
  let lastPaidReceipt = null;
  let lastTicketRenderKey = '';

  const els = {
    brandName: document.getElementById('brandName'),
    cloudStatusDot: document.getElementById('cloudStatusDot'),
    cloudStatusText: document.getElementById('cloudStatusText'),
    heroRateValue: document.getElementById('heroRateValue'),
    heroAvailability: document.getElementById('heroAvailability'),
    freeSpotsCounter: document.getElementById('freeSpotsCounter'),
    rateRefLabel: document.getElementById('rateRefLabel'),
    rateQuickGrid: document.getElementById('rateQuickGrid'),
    spotLookupForm: document.getElementById('spotLookupForm'),
    cajonInput: document.getElementById('cajonInput'),
    publicSpotsGrid: document.getElementById('publicSpotsGrid'),
    ticketSubtitle: document.getElementById('ticketSubtitle'),
    ticketContainer: document.getElementById('ticketContainer'),
    toastStack: document.getElementById('toastStack')
  };

  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    els.toastStack.appendChild(toast);
    setTimeout(() => toast.remove(), 4200);
  }

  function initUrlSelection() {
    const params = new URLSearchParams(window.location.search);
    const cajon = Number(params.get('cajon'));
    if (cajon >= 1 && cajon <= 4) {
      selectedSpotId = cajon;
      els.cajonInput.value = String(cajon);
    }
  }

  function renderHeaderAndRates(snapshot) {
    const cfg = snapshot.config;
    const rate = Number(cfg.tarifa_hora || 50);
    const freeCount = snapshot.spots.filter((s) => !s.ocupado).length;

    els.brandName.textContent = cfg.nombre_estacionamiento || 'SmartPark Automático IoT';
    els.heroRateValue.textContent = `${Core.formatCurrency(rate, cfg.moneda || 'MXN')} / hr`;
    els.rateRefLabel.textContent = `${Core.formatCurrency(rate, cfg.moneda || 'MXN')} / hora`;
    els.heroAvailability.textContent = `${freeCount} de ${snapshot.spots.length} cajones disponibles ahora mismo`;

    els.freeSpotsCounter.textContent = `${freeCount} ${freeCount === 1 ? 'Libre' : 'Libres'}`;
    els.freeSpotsCounter.className = `led-indicator ${freeCount > 0 ? 'led-green' : 'led-red'}`;

    if (snapshot.status.cloudOnline) {
      els.cloudStatusDot.className = 'dot-pulse';
      els.cloudStatusText.textContent = 'Supabase en Línea';
    } else if (snapshot.status.cloudConfigured) {
      els.cloudStatusDot.className = 'dot-pulse offline';
      els.cloudStatusText.textContent = 'Modo Local (Falta SQL)';
    } else {
      els.cloudStatusDot.className = 'dot-pulse offline';
      els.cloudStatusText.textContent = 'Modo Local';
    }

    const q15 = Core.calculateFee(900, rate, 'proporcional').amount;
    const q30 = Core.calculateFee(1800, rate, 'proporcional').amount;
    const q60 = Core.calculateFee(3600, rate, 'proporcional').amount;
    const q120 = Core.calculateFee(7200, rate, 'proporcional').amount;
    const cells = els.rateQuickGrid.querySelectorAll('strong');
    if (cells.length === 4) {
      cells[0].textContent = `$${q15.toFixed(2)}`;
      cells[1].textContent = `$${q30.toFixed(2)}`;
      cells[2].textContent = `$${q60.toFixed(2)}`;
      cells[3].textContent = `$${q120.toFixed(2)}`;
    }
  }

  function renderSpotsGrid(snapshot) {
    const nowMs = Date.now();
    const cfg = snapshot.config;

    els.publicSpotsGrid.innerHTML = snapshot.spots.map((spot) => {
      const sess = spot.activeSession;
      const isSelected = selectedSpotId === spot.id;
      let statusClass = 'is-free';
      let badgeClass = 'led-green';
      let badgeText = 'LIBRE';
      let metaLeft = 'Disponible para estacionar';
      let metaRight = `Pin S:${spot.pin_sensor}`;

      if (spot.ocupado && sess) {
        const secs = sess.pagado
          ? sess.tiempo_segundos
          : Core.computeElapsedSeconds(sess.hora_entrada, nowMs);
        const dur = Core.formatDuration(secs);
        const fee = sess.pagado
          ? { amount: Number(sess.monto_pagado || sess.monto_calculado || 0) }
          : Core.calculateFee(secs, sess.tarifa_hora || cfg.tarifa_hora, sess.modo_cobro || cfg.modo_cobro);

        if (sess.pagado) {
          statusClass = 'is-paid';
          badgeClass = 'led-blue';
          badgeText = 'PAGADO';
          metaLeft = `Salida autorizada`;
        } else {
          statusClass = 'is-occupied';
          badgeClass = 'led-red';
          badgeText = 'OCUPADO';
          metaLeft = `Entrada ${Core.formatTimeOnly(sess.hora_entrada)}`;
        }
        metaRight = `<span class="mono" data-spot-timer="${spot.id}">${dur.hhmmss} • $${fee.amount.toFixed(2)}</span>`;
      } else if (spot.ocupado) {
        statusClass = 'is-occupied';
        badgeClass = 'led-red';
        badgeText = 'OCUPADO';
        metaLeft = 'Sincronizando sesión...';
      }

      return `
        <button type="button" class="spot-card ${statusClass} ${isSelected ? 'selected' : ''}" data-select-spot="${spot.id}">
          <div class="spot-card-top">
            <span class="spot-number">${spot.nombre}</span>
            <span class="led-indicator ${badgeClass}">
              <span class="led-dot"></span>${badgeText}
            </span>
          </div>
          <div class="spot-meta-line">
            <span>${metaLeft}</span>
            <span>${metaRight}</span>
          </div>
        </button>
      `;
    }).join('');

    els.publicSpotsGrid.querySelectorAll('[data-select-spot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-select-spot'));
        selectSpot(id);
      });
    });
  }

  function selectSpot(spotId) {
    if (spotId < 1 || spotId > 4 || Number.isNaN(spotId)) {
      showToast('Ingresa un número de cajón válido (1, 2, 3 o 4).', 'warn');
      return;
    }
    selectedSpotId = spotId;
    els.cajonInput.value = String(spotId);
    if (lastPaidReceipt && lastPaidReceipt.cajon_id !== spotId) {
      lastPaidReceipt = null;
    }
    lastTicketRenderKey = '';
    if (currentSnapshot) {
      renderSpotsGrid(currentSnapshot);
      renderTicketPanel(currentSnapshot);
    }
  }

  function getRenderKey(spot, cfg) {
    if (!spot) return `none-${selectedSpotId || 0}`;
    const sess = spot.activeSession;
    return [
      spot.id,
      spot.ocupado ? 1 : 0,
      sess ? sess.id : 'nosess',
      sess ? sess.estado : 'none',
      sess && sess.pagado ? 1 : 0,
      cfg.tarifa_hora,
      cfg.modo_cobro,
      selectedPayMethod,
      lastPaidReceipt ? lastPaidReceipt.id : 'noreceipt'
    ].join('|');
  }

  function renderTicketPanel(snapshot) {
    const cfg = snapshot.config;
    const spot = selectedSpotId ? snapshot.spots.find((s) => s.id === selectedSpotId) : null;
    const key = getRenderKey(spot, cfg);

    if (key === lastTicketRenderKey) {
      updateLiveTickOnly(snapshot);
      return;
    }
    lastTicketRenderKey = key;

    if (!spot) {
      els.ticketSubtitle.textContent = 'Selecciona un cajón (1 al 4) para consultar tu estancia.';
      els.ticketContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">
            <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
              <path d="M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1"/>
              <path d="m12 15 5 6H7l5-6Z"/>
            </svg>
          </div>
          <h3 style="margin:0 0 0.35rem;color:var(--text-main);">Ningún cajón seleccionado</h3>
          <p style="margin:0;font-size:0.88rem;">Escribe el número de tu cajón (1 al 4) o tócalo en el mapa de disponibilidad.</p>
        </div>
      `;
      return;
    }

    const sess = spot.activeSession;
    const nowIso = new Date().toISOString();

    // Si acaba de pagar y el coche ya salió físicamente, mostrar comprobante final
    if (!spot.ocupado && lastPaidReceipt && lastPaidReceipt.cajon_id === spot.id) {
      const rec = lastPaidReceipt;
      const dur = Core.formatDuration(rec.tiempo_segundos);
      els.ticketSubtitle.textContent = `${spot.nombre} • Pago completado y vehículo retirado.`;
      els.ticketContainer.innerHTML = renderReceiptHtml(rec, dur, cfg, true);
      bindReceiptActions();
      return;
    }

    // Si el cajón está libre
    if (!spot.ocupado || !sess) {
      els.ticketSubtitle.textContent = `${spot.nombre} • Sensor en estado LIBRE (0)`;
      els.ticketContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon" style="background:var(--emerald-soft);color:#047857;">
            <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
              <path d="M20 6 9 17l-5-5"/>
            </svg>
          </div>
          <h3 style="margin:0 0 0.35rem;color:var(--text-main);">El ${spot.nombre} está LIBRE</h3>
          <p style="margin:0 0 0.85rem;font-size:0.88rem;">
            El sensor de movimiento no detecta un vehículo estacionado en este cajón.
          </p>
          <span class="led-indicator led-green"><span class="led-dot"></span>Disponible ($${Number(cfg.tarifa_hora).toFixed(2)} / hora)</span>
        </div>
      `;
      return;
    }

    // Cajón ocupado con sesión pagada pero vehículo aún saliendo
    if (sess.pagado) {
      const dur = Core.formatDuration(sess.tiempo_segundos);
      els.ticketSubtitle.textContent = `${spot.nombre} • Pagado — ya puedes retirar tu vehículo`;
      els.ticketContainer.innerHTML = renderReceiptHtml(sess, dur, cfg, false);
      bindReceiptActions();
      return;
    }

    // Cajón ocupado pendiente de pago
    const secs = Core.computeElapsedSeconds(sess.hora_entrada, nowIso);
    const dur = Core.formatDuration(secs);
    const fee = Core.calculateFee(secs, sess.tarifa_hora || cfg.tarifa_hora, sess.modo_cobro || cfg.modo_cobro);

    els.ticketSubtitle.textContent = `${spot.nombre} • Folio ${sess.folio} • Activo`;
    els.ticketContainer.innerHTML = `
      <div class="ticket-box">
        <div class="ticket-header">
          <div>
            <span class="led-indicator led-red" style="margin-bottom:0.45rem;">
              <span class="led-dot"></span>Vehículo Estacionado en ${spot.nombre}
            </span>
            <div class="ticket-timer" id="liveTimerValue">${dur.hhmmss}</div>
            <div style="font-size:0.83rem;color:var(--text-muted);" id="liveHumanDuration">${dur.human}</div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:0.72rem;font-weight:700;color:var(--text-muted);text-transform:uppercase;">Folio</div>
            <div class="mono" style="font-size:0.84rem;font-weight:700;">${sess.folio}</div>
          </div>
        </div>

        <div class="ticket-rows">
          <div class="ticket-cell">
            <div class="ticket-cell-label">Hora de Entrada</div>
            <div class="ticket-cell-value mono">${Core.formatDateTime(sess.hora_entrada)}</div>
          </div>
          <div class="ticket-cell">
            <div class="ticket-cell-label">Hora de Salida (Actual)</div>
            <div class="ticket-cell-value mono" id="liveExitTimeValue">${Core.formatDateTime(nowIso)}</div>
          </div>
          <div class="ticket-cell">
            <div class="ticket-cell-label">Tarifa Aplicada</div>
            <div class="ticket-cell-value">${Core.formatCurrency(sess.tarifa_hora || cfg.tarifa_hora, cfg.moneda)} / hr</div>
          </div>
          <div class="ticket-cell">
            <div class="ticket-cell-label">Modalidad de Cobro</div>
            <div class="ticket-cell-value" style="font-size:0.84rem;">${fee.modeLabel}</div>
          </div>
        </div>

        <div class="total-banner">
          <div>
            <div style="font-size:0.76rem;text-transform:uppercase;letter-spacing:0.05em;color:#94a3b8;font-weight:700;">
              Total a Pagar
            </div>
            <div style="font-size:0.8rem;color:#cbd5e1;">Se actualiza automáticamente cada segundo</div>
          </div>
          <div class="total-amount" id="liveTotalAmount">${Core.formatCurrency(fee.amount, cfg.moneda)}</div>
        </div>

        <div style="margin-bottom:0.85rem;">
          <label for="placaInput" style="display:block;font-size:0.78rem;font-weight:700;color:var(--text-muted);margin-bottom:0.35rem;">
            Placa o referencia del vehículo (opcional)
          </label>
          <input
            type="text"
            id="placaInput"
            class="input mono"
            maxlength="16"
            placeholder="Ej. ABC-1234 o Sedán Rojo"
            value="${sess.placa_referencia || ''}"
          >
        </div>

        <div style="font-size:0.78rem;font-weight:700;color:var(--text-muted);margin-bottom:0.4rem;">
          Método de pago (Simulación Maqueta)
        </div>
        <div class="payment-methods" id="paymentMethodsGroup">
          <button type="button" class="pay-method-btn ${selectedPayMethod === 'tarjeta' ? 'active' : ''}" data-method="tarjeta">Tarjeta</button>
          <button type="button" class="pay-method-btn ${selectedPayMethod === 'qr' ? 'active' : ''}" data-method="qr">Transferencia QR</button>
          <button type="button" class="pay-method-btn ${selectedPayMethod === 'efectivo' ? 'active' : ''}" data-method="efectivo">Efectivo</button>
        </div>

        <button type="button" id="payNowBtn" class="btn btn-success btn-lg" style="width:100%;">
          Pagar Estacionamiento (${Core.formatCurrency(fee.amount, cfg.moneda)})
        </button>

        <p style="margin:0.65rem 0 0;font-size:0.76rem;color:var(--text-muted);text-align:center;">
          Importante: realiza el pago antes de retirar el vehículo para evitar una alerta de salida sin pago.
        </p>
      </div>
    `;

    bindPayActions(spot.id);
  }

  function renderReceiptHtml(sess, dur, cfg, alreadyExited) {
    const svgQr = Core.buildFolioMatrixSvg(sess.folio);
    return `
      <div class="ticket-box paid">
        <div class="ticket-header">
          <div>
            <span class="led-indicator led-green" style="margin-bottom:0.45rem;">
              <span class="led-dot"></span>${alreadyExited ? 'Salida Verificada • Pagado' : 'Pago Registrado • Salida Autorizada'}
            </span>
            <h3 style="margin:0.2rem 0 0;font-size:1.25rem;color:#065f46;">
              ¡Gracias por tu pago!
            </h3>
            <p style="margin:0.2rem 0 0;font-size:0.84rem;color:#047857;">
              ${alreadyExited
                ? 'Tu vehículo salió correctamente sin alertas.'
                : 'Ya puedes retirar tu coche del ' + (Core.ARDUINO_SPOTS.find((x) => x.id === sess.cajon_id)?.nombre || 'cajón') + ' sin generar alerta.'}
            </p>
          </div>
          <div class="mono" style="font-size:0.82rem;font-weight:700;color:#065f46;">${sess.folio}</div>
        </div>

        <div class="ticket-rows">
          <div class="ticket-cell">
            <div class="ticket-cell-label">Hora de Entrada</div>
            <div class="ticket-cell-value mono">${Core.formatDateTime(sess.hora_entrada)}</div>
          </div>
          <div class="ticket-cell">
            <div class="ticket-cell-label">Hora de Salida / Pago</div>
            <div class="ticket-cell-value mono">${Core.formatDateTime(sess.hora_salida || sess.hora_pago)}</div>
          </div>
          <div class="ticket-cell">
            <div class="ticket-cell-label">Tiempo Total</div>
            <div class="ticket-cell-value mono">${dur.hhmmss} (${dur.human})</div>
          </div>
          <div class="ticket-cell">
            <div class="ticket-cell-label">Monto Pagado</div>
            <div class="ticket-cell-value mono" style="color:#047857;">${Core.formatCurrency(sess.monto_pagado, cfg.moneda)}</div>
          </div>
        </div>

        <div class="qr-receipt">
          <div class="qr-box">${svgQr}</div>
          <div style="font-size:0.82rem;line-height:1.45;">
            <div><strong>Comprobante Digital</strong></div>
            <div>Cajón: <strong>#${sess.cajon_id}</strong> ${sess.placa_referencia ? `• Vehículo: <strong class="mono">${sess.placa_referencia}</strong>` : ''}</div>
            <div>Método: <strong style="text-transform:capitalize;">${sess.metodo_pago || 'tarjeta'}</strong></div>
            <div class="mono" style="font-size:0.74rem;color:var(--text-muted);margin-top:0.2rem;">Folio: ${sess.folio}</div>
          </div>
        </div>

        <div style="display:flex;gap:0.65rem;margin-top:1rem;flex-wrap:wrap;" class="no-print">
          <button type="button" id="printReceiptBtn" class="btn btn-outline" style="flex:1;">Imprimir Comprobante</button>
          <button type="button" id="clearReceiptBtn" class="btn btn-primary" style="flex:1;">Consultar Otro Cajón</button>
        </div>
      </div>
    `;
  }

  function bindPayActions(cajonId) {
    const group = document.getElementById('paymentMethodsGroup');
    if (group) {
      group.querySelectorAll('[data-method]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedPayMethod = btn.getAttribute('data-method');
          group.querySelectorAll('[data-method]').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
        });
      });
    }

    const payBtn = document.getElementById('payNowBtn');
    if (payBtn) {
      payBtn.addEventListener('click', async () => {
        const placaEl = document.getElementById('placaInput');
        const placaReferencia = placaEl ? placaEl.value : '';
        payBtn.disabled = true;
        payBtn.textContent = 'Procesando pago...';
        try {
          const receipt = await Store.paySpotSession({
            cajonId,
            metodoPago: selectedPayMethod,
            placaReferencia
          });
          lastPaidReceipt = receipt;
          lastTicketRenderKey = '';
          showToast(`Pago confirmado en Cajón ${cajonId}. ¡Buen viaje!`, 'success');
        } catch (err) {
          showToast(err.message || 'No se pudo procesar el pago.', 'danger');
          payBtn.disabled = false;
        }
      });
    }
  }

  function bindReceiptActions() {
    const printBtn = document.getElementById('printReceiptBtn');
    if (printBtn) {
      printBtn.addEventListener('click', () => window.print());
    }
    const clearBtn = document.getElementById('clearReceiptBtn');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        lastPaidReceipt = null;
        selectedSpotId = null;
        els.cajonInput.value = '';
        lastTicketRenderKey = '';
        if (currentSnapshot) {
          renderSpotsGrid(currentSnapshot);
          renderTicketPanel(currentSnapshot);
        }
      });
    }
  }

  function updateLiveTickOnly(snapshot) {
    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const cfg = snapshot.config;

    // Actualizar contadores de tarjetas de los 4 cajones
    snapshot.spots.forEach((spot) => {
      const timerEl = els.publicSpotsGrid.querySelector(`[data-spot-timer="${spot.id}"]`);
      if (timerEl && spot.ocupado && spot.activeSession && !spot.activeSession.pagado) {
        const secs = Core.computeElapsedSeconds(spot.activeSession.hora_entrada, nowMs);
        const dur = Core.formatDuration(secs);
        const fee = Core.calculateFee(
          secs,
          spot.activeSession.tarifa_hora || cfg.tarifa_hora,
          spot.activeSession.modo_cobro || cfg.modo_cobro
        );
        timerEl.textContent = `${dur.hhmmss} • $${fee.amount.toFixed(2)}`;
      }
    });

    // Actualizar ticket seleccionado
    if (!selectedSpotId) return;
    const spot = snapshot.spots.find((s) => s.id === selectedSpotId);
    if (!spot || !spot.ocupado || !spot.activeSession || spot.activeSession.pagado) return;

    const sess = spot.activeSession;
    const secs = Core.computeElapsedSeconds(sess.hora_entrada, nowMs);
    const dur = Core.formatDuration(secs);
    const fee = Core.calculateFee(secs, sess.tarifa_hora || cfg.tarifa_hora, sess.modo_cobro || cfg.modo_cobro);

    const timerVal = document.getElementById('liveTimerValue');
    const humanVal = document.getElementById('liveHumanDuration');
    const exitVal = document.getElementById('liveExitTimeValue');
    const totalVal = document.getElementById('liveTotalAmount');
    const payBtn = document.getElementById('payNowBtn');

    if (timerVal) timerVal.textContent = dur.hhmmss;
    if (humanVal) humanVal.textContent = dur.human;
    if (exitVal) exitVal.textContent = Core.formatDateTime(nowIso);
    if (totalVal) totalVal.textContent = Core.formatCurrency(fee.amount, cfg.moneda);
    if (payBtn && !payBtn.disabled) {
      payBtn.textContent = `Pagar Estacionamiento (${Core.formatCurrency(fee.amount, cfg.moneda)})`;
    }
  }

  els.spotLookupForm.addEventListener('submit', (e) => {
    e.preventDefault();
    selectSpot(Number(els.cajonInput.value));
  });

  initUrlSelection();

  Store.subscribe((snapshot) => {
    currentSnapshot = snapshot;
    renderHeaderAndRates(snapshot);
    renderSpotsGrid(snapshot);
    renderTicketPanel(snapshot);
  });

  // En la página pública también sincronizamos lectura en tiempo real
  Store.startRealtime({ enableDurationWriter: false });

  setInterval(() => {
    if (currentSnapshot) {
      updateLiveTickOnly(currentSnapshot);
    }
  }, 1000);
})();
