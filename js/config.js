/**
 * Configuración global del sistema SmartPark Automático IoT.
 * Enlazado al proyecto Supabase configurado y preparado para GitHub Pages.
 */
(function (globalScope) {
  const DEFAULT_APP_CONFIG = {
    supabaseUrl: 'https://qidwrxlfovuchxgzcdln.supabase.co',
    supabaseKey: 'sb_publishable_8z6Zj-VJTcTKjDdZzs1baQ_mLoApdBO',
    nombreEstacionamiento: 'SmartPark Automático IoT',
    tarifaHoraDefault: 50,
    modoCobroDefault: 'proporcional',
    moneda: 'MXN',
    syncIntervalMs: 3000,
    pollIntervalMs: 2500
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { DEFAULT_APP_CONFIG };
  }
  if (globalScope) {
    globalScope.SMARTPARK_DEFAULTS = DEFAULT_APP_CONFIG;
  }
})(typeof window !== 'undefined' ? window : globalThis);
