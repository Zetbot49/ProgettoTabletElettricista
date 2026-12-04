'use strict';

/* ==========================================================================
   Tablet Elettricista · logica applicativa
   - Controller con Inversion of Control: elaboraPreventivo(dati, apiClient)
   - Test doubles: stubApiSuccess (201, 300 ms) e mockApiOffline (ConnectionError)
   - Resilienza: buffer in localStorage con stato BUFFER_OFFLINE
   - runTests() eseguibile da console (e da Node per la CI)
   ========================================================================== */

const IVA = 0.22;
const ENDPOINT_PREVENTIVI = '/api/v1/preventivi';

/* Catalogo locale: serve sia per la UI sia per calcolare il totale offline. */
const CATALOGO_MATERIALI = Object.freeze({
  'QUADRO-IND': { descrizione: 'Quadro industriale 24 moduli', prezzo: 1450.0 },
  'CAVO-FG7-3G2.5': { descrizione: 'Cavo FG7 3G2,5 (100 m)', prezzo: 210.0 },
  'INTERRUTTORE-BTDIN': { descrizione: 'Interruttore magnetotermico', prezzo: 38.5 },
  'DIFF-PURO-25A': { descrizione: 'Differenziale puro 25 A', prezzo: 64.0 },
  'PRESA-SCHUKO': { descrizione: 'Presa Schuko IP44', prezzo: 12.9 },
});

const STORAGE_PREFIX = 'preventivi.v1';
const CHIAVI = Object.freeze({
  buffer: `${STORAGE_PREFIX}.buffer`,
  storico: `${STORAGE_PREFIX}.storico`,
});

/* --------------------------------------------------------------------------
   Utility
   -------------------------------------------------------------------------- */

function arrotonda(valore) {
  return Math.round((Number(valore) + Number.EPSILON) * 100) / 100;
}

function euro(valore) {
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: 'EUR',
    useGrouping: 'always', // forza "1.939,80 €" anche sui numeri a 4 cifre
    minimumFractionDigits: 2,
  }).format(Number.isFinite(Number(valore)) ? Number(valore) : 0);
}

function generaId(prefisso) {
  const casuale =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `${prefisso}-${Date.now()}-${casuale}`;
}

function calcolaPreventivo(dati) {
  const ore = Number(dati.ore);
  const tariffa = Number(dati.tariffa);
  const materiale = CATALOGO_MATERIALI[dati.codice_materiale];
  if (!materiale) {
    throw new Error(`Materiale sconosciuto: ${dati.codice_materiale}`);
  }
  const manodopera = arrotonda(ore * tariffa);
  const prezzoMateriale = arrotonda(materiale.prezzo);
  const imponibile = arrotonda(manodopera + prezzoMateriale);
  const totaleIvato = arrotonda(imponibile * (1 + IVA));

  return {
    cliente: String(dati.cliente).trim(),
    ore,
    tariffa,
    codice_materiale: dati.codice_materiale,
    descrizione_materiale: materiale.descrizione,
    prezzo_materiale: prezzoMateriale,
    manodopera,
    imponibile,
    totale_ivato: totaleIvato,
  };
}

/* --------------------------------------------------------------------------
   Validazione (contratto REST: 400 se il payload non e' valido)
   -------------------------------------------------------------------------- */

function validaDati(dati) {
  const errori = {};
  const cliente = typeof dati?.cliente === 'string' ? dati.cliente.trim() : '';
  const ore = Number(dati?.ore);
  const tariffa = Number(dati?.tariffa);
  const codice = dati?.codice_materiale;

  if (!cliente) errori.cliente = 'Inserisci il nome del cliente.';
  else if (cliente.length > 80) errori.cliente = 'Il nome del cliente supera 80 caratteri.';

  if (!Number.isFinite(ore) || !Number.isInteger(ore)) {
    errori.ore = 'Le ore devono essere un numero intero.';
  } else if (ore <= 0) {
    errori.ore = 'Le ore devono essere maggiori di zero.';
  } else if (ore > 1000) {
    errori.ore = 'Le ore non possono superare 1000.';
  }

  if (!Number.isFinite(tariffa)) errori.tariffa = 'Inserisci una tariffa numerica.';
  else if (tariffa <= 0) errori.tariffa = 'La tariffa deve essere maggiore di zero.';
  else if (tariffa > 10000) errori.tariffa = 'La tariffa non puo superare 10.000 €/h.';

  if (!codice || !CATALOGO_MATERIALI[codice]) {
    errori.codice_materiale = 'Seleziona un codice materiale valido.';
  }

  return {
    valido: Object.keys(errori).length === 0,
    errori,
    datiPuliti: { cliente, ore, tariffa, codice_materiale: codice },
  };
}

/* --------------------------------------------------------------------------
   Errori HTTP tipizzati
   -------------------------------------------------------------------------- */

class ApiError extends Error {
  constructor(status, message, body = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

/* --------------------------------------------------------------------------
   Persistenza locale (localStorage con fallback in memoria)
   -------------------------------------------------------------------------- */

function creaMemoria() {
  const mappa = new Map();
  return {
    getItem: (chiave) => (mappa.has(chiave) ? mappa.get(chiave) : null),
    setItem: (chiave, valore) => { mappa.set(chiave, String(valore)); },
    removeItem: (chiave) => { mappa.delete(chiave); },
    clear: () => mappa.clear(),
    get length() { return mappa.size; },
  };
}

let areaCache = null;

function areaPredefinita() {
  if (areaCache) return areaCache;
  try {
    if (typeof localStorage === 'undefined') throw new Error('localStorage assente');
    const sonda = `${STORAGE_PREFIX}.probe`;
    localStorage.setItem(sonda, '1');
    localStorage.removeItem(sonda);
    areaCache = localStorage;
  } catch {
    areaCache = creaMemoria();
  }
  return areaCache;
}

function creaStore(backing) {
  const area = backing || areaPredefinita();

  const leggiArray = (chiave) => {
    try {
      const grezzo = area.getItem(chiave);
      const dati = grezzo ? JSON.parse(grezzo) : [];
      return Array.isArray(dati) ? dati : [];
    } catch {
      return [];
    }
  };

  const scriviArray = (chiave, valori) => {
    try {
      area.setItem(chiave, JSON.stringify(valori));
      return true;
    } catch (errore) {
      console.warn('[store] scrittura non riuscita:', errore);
      return false;
    }
  };

  return {
    area,
    leggiBuffer: () => leggiArray(CHIAVI.buffer),
    leggiStorico: () => leggiArray(CHIAVI.storico),

    aggiungiBuffer(preventivo) {
      const buffer = leggiArray(CHIAVI.buffer);
      buffer.push(preventivo);
      return scriviArray(CHIAVI.buffer, buffer);
    },

    rimuoviBuffer(id) {
      const buffer = leggiArray(CHIAVI.buffer).filter((voce) => voce.id !== id);
      return scriviArray(CHIAVI.buffer, buffer);
    },

    aggiungiStorico(preventivo) {
      const storico = leggiArray(CHIAVI.storico);
      storico.unshift(preventivo);
      return scriviArray(CHIAVI.storico, storico.slice(0, 100));
    },
  };
}

/* --------------------------------------------------------------------------
   Test Doubles
   -------------------------------------------------------------------------- */

/**
 * Stub di POST /api/v1/preventivi: HTTP 201 Created dopo 300 ms.
 * Restituisce il totale calcolato lato "server" (QUADRO-IND: 1.939,80 €).
 */
function stubApiSuccess(dati, opzioni = {}) {
  const { delay = 300, adesso = () => new Date() } = opzioni;
  const preventivo = calcolaPreventivo(dati);

  return new Promise((resolve) => {
    setTimeout(() => {
      resolve({
        status: 201,
        ok: true,
        simulato: true,
        headers: { 'Content-Type': 'application/json' },
        data: {
          id: generaId('srv'),
          ...preventivo,
          stato: 'CONFERMATO',
          creato_il: adesso().toISOString(),
        },
      });
    }, Math.max(0, delay));
  });
}

/** Mock di guasto: la "prova del seminterrato" (piano -2, niente Wi-Fi). */
function mockApiOffline() {
  throw new Error('ConnectionError: Rete assente');
}

/**
 * Client HTTP reale. Su errore di rete (fetch assente, timeout, DNS) rilancia
 * un Error "ConnectionError", cosi il controller sa che deve bufferizzare.
 */
function creaApiClient(opzioni = {}) {
  const { timeoutMs = 8000, endpoint = ENDPOINT_PREVENTIVI } = opzioni;

  return async function apiClient(payload) {
    if (typeof fetch !== 'function') {
      throw new Error('ConnectionError: fetch non disponibile');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const risposta = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const testo = await risposta.text();
      let corpo = null;
      try {
        corpo = testo ? JSON.parse(testo) : null;
      } catch {
        corpo = { raw: testo };
      }

      return { status: risposta.status, ok: risposta.ok, data: corpo };
    } catch (errore) {
      const motivo = errore?.name === 'AbortError' ? 'timeout di rete' : errore?.message;
      throw new Error(`ConnectionError: ${motivo}`);
    } finally {
      clearTimeout(timer);
    }
  };
}

/* --------------------------------------------------------------------------
   Controller (IoC: la funzione di rete arriva come parametro)
   -------------------------------------------------------------------------- */

/**
 * Elabora e trasmette un preventivo. NON chiama mai fetch() direttamente.
 *
 * @param {{cliente:string, ore:number|string, tariffa:number|string, codice_materiale:string}} dati
 * @param {(payload:object)=>Promise<{status:number, ok?:boolean, data?:object}>} apiClient
 * @param {{onState?:Function, store?:object, adesso?:Function}} opzioni
 * @returns {Promise<{stato:'SUCCESS'|'OFFLINE_BUFFER'|'ERROR', status:number, preventivo?:object, errori?:object}>}
 */
async function elaboraPreventivo(dati, apiClient, opzioni = {}) {
  if (typeof apiClient !== 'function') {
    throw new TypeError('elaboraPreventivo richiede un apiClient (IoC).');
  }

  const {
    onState = () => {},
    store = creaStore(),
    adesso = () => new Date(),
  } = opzioni;

  /* 1. Validazione client → HTTP 400 simulato, nessuna chiamata di rete. */
  const verifica = validaDati(dati);
  if (!verifica.valido) {
    const messaggio = 'Dati non validi: correggi i campi evidenziati (HTTP 400 Bad Request).';
    onState('ERROR', {
      status: 400,
      title: 'Dati non validi',
      messaggio,
      errori: verifica.errori,
    });
    return { stato: 'ERROR', status: 400, errori: verifica.errori, messaggio };
  }

  const preventivoLocale = calcolaPreventivo(verifica.datiPuliti);

  /* 2. LOADING prima della chiamata: il pulsante viene disabilitato dalla UI. */
  onState('LOADING', { preventivo: preventivoLocale });

  try {
    const risposta = await apiClient({ ...verifica.datiPuliti });

    if (!risposta || !Number.isFinite(Number(risposta.status)) || risposta.status < 200 || risposta.status >= 300) {
      const status = risposta && Number.isFinite(risposta.status) ? risposta.status : 500;
      const messaggio = risposta?.data?.message || `Il server ha risposto HTTP ${status}.`;
      throw new ApiError(status, messaggio, risposta?.data ?? null);
    }

    /* 3a. SUCCESS: il totale fa fede la risposta del server. */
    const confermato = {
      ...preventivoLocale,
      ...(risposta.data || {}),
      stato: 'CONFERMATO',
      creato_il: risposta.data?.creato_il || adesso().toISOString(),
      id: risposta.data?.id || generaId('local'),
    };
    confermato.totale_ivato = arrotonda(
      Number.isFinite(Number(risposta.data?.totale_ivato))
        ? risposta.data.totale_ivato
        : preventivoLocale.totale_ivato
    );

    store.aggiungiStorico(confermato);
    onState('SUCCESS', { preventivo: confermato, simulato: Boolean(risposta.simulato), status: risposta.status });

    return { stato: 'SUCCESS', status: risposta.status, preventivo: confermato };
  } catch (errore) {
    /* 4xx = errore del client: mostralo, non bufferizzare. */
    if (errore instanceof ApiError && errore.status >= 400 && errore.status < 500) {
      onState('ERROR', {
        status: errore.status,
        title: 'Richiesta rifiutata',
        messaggio: errore.message,
      });
      return { stato: 'ERROR', status: errore.status, errori: {}, messaggio: errore.message };
    }

    /* 3b. OFFLINE_BUFFER: rete assente o guasto server → salva e continua. */
    const inBuffer = {
      ...preventivoLocale,
      id: generaId('buf'),
      stato: 'BUFFER_OFFLINE',
      creato_il: adesso().toISOString(),
      motivo: errore instanceof ApiError ? `HTTP ${errore.status}` : String(errore?.message || errore),
    };

    store.aggiungiBuffer(inBuffer);
    const buffer = store.leggiBuffer();

    onState('OFFLINE_BUFFER', {
      preventivo: inBuffer,
      bufferCount: buffer.length,
      messaggio: 'Rete assente. Preventivo salvato nel buffer locale.',
    });

    return { stato: 'OFFLINE_BUFFER', status: 0, preventivo: inBuffer, bufferCount: buffer.length, errore };
  }
}

/* --------------------------------------------------------------------------
   Mini-suite di test (console.assert) — Happy Path, 400, Offline
   -------------------------------------------------------------------------- */

async function runTests() {
  const risultati = [];
  const testApi = (dati, opzioni) => stubApiSuccess(dati, { delay: 5, ...opzioni });

  function check(nome, condizione, dettaglio) {
    const ok = Boolean(condizione);
    risultati.push({ nome, esito: ok ? 'PASS' : 'FAIL', dettaglio: dettaglio ?? '' });
    console.assert(ok, `FAIL → ${nome}`, dettaglio ?? '');
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${nome}${ok ? '' : ` → ${JSON.stringify(dettaglio)}`}`);
    return ok;
  }

  console.group('Mini-suite preventivi');

  /* --- Scenario 1: Happy Path (stub 201, totale ivato 1939.80) --- */
  const stato1 = [];
  const store1 = creaStore(creaMemoria());
  const esito1 = await elaboraPreventivo(
    { cliente: 'Impianti Milano', ore: 4, tariffa: 35.0, codice_materiale: 'QUADRO-IND' },
    (payload) => testApi(payload),
    { store: store1, onState: (stato) => stato1.push(stato) }
  );

  check('1. Happy path → stato SUCCESS', esito1.stato === 'SUCCESS' && stato1.includes('SUCCESS'), esito1.stato);
  check('1b. Macchina a stati: LOADING poi SUCCESS', stato1.join('>') === 'LOADING>SUCCESS', stato1.join('>'));
  check('1c. Totale ivato = 1939.80 €', esito1.preventivo.totale_ivato === 1939.8, esito1.preventivo.totale_ivato);
  check('1d. Preventivo CONFERMATO salvato nello storico', store1.leggiStorico().length === 1 && store1.leggiStorico()[0].stato === 'CONFERMATO');

  /* --- Scenario 2: Validazione ore = -2 → blocco 400 --- */
  let chiamateRete = 0;
  const store2 = creaStore(creaMemoria());
  const esito2 = await elaboraPreventivo(
    { cliente: 'Impianti Milano', ore: -2, tariffa: 35.0, codice_materiale: 'QUADRO-IND' },
    () => { chiamateRete += 1; return testApi({}); },
    { store: store2 }
  );

  check('2. ore = -2 → HTTP 400 Bad Request', esito2.stato === 'ERROR' && esito2.status === 400, esito2);
  check('2b. Nessuna chiamata di rete con dati invalidi', chiamateRete === 0, chiamateRete);
  check('2c. Errore associato al campo ore', Boolean(esito2.errori && esito2.errori.ore), esito2.errori);

  const esitoClienteVuoto = await elaboraPreventivo(
    { cliente: '   ', ore: 4, tariffa: 35.0, codice_materiale: 'QUADRO-IND' },
    () => { chiamateRete += 1; return testApi({}); },
    { store: creaStore(creaMemoria()) }
  );
  check('2d. Cliente vuoto → HTTP 400', esitoClienteVuoto.status === 400 && esitoClienteVuoto.errori.cliente, esitoClienteVuoto.status);

  /* --- Scenario 3: Resilienza offline → BUFFER_OFFLINE in localStorage --- */
  const area3 = creaMemoria();
  const store3 = creaStore(area3);
  const stato3 = [];
  const esito3 = await elaboraPreventivo(
    { cliente: 'Impianti Milano', ore: 4, tariffa: 35.0, codice_materiale: 'QUADRO-IND' },
    mockApiOffline,
    { store: store3, onState: (stato) => stato3.push(stato) }
  );

  const buffer3 = store3.leggiBuffer();
  const grezzo3 = area3.getItem('preventivi.v1.buffer');

  check('3. mockApiOffline → stato OFFLINE_BUFFER', esito3.stato === 'OFFLINE_BUFFER' && stato3.includes('OFFLINE_BUFFER'), esito3.stato);
  check('3b. Preventivo salvato con stato BUFFER_OFFLINE', buffer3.length === 1 && buffer3[0].stato === 'BUFFER_OFFLINE', buffer3);
  check('3c. Persistenza JSON nel localStorage', Boolean(grezzo3) && grezzo3.includes('BUFFER_OFFLINE'));
  check('3d. Totale calcolato anche offline (1939.80 €)', buffer3[0].totale_ivato === 1939.8, buffer3[0].totale_ivato);
  check('3e. Macchina a stati: LOADING poi OFFLINE_BUFFER', stato3.join('>') === 'LOADING>OFFLINE_BUFFER', stato3.join('>'));

  /* --- Riepilogo --- */
  const passati = risultati.filter((r) => r.esito === 'PASS').length;
  const falliti = risultati.length - passati;
  console.table(risultati);
  console.log(`${falliti === 0 ? 'TUTTI I TEST PASSATI' : 'TEST FALLITI'}: ${passati}/${risultati.length} (${falliti} falliti)`);
  console.groupEnd();

  return { totale: risultati.length, passati, falliti, risultati };
}

/* --------------------------------------------------------------------------
   UI (solo browser)
   -------------------------------------------------------------------------- */

const HAS_BACKEND = false; // metti true quando POST /api/v1/preventivi esiste davvero

function avviaInterfaccia() {
  const $ = (selettore) => document.querySelector(selettore);
  const app = $('#app');
  const form = $('#quoteForm');
  const submitBtn = $('#submitBtn');
  const simulaOffline = $('#simulaOffline');
  const netPill = $('#netPill');
  const netLabel = netPill.querySelector('.net-label');
  const store = creaStore();

  const campi = {
    cliente: $('#cliente'),
    ore: $('#ore'),
    tariffa: $('#tariffa'),
    codice_materiale: $('#codice_materiale'),
  };

  const apiRete = creaApiClient({ timeoutMs: 8000 });

  /* ---- Rete: badge e fallback demo ---- */
  function apiClientCorrente() {
    if (simulaOffline.checked) return mockApiOffline;
    return HAS_BACKEND ? apiRete : stubApiSuccess;
  }

  function aggiornaBadgeRete() {
    if (simulaOffline.checked) {
      netPill.dataset.status = 'simulated';
      netLabel.textContent = 'Piano −2 · rete simulata assente';
      return;
    }
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    netPill.dataset.status = online ? 'online' : 'offline';
    netLabel.textContent = online ? 'Rete attiva' : 'Rete assente';
  }

  /* ---- Lettura form ---- */
  function leggiForm() {
    return {
      cliente: campi.cliente.value,
      ore: campi.ore.value,
      tariffa: campi.tariffa.value,
      codice_materiale: campi.codice_materiale.value,
    };
  }

  /* ---- Stima live ---- */
  const stima = {
    manodopera: $('#estManodopera'),
    materiale: $('#estMateriale'),
    iva: $('#estIva'),
    totale: $('#estTotale'),
  };

  function aggiornaStima() {
    const ore = Number(campi.ore.value);
    const tariffa = Number(campi.tariffa.value);
    const materiale = CATALOGO_MATERIALI[campi.codice_materiale.value];

    if (!materiale || !Number.isFinite(ore) || ore <= 0 || !Number.isFinite(tariffa) || tariffa <= 0) {
      stima.manodopera.textContent = '—';
      stima.materiale.textContent = '—';
      stima.iva.textContent = '—';
      stima.totale.textContent = '—';
      return;
    }

    const manodopera = arrotonda(ore * tariffa);
    const imponibile = arrotonda(manodopera + materiale.prezzo);
    const iva = arrotonda(imponibile * IVA);

    stima.manodopera.textContent = euro(manodopera);
    stima.materiale.textContent = euro(materiale.prezzo);
    stima.iva.textContent = euro(iva);
    stima.totale.textContent = euro(arrotonda(imponibile + iva));
  }

  /* ---- Errori di campo ---- */
  function pulisciErrori() {
    Object.keys(campi).forEach((nome) => {
      const input = campi[nome];
      input.removeAttribute('aria-invalid');
      const errore = document.getElementById(`${nome}-error`);
      if (errore) {
        errore.textContent = '';
        errore.classList.remove('is-visible');
      }
    });
  }

  function segnalaErrori(errori) {
    pulisciErrori();
    let primoInvalido = null;
    Object.entries(errori || {}).forEach(([nome, messaggio]) => {
      const input = campi[nome];
      const errore = document.getElementById(`${nome}-error`);
      if (!input || !errore) return;
      input.setAttribute('aria-invalid', 'true');
      errore.textContent = messaggio;
      errore.classList.add('is-visible');
      if (!primoInvalido) primoInvalido = input;
    });
    if (primoInvalido) primoInvalido.focus();
  }

  /* ---- Macchina a stati ---- */
  function mostraStato(stato, info = {}) {
    app.dataset.state = stato;
    const inCorso = stato === 'LOADING';
    submitBtn.disabled = inCorso;
    submitBtn.setAttribute('aria-busy', String(inCorso));

    if (stato === 'SUCCESS') {
      const preventivo = info.preventivo;
      $('#successTotal').textContent = `Totale: ${euro(preventivo.totale_ivato)}`;
      $('#successMeta').textContent =
        `${preventivo.cliente} · ${preventivo.ore} h × ${euro(preventivo.tariffa)} + ${preventivo.codice_materiale}`;
      $('#successStatus').textContent = `HTTP ${info.status || 201} Created`;
      $('#successSimulated').hidden = !info.simulato;
    }

    if (stato === 'OFFLINE_BUFFER') {
      const preventivo = info.preventivo;
      $('#offlineMeta').textContent =
        `${preventivo.cliente} · ${preventivo.ore} h · ${euro(preventivo.totale_ivato)}`;
      const inAttesa = info.bufferCount ?? store.leggiBuffer().length;
      $('#offlineBufferCount').textContent =
        `${inAttesa} preventiv${inAttesa === 1 ? 'o' : 'i'} in attesa di sincronizzazione.`;
    }

    if (stato === 'ERROR') {
      $('#errorTitle').textContent = info.title || 'Operazione non riuscita';
      $('#errorMessage').textContent = info.messaggio || 'Controlla i dati e riprova.';
      $('#errorStatus').textContent =
        `HTTP ${info.status || 400} ${info.status === 404 ? 'Not Found' : info.status === 500 ? 'Internal Server Error' : 'Bad Request'}`;
      if (info.errori) segnalaErrori(info.errori);
    }

    if (stato === 'LOADING') {
      pulisciErrori();
      submitBtn.querySelector('.btn-label').textContent = 'Calcolo in corso...';
    } else {
      submitBtn.querySelector('.btn-label').textContent = 'Genera Preventivo';
    }
  }

  /* ---- Buffer locale ---- */
  const bufferList = $('#bufferList');
  const bufferCount = $('#bufferCount');
  const bufferNote = $('#bufferNote');
  const syncBtn = $('#syncBtn');
  const idleBufferHint = $('#idleBufferHint');

  function renderBuffer() {
    const buffer = store.leggiBuffer();
    bufferCount.textContent = String(buffer.length);
    syncBtn.disabled = buffer.length === 0;
    bufferList.innerHTML = '';

    if (buffer.length === 0) {
      bufferNote.textContent = 'Nessun preventivo in attesa di invio.';
    } else {
      bufferNote.textContent = 'Saranno inviati al rientro della rete.';
    }

    buffer.forEach((voce) => {
      const li = document.createElement('li');
      const sinistra = document.createElement('div');
      const cliente = document.createElement('span');
      cliente.className = 'buffer-cliente';
      cliente.textContent = voce.cliente;
      const sub = document.createElement('span');
      sub.className = 'buffer-sub';
      const data = voce.creato_il ? new Date(voce.creato_il).toLocaleString('it-IT') : 'data sconosciuta';
      sub.textContent = `${voce.codice_materiale} · ${data}`;
      sinistra.append(cliente, sub);

      const importo = document.createElement('span');
      importo.className = 'buffer-amount';
      importo.textContent = euro(voce.totale_ivato);

      li.append(sinistra, importo);
      bufferList.append(li);
    });

    idleBufferHint.hidden = buffer.length === 0;
    idleBufferHint.textContent = buffer.length
      ? `${buffer.length} preventiv${buffer.length === 1 ? 'o' : 'i'} nel buffer locale, pronti per la sincronizzazione.`
      : '';
  }

  /* ---- Sincronizzazione buffer ---- */
  async function sincronizza() {
    const buffer = store.leggiBuffer();
    if (buffer.length === 0) return;

    if (simulaOffline.checked) {
      bufferNote.textContent = 'Sei in modalità Piano −2: la sincronizzazione fallirà.';
      return;
    }

    syncBtn.disabled = true;
    syncBtn.textContent = 'Invio...';
    let inviati = 0;

    for (const voce of buffer) {
      try {
        const risposta = await stubApiSuccess(voce, { delay: 120 });
        const confermato = {
          ...voce,
          ...risposta.data,
          stato: 'CONFERMATO',
          creato_il: voce.creato_il,
          id: risposta.data.id,
        };
        store.rimuoviBuffer(voce.id);
        store.aggiungiStorico(confermato);
        inviati += 1;
      } catch {
        bufferNote.textContent = 'Sincronizzazione interrotta: rete ancora assente, buffer intatto.';
        break;
      }
    }

    syncBtn.textContent = 'Sincronizza';
    renderBuffer();
    if (inviati > 0) {
      bufferNote.textContent = `${inviati} preventiv${inviati === 1 ? 'o' : 'i'} sincronizzat${inviati === 1 ? 'o' : 'i'} con il server.`;
      if (app.dataset.state === 'OFFLINE_BUFFER') {
        const rimasti = store.leggiBuffer().length;
        $('#offlineBufferCount').textContent = rimasti === 0
          ? 'Buffer sincronizzato: nessun preventivo in attesa.'
          : `${rimasti} preventiv${rimasti === 1 ? 'o' : 'i'} ancora in attesa di sincronizzazione.`;
      }
      aggiornaStima();
    }
  }

  /* ---- Eventi ---- */
  form.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    if (submitBtn.disabled) return;

    const dati = leggiForm();
    const esito = await elaboraPreventivo(dati, apiClientCorrente(), {
      store,
      onState: (stato, info) => {
        mostraStato(stato, info);
        if (stato === 'SUCCESS' || stato === 'OFFLINE_BUFFER') renderBuffer();
      },
    });

    if (esito.stato === 'SUCCESS') {
      campi.cliente.value = '';
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
    aggiornaBadgeRete();
  });

  Object.values(campi).forEach((input) => {
    input.addEventListener('input', () => {
      aggiornaStima();
      if (input.getAttribute('aria-invalid') === 'true') {
        input.removeAttribute('aria-invalid');
        const errore = document.getElementById(`${input.id}-error`);
        if (errore) {
          errore.textContent = '';
          errore.classList.remove('is-visible');
        }
      }
    });
    input.addEventListener('change', aggiornaStima);
  });

  simulaOffline.addEventListener('change', aggiornaBadgeRete);
  syncBtn.addEventListener('click', sincronizza);

  window.addEventListener('online', aggiornaBadgeRete);
  window.addEventListener('offline', aggiornaBadgeRete);

  window.runTests = runTests;
  window.Preventivi = {
    elaboraPreventivo,
    validaDati,
    calcolaPreventivo,
    stubApiSuccess,
    mockApiOffline,
    creaApiClient,
    creaStore,
    creaMemoria,
    runTests,
    euro,
  };

  aggiornaBadgeRete();
  aggiornaStima();
  renderBuffer();
  mostraStato('IDLE');
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', avviaInterfaccia, { once: true });
  } else {
    avviaInterfaccia();
  }
}

/* Export per test Node/CI */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IVA,
    CATALOGO_MATERIALI,
    CHIAVI,
    validaDati,
    calcolaPreventivo,
    creaMemoria,
    creaStore,
    creaApiClient,
    stubApiSuccess,
    mockApiOffline,
    elaboraPreventivo,
    runTests,
    euro,
    arrotonda,
  };
}
