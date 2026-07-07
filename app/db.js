// ============================================================
// ALKHAL227 — IndexedDB Layer (Dataset-Isolated v3)
// © ALKHAL_YOUSEF_FUAD_KAMEL — All Rights Reserved
// ============================================================
//
// Schema v3 introduces strict Dataset Isolation. Every candle,
// hourly candle, forecast, backtest, analysis cache and accuracy
// metric belongs to a `datasetId`. Datasets belong to instruments.
// One financial asset (instrument) can own many independent datasets.
//
// Object stores:
//   instruments      keyPath instrumentId
//   datasets         keyPath datasetId        idx by_instrument
//   candles          keyPath [datasetId,date] idx by_dataset
//   hourly_candles   keyPath [datasetId,datetime] idx by_dataset, by_dataset_date
//   forecasts        keyPath forecastId       idx by_dataset, by_dataset_fordate
//   forecast_results keyPath resultId         idx by_dataset, by_forecast
//   backtests        keyPath backtestId       idx by_dataset
//   model_settings   keyPath datasetId
//   meta             keyPath key   (app-level: activeDataset, etc.)
// ============================================================

const DB_NAME    = 'ALKHAL227_DB';
const DB_VERSION = 6;

let _db = null;

function uid(prefix) {
  return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// ── SCHEMA CREATION ──────────────────────────────────────────
function createSchemaV3(db) {
  if (!db.objectStoreNames.contains('instruments')) {
    const s = db.createObjectStore('instruments', { keyPath: 'instrumentId' });
    s.createIndex('by_name', 'name', { unique: false });
  }
  if (!db.objectStoreNames.contains('datasets')) {
    const s = db.createObjectStore('datasets', { keyPath: 'datasetId' });
    s.createIndex('by_instrument', 'instrumentId', { unique: false });
  }
  if (!db.objectStoreNames.contains('candles')) {
    const s = db.createObjectStore('candles', { keyPath: ['datasetId', 'date'] });
    s.createIndex('by_dataset', 'datasetId', { unique: false });
  }
  if (!db.objectStoreNames.contains('hourly_candles')) {
    const s = db.createObjectStore('hourly_candles', { keyPath: ['datasetId', 'datetime'] });
    s.createIndex('by_dataset', 'datasetId', { unique: false });
    s.createIndex('by_dataset_date', ['datasetId', 'date'], { unique: false });
  }
  if (!db.objectStoreNames.contains('forecasts')) {
    const s = db.createObjectStore('forecasts', { keyPath: 'forecastId' });
    s.createIndex('by_dataset', 'datasetId', { unique: false });
    s.createIndex('by_dataset_fordate', ['datasetId', 'forecastForDate'], { unique: false });
  }
  if (!db.objectStoreNames.contains('forecast_results')) {
    const s = db.createObjectStore('forecast_results', { keyPath: 'resultId' });
    s.createIndex('by_dataset', 'datasetId', { unique: false });
    s.createIndex('by_forecast', 'forecastId', { unique: false });
  }
  if (!db.objectStoreNames.contains('backtests')) {
    const s = db.createObjectStore('backtests', { keyPath: 'backtestId' });
    s.createIndex('by_dataset', 'datasetId', { unique: false });
  }
  if (!db.objectStoreNames.contains('model_settings')) {
    db.createObjectStore('model_settings', { keyPath: 'datasetId' });
  }
  if (!db.objectStoreNames.contains('meta')) {
    db.createObjectStore('meta', { keyPath: 'key' });
  }
  if (!db.objectStoreNames.contains('intraday_updates')) {
    const s = db.createObjectStore('intraday_updates', { keyPath: 'updateId' });
    s.createIndex('by_dataset', 'datasetId', { unique: false });
    s.createIndex('by_dataset_date', ['datasetId', 'intradayDate'], { unique: false });
  }
  // Phase 9 (v5): generic multi-timeframe candle store (M5, M15, M30, H4, … any non-D1/H1 tf)
  if (!db.objectStoreNames.contains('tf_candles')) {
    const s = db.createObjectStore('tf_candles', { keyPath: ['datasetId', 'timeframe', 'datetime'] });
    s.createIndex('by_dataset', 'datasetId', { unique: false });
    s.createIndex('by_dataset_tf', ['datasetId', 'timeframe'], { unique: false });
    s.createIndex('by_dataset_tf_date', ['datasetId', 'timeframe', 'date'], { unique: false });
  }
  // Phase 7.7 (v6): H1 scenario forecasts — fully isolated from daily forecasts.
  // Keyed by next-candle datetime so re-running a day upserts rather than duplicates.
  if (!db.objectStoreNames.contains('h1_scenario_forecasts')) {
    const s = db.createObjectStore('h1_scenario_forecasts', { keyPath: ['datasetId', 'forecastNextDatetime'] });
    s.createIndex('by_dataset', 'datasetId', { unique: false });
    s.createIndex('by_dataset_status', ['datasetId', 'status'], { unique: false });
  }
}

// ── MIGRATION (idempotent, runs once on upgrade to v3) ───────
function migrateLegacyInto(tx, legacy) {
  const instStore = tx.objectStore('instruments');
  const dsStore   = tx.objectStore('datasets');
  const candStore = tx.objectStore('candles');
  const hourStore = tx.objectStore('hourly_candles');
  const now = Date.now();

  const byInst = {}, hourByInst = {};
  (legacy.candles || []).forEach(c => {
    if (!c || !c.instrument || !c.date) return;
    (byInst[c.instrument] = byInst[c.instrument] || []).push(c);
  });
  (legacy.hourly || []).forEach(c => {
    if (!c || !c.instrument || !c.datetime) return;
    (hourByInst[c.instrument] = hourByInst[c.instrument] || []).push(c);
  });

  const names = new Set([
    ...(legacy.instruments || []).map(i => i.name).filter(Boolean),
    ...Object.keys(byInst),
    ...Object.keys(hourByInst),
  ]);

  names.forEach(name => {
    const instrumentId = 'inst_' + name;
    instStore.put({ instrumentId, name, displayName: name, createdAt: now, updatedAt: now });

    const datasetId = 'ds_legacy_' + name;
    const cs = (byInst[name] || []).slice().sort((a, b) => a.date.localeCompare(b.date));
    const hs = (hourByInst[name] || []).slice().sort((a, b) => a.datetime.localeCompare(b.datetime));

    dsStore.put({
      datasetId, instrumentId, instrumentName: name,
      label: name + ' — Legacy Dataset',
      sourceFileName: 'migrated',
      dataType: hs.length && !cs.length ? 'H1' : 'D1',
      dateStart: cs.length ? cs[0].date : (hs.length ? hs[0].date : null),
      dateEnd:   cs.length ? cs[cs.length - 1].date : (hs.length ? hs[hs.length - 1].date : null),
      dailyCount: cs.length, hourlyCount: hs.length,
      createdAt: now, updatedAt: now, isActive: false,
      notes: 'Auto-migrated from pre-dataset version (Legacy Dataset).'
    });

    cs.forEach(c => candStore.put({
      datasetId, instrumentId, instrumentName: name,
      date: c.date, open: c.open, high: c.high, low: c.low, close: c.close,
      volume: c.volume || 0, sourceFileName: 'migrated', createdAt: now
    }));
    hs.forEach(c => hourStore.put({
      datasetId, instrumentId, instrumentName: name,
      datetime: c.datetime, date: c.date, time: c.time || '00:00:00',
      open: c.open, high: c.high, low: c.low, close: c.close,
      volume: c.volume || 0, sourceFileName: 'migrated', createdAt: now
    }));
  });
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (_db) return resolve(_db);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    // Watchdog: if an upgrade is blocked by another connection and never
    // resolves, surface a clear, recoverable error instead of hanging forever.
    let settled = false;
    const watchdog = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('Database is busy updating in another ALKHAL227 tab. Close other tabs and reload.')); }
    }, 12000);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      const tx = e.target.transaction;
      const oldVersion = e.oldVersion;

      const legacyPresent = oldVersion >= 1 && oldVersion < 3 && db.objectStoreNames.contains('candles');

      const rebuild = (legacy) => {
        // Drop legacy stores whose keyPath/shape changed, then build v3 schema.
        ['candles', 'hourly_candles', 'instruments'].forEach(n => {
          if (db.objectStoreNames.contains(n)) db.deleteObjectStore(n);
        });
        createSchemaV3(db);
        if (legacy) {
          try { migrateLegacyInto(tx, legacy); } catch (err) { console.warn('Migration warning:', err); }
        }
      };

      if (legacyPresent) {
        const legacy = { candles: [], hourly: [], instruments: [] };
        const cReq = tx.objectStore('candles').getAll();
        cReq.onsuccess = () => {
          legacy.candles = cReq.result || [];
          const finishInstruments = () => {
            const iReq = tx.objectStore('instruments').getAll();
            iReq.onsuccess = () => { legacy.instruments = iReq.result || []; rebuild(legacy); };
            iReq.onerror   = () => rebuild(legacy);
          };
          if (db.objectStoreNames.contains('hourly_candles')) {
            const hReq = tx.objectStore('hourly_candles').getAll();
            hReq.onsuccess = () => { legacy.hourly = hReq.result || []; finishInstruments(); };
            hReq.onerror   = () => finishInstruments();
          } else finishInstruments();
        };
        cReq.onerror = () => rebuild(null);
      } else {
        createSchemaV3(db);
      }
    };

    req.onsuccess = (e) => {
      settled = true; clearTimeout(watchdog);
      _db = e.target.result;
      // If another tab later requests a higher version, close this connection
      // so that upgrade isn't blocked (prevents multi-tab hang on version bumps).
      _db.onversionchange = () => { try { _db.close(); } catch (_) {} _db = null; };
      resolve(_db);
    };
    // Another open connection (e.g. a second tab on an older version) is
    // blocking this upgrade. Warn but keep waiting; the watchdog will reject
    // if it never clears, so the app can show a recoverable message.
    req.onblocked = () => {
      console.warn('[DB] Upgrade blocked by another open connection. Close other ALKHAL227 tabs and reload.');
      if (typeof notify === 'function') { try { notify('Finishing a database update — close other ALKHAL227 tabs if this persists.', 'warn'); } catch (_) {} }
    };
    req.onerror   = (e) => { settled = true; clearTimeout(watchdog); reject(e.target.error); };
  });
}

// ── generic promise helpers ──────────────────────────────────
async function _tx(stores, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let out;
    fn(tx, (v) => { out = v; });
    tx.oncomplete = () => resolve(out);
    tx.onerror    = (e) => reject(e.target.error);
    tx.onabort    = (e) => reject(e.target.error);
  });
}
function _req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror   = (e) => reject(e.target.error);
  });
}
async function _getAllByIndex(store, indexName, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const idx = tx.objectStore(store).index(indexName);
    const req = idx.getAll(key);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror   = (e) => reject(e.target.error);
  });
}

// ── META (app-level small key/value) ─────────────────────────
async function getMeta(key) {
  const db = await openDB();
  const r = await _req(db.transaction('meta', 'readonly').objectStore('meta').get(key));
  return r ? r.value : null;
}
async function setMeta(key, value) {
  return _tx('meta', 'readwrite', (tx) => tx.objectStore('meta').put({ key, value }));
}

// ── INSTRUMENTS ──────────────────────────────────────────────
async function createInstrument(name) {
  name = String(name || '').trim().toUpperCase();
  if (!name) throw new Error('Instrument name required');
  const existing = (await getInstruments()).find(i => i.name === name);
  if (existing) return existing;
  const now = Date.now();
  const rec = { instrumentId: 'inst_' + name, name, displayName: name, createdAt: now, updatedAt: now };
  await _tx('instruments', 'readwrite', (tx) => tx.objectStore('instruments').put(rec));
  return rec;
}
async function getInstruments() {
  const db = await openDB();
  return _req(db.transaction('instruments', 'readonly').objectStore('instruments').getAll());
}
async function getInstrument(instrumentId) {
  const db = await openDB();
  const r = await _req(db.transaction('instruments', 'readonly').objectStore('instruments').get(instrumentId));
  return r || null;
}
async function updateInstrument(instrumentId, updates) {
  const cur = await getInstrument(instrumentId);
  if (!cur) return null;
  const next = { ...cur, ...updates, updatedAt: Date.now() };
  await _tx('instruments', 'readwrite', (tx) => tx.objectStore('instruments').put(next));
  return next;
}

// ── DATASETS ─────────────────────────────────────────────────
async function createDataset(instrumentId, metadata = {}) {
  const inst = await getInstrument(instrumentId);
  if (!inst) throw new Error('Instrument not found: ' + instrumentId);
  const now = Date.now();
  const rec = {
    datasetId: uid('ds'),
    instrumentId,
    instrumentName: inst.name,
    label: metadata.label || inst.name,
    sourceFileName: metadata.sourceFileName || '',
    dataType: metadata.dataType || 'D1',
    dateStart: metadata.dateStart || null,
    dateEnd:   metadata.dateEnd   || null,
    dailyCount:  metadata.dailyCount  || 0,
    hourlyCount: metadata.hourlyCount || 0,
    createdAt: now, updatedAt: now,
    isActive: false,
    notes: metadata.notes || ''
  };
  await _tx('datasets', 'readwrite', (tx) => tx.objectStore('datasets').put(rec));
  return rec;
}
async function getDatasetsByInstrument(instrumentId) {
  const list = await _getAllByIndex('datasets', 'by_instrument', instrumentId);
  return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}
async function getAllDatasets() {
  const db = await openDB();
  return _req(db.transaction('datasets', 'readonly').objectStore('datasets').getAll());
}
async function getDataset(datasetId) {
  const db = await openDB();
  const r = await _req(db.transaction('datasets', 'readonly').objectStore('datasets').get(datasetId));
  return r || null;
}
async function updateDataset(datasetId, updates) {
  const cur = await getDataset(datasetId);
  if (!cur) return null;
  const next = { ...cur, ...updates, updatedAt: Date.now() };
  await _tx('datasets', 'readwrite', (tx) => tx.objectStore('datasets').put(next));
  return next;
}
async function setActiveDataset(datasetId) {
  const target = await getDataset(datasetId);
  if (!target) throw new Error('Dataset not found');
  // single active dataset per instrument
  const siblings = await getDatasetsByInstrument(target.instrumentId);
  await _tx('datasets', 'readwrite', (tx) => {
    const store = tx.objectStore('datasets');
    siblings.forEach(d => store.put({ ...d, isActive: d.datasetId === datasetId }));
  });
  await setMeta('activeDataset', datasetId);
  return target;
}
async function getActiveDatasetId() { return getMeta('activeDataset'); }

async function deleteInstrument(instrumentId) {
  const datasets = await getDatasetsByInstrument(instrumentId);
  for (const d of datasets) await deleteDataset(d.datasetId);
  await _tx('instruments', 'readwrite', (tx) => tx.objectStore('instruments').delete(instrumentId));
  return true;
}

async function deleteDataset(datasetId) {
  // Safe cascade delete of one dataset and everything owned by it.
  const ds = await getDataset(datasetId);
  if (!ds) return false;
  const candleKeys = (await getCandles(datasetId)).map(c => [datasetId, c.date]);
  const hourlyKeys = (await getHourlyCandles(datasetId)).map(c => [datasetId, c.datetime]);
  const tfRecords  = await _getAllByIndex('tf_candles', 'by_dataset', datasetId);
  const h1Forecasts = await _getAllByIndex('h1_scenario_forecasts', 'by_dataset', datasetId);
  const forecasts  = await getForecasts(datasetId);
  const results    = await _getAllByIndex('forecast_results', 'by_dataset', datasetId);
  const backtests  = await getBacktests(datasetId);

  const intradayUpdates = await _getAllByIndex('intraday_updates', 'by_dataset', datasetId);

  await _tx(['datasets', 'candles', 'hourly_candles', 'tf_candles', 'h1_scenario_forecasts', 'forecasts', 'forecast_results', 'backtests', 'model_settings', 'intraday_updates'],
    'readwrite', (tx) => {
      candleKeys.forEach(k => tx.objectStore('candles').delete(k));
      hourlyKeys.forEach(k => tx.objectStore('hourly_candles').delete(k));
      tfRecords.forEach(c => tx.objectStore('tf_candles').delete([datasetId, c.timeframe, c.datetime]));
      h1Forecasts.forEach(f => tx.objectStore('h1_scenario_forecasts').delete([datasetId, f.forecastNextDatetime]));
      forecasts.forEach(f => tx.objectStore('forecasts').delete(f.forecastId));
      results.forEach(r => tx.objectStore('forecast_results').delete(r.resultId));
      backtests.forEach(b => tx.objectStore('backtests').delete(b.backtestId));
      tx.objectStore('model_settings').delete(datasetId);
      intradayUpdates.forEach(u => tx.objectStore('intraday_updates').delete(u.updateId));
      tx.objectStore('datasets').delete(datasetId);
    });
  const activeId = await getActiveDatasetId();
  if (activeId === datasetId) await setMeta('activeDataset', null);
  return true;
}

// ── DAILY CANDLES ────────────────────────────────────────────
async function bulkSaveCandles(datasetId, candles, options = {}) {
  const ds = await getDataset(datasetId);
  if (!ds) throw new Error('Dataset not found');
  const onProgress = options.onProgress;
  const db = await openDB();
  const CHUNK = 500;
  const now = Date.now();
  for (let i = 0; i < candles.length; i += CHUNK) {
    const chunk = candles.slice(i, i + CHUNK);
    await new Promise((resolve, reject) => {
      const tx = db.transaction('candles', 'readwrite');
      const store = tx.objectStore('candles');
      chunk.forEach(c => store.put({
        datasetId, instrumentId: ds.instrumentId, instrumentName: ds.instrumentName,
        date: c.date, open: c.open, high: c.high, low: c.low, close: c.close,
        volume: c.volume || 0, sourceFileName: options.sourceFileName || ds.sourceFileName || '',
        createdAt: now
      }));
      tx.oncomplete = resolve;
      tx.onerror = (e) => reject(e.target.error);
    });
    if (onProgress) onProgress(Math.min(i + CHUNK, candles.length), candles.length);
  }
}

// ── DAILY CANDLES — INCREMENTAL UPSERT (Phase 6) ────────────
async function bulkUpsertDailyCandles(datasetId, incomingCandles, options = {}) {
  const opts = {
    updateChangedCandles: true,
    skipUnchangedDuplicates: true,
    strictDatasetId: true,
    returnDetailedSummary: true,
    sourceFileName: '',
    onProgress: null,
    ...options,
  };
  const ds = await getDataset(datasetId);
  if (!ds) throw new Error('Dataset not found');
  const importStartedAt = Date.now();

  // Load existing candles into a map by date
  const existing = await getCandles(datasetId);
  const existingMap = {};
  existing.forEach(c => { existingMap[c.date] = c; });
  const existingBeforeCount = existing.length;

  let newInserted = 0, duplicateSkipped = 0, updatedChanged = 0, changedSkipped = 0;
  const conflicts = [];
  const toWrite = [];
  let firstNewDate = null, lastNewDate = null;

  const sorted = incomingCandles.slice().sort((a, b) => a.date.localeCompare(b.date));

  for (const inc of sorted) {
    const ex = existingMap[inc.date];
    if (!ex) {
      // New candle
      toWrite.push(inc);
      newInserted++;
      if (!firstNewDate) firstNewDate = inc.date;
      lastNewDate = inc.date;
    } else {
      // Compare OHLCV
      const same = ex.open === inc.open && ex.high === inc.high && ex.low === inc.low
                && ex.close === inc.close && (ex.volume || 0) === (inc.volume || 0);
      if (same) {
        duplicateSkipped++;
      } else {
        const diffs = [];
        if (ex.open !== inc.open) diffs.push('open');
        if (ex.high !== inc.high) diffs.push('high');
        if (ex.low !== inc.low) diffs.push('low');
        if (ex.close !== inc.close) diffs.push('close');
        if ((ex.volume || 0) !== (inc.volume || 0)) diffs.push('volume');
        if (opts.updateChangedCandles) {
          toWrite.push(inc);
          updatedChanged++;
        } else {
          changedSkipped++;
        }
        conflicts.push({ date: inc.date, existing: ex, incoming: inc, differences: diffs });
      }
    }
  }

  // Write in chunks
  if (toWrite.length > 0) {
    const db = await openDB();
    const CHUNK = 500;
    const now = Date.now();
    for (let i = 0; i < toWrite.length; i += CHUNK) {
      const chunk = toWrite.slice(i, i + CHUNK);
      await new Promise((resolve, reject) => {
        const tx = db.transaction('candles', 'readwrite');
        const store = tx.objectStore('candles');
        chunk.forEach(c => store.put({
          datasetId, instrumentId: ds.instrumentId, instrumentName: ds.instrumentName,
          date: c.date, open: c.open, high: c.high, low: c.low, close: c.close,
          volume: c.volume || 0, sourceFileName: opts.sourceFileName || ds.sourceFileName || '',
          createdAt: now
        }));
        tx.oncomplete = resolve;
        tx.onerror = (e) => reject(e.target.error);
      });
      if (opts.onProgress) opts.onProgress(Math.min(i + CHUNK, toWrite.length), toWrite.length);
    }
  }

  const afterCandles = await getCandles(datasetId);
  const importFinishedAt = Date.now();

  return {
    datasetId,
    incomingCount: sorted.length,
    existingBeforeCount,
    newInserted,
    duplicateSkipped,
    updatedChanged,
    changedSkipped,
    conflictCount: conflicts.length,
    existingAfterCount: afterCandles.length,
    firstIncomingDate: sorted.length ? sorted[0].date : null,
    lastIncomingDate: sorted.length ? sorted[sorted.length - 1].date : null,
    firstNewDate,
    lastNewDate,
    lastStoredDate: afterCandles.length ? afterCandles[afterCandles.length - 1].date : null,
    importStartedAt,
    importFinishedAt,
    mode: existingBeforeCount === 0 ? 'initial_d1_upload' : 'incremental_d1_update',
    conflicts: opts.returnDetailedSummary ? conflicts : [],
  };
}

async function addCandle(datasetId, candle) {
  const ds = await getDataset(datasetId);
  if (!ds) throw new Error('Dataset not found');
  return _tx('candles', 'readwrite', (tx) => tx.objectStore('candles').put({
    datasetId, instrumentId: ds.instrumentId, instrumentName: ds.instrumentName,
    date: candle.date, open: candle.open, high: candle.high, low: candle.low, close: candle.close,
    volume: candle.volume || 0, sourceFileName: candle.sourceFileName || 'manual', createdAt: Date.now()
  }));
}
async function getCandles(datasetId) {
  const list = await _getAllByIndex('candles', 'by_dataset', datasetId);
  return list.sort((a, b) => a.date.localeCompare(b.date));
}
async function getCandleByDate(datasetId, date) {
  const db = await openDB();
  const r = await _req(db.transaction('candles', 'readonly').objectStore('candles').get([datasetId, date]));
  return r || null;
}
async function getCandlesRange(datasetId, startDate, endDate) {
  const all = await getCandles(datasetId);
  return all.filter(c => (!startDate || c.date >= startDate) && (!endDate || c.date <= endDate));
}
async function countCandles(datasetId) {
  const db = await openDB();
  const idx = db.transaction('candles', 'readonly').objectStore('candles').index('by_dataset');
  return _req(idx.count(datasetId));
}

// ── HOURLY CANDLES ───────────────────────────────────────────
async function bulkSaveHourlyCandles(datasetId, hourly, options = {}) {
  const ds = await getDataset(datasetId);
  if (!ds) throw new Error('Dataset not found');
  const db = await openDB();
  const CHUNK = 500;
  const now = Date.now();
  for (let i = 0; i < hourly.length; i += CHUNK) {
    const chunk = hourly.slice(i, i + CHUNK);
    await new Promise((resolve, reject) => {
      const tx = db.transaction('hourly_candles', 'readwrite');
      const store = tx.objectStore('hourly_candles');
      chunk.forEach(c => store.put({
        datasetId, instrumentId: ds.instrumentId, instrumentName: ds.instrumentName,
        datetime: c.datetime, date: c.date, time: c.time || '00:00:00',
        open: c.open, high: c.high, low: c.low, close: c.close,
        volume: c.volume || 0, sourceFileName: options.sourceFileName || ds.sourceFileName || '',
        createdAt: now
      }));
      tx.oncomplete = resolve;
      tx.onerror = (e) => reject(e.target.error);
    });
    if (options.onProgress) options.onProgress(Math.min(i + CHUNK, hourly.length), hourly.length);
  }
}

// ── HOURLY CANDLES — INCREMENTAL UPSERT (Phase 6) ───────────
async function bulkUpsertHourlyCandles(datasetId, incomingCandles, options = {}) {
  const opts = {
    updateChangedCandles: true,
    skipUnchangedDuplicates: true,
    strictDatasetId: true,
    returnDetailedSummary: true,
    sourceFileName: '',
    onProgress: null,
    ...options,
  };
  const ds = await getDataset(datasetId);
  if (!ds) throw new Error('Dataset not found');
  const importStartedAt = Date.now();

  // Load existing hourly candles into a map by datetime
  const existing = await getHourlyCandles(datasetId);
  const existingMap = {};
  existing.forEach(c => { existingMap[c.datetime] = c; });
  const existingBeforeCount = existing.length;

  let newInserted = 0, duplicateSkipped = 0, updatedChanged = 0, changedSkipped = 0;
  const conflicts = [];
  const toWrite = [];
  let firstNewDatetime = null, lastNewDatetime = null;

  const sorted = incomingCandles.slice().sort((a, b) => a.datetime.localeCompare(b.datetime));

  for (const inc of sorted) {
    const ex = existingMap[inc.datetime];
    if (!ex) {
      toWrite.push(inc);
      newInserted++;
      if (!firstNewDatetime) firstNewDatetime = inc.datetime;
      lastNewDatetime = inc.datetime;
    } else {
      const same = ex.open === inc.open && ex.high === inc.high && ex.low === inc.low
                && ex.close === inc.close && (ex.volume || 0) === (inc.volume || 0);
      if (same) {
        duplicateSkipped++;
      } else {
        const diffs = [];
        if (ex.open !== inc.open) diffs.push('open');
        if (ex.high !== inc.high) diffs.push('high');
        if (ex.low !== inc.low) diffs.push('low');
        if (ex.close !== inc.close) diffs.push('close');
        if ((ex.volume || 0) !== (inc.volume || 0)) diffs.push('volume');
        if (opts.updateChangedCandles) {
          toWrite.push(inc);
          updatedChanged++;
        } else {
          changedSkipped++;
        }
        conflicts.push({ datetime: inc.datetime, existing: ex, incoming: inc, differences: diffs });
      }
    }
  }

  // Write in chunks
  if (toWrite.length > 0) {
    const db = await openDB();
    const CHUNK = 500;
    const now = Date.now();
    for (let i = 0; i < toWrite.length; i += CHUNK) {
      const chunk = toWrite.slice(i, i + CHUNK);
      await new Promise((resolve, reject) => {
        const tx = db.transaction('hourly_candles', 'readwrite');
        const store = tx.objectStore('hourly_candles');
        chunk.forEach(c => store.put({
          datasetId, instrumentId: ds.instrumentId, instrumentName: ds.instrumentName,
          datetime: c.datetime, date: c.date, time: c.time || '00:00:00',
          open: c.open, high: c.high, low: c.low, close: c.close,
          volume: c.volume || 0, sourceFileName: opts.sourceFileName || ds.sourceFileName || '',
          createdAt: now
        }));
        tx.oncomplete = resolve;
        tx.onerror = (e) => reject(e.target.error);
      });
      if (opts.onProgress) opts.onProgress(Math.min(i + CHUNK, toWrite.length), toWrite.length);
    }
  }

  const afterCount = await countHourlyCandles(datasetId);
  const importFinishedAt = Date.now();

  // Detect current-day partial state
  const today = new Date().toISOString().slice(0, 10);
  const todayCandles = sorted.filter(c => c.date === (sorted.length ? sorted[sorted.length - 1].date : today));
  const lastDate = sorted.length ? sorted[sorted.length - 1].date : null;

  return {
    datasetId,
    incomingCount: sorted.length,
    existingBeforeCount,
    newInserted,
    duplicateSkipped,
    updatedChanged,
    changedSkipped,
    conflictCount: conflicts.length,
    existingAfterCount: afterCount,
    firstIncomingDatetime: sorted.length ? sorted[0].datetime : null,
    lastIncomingDatetime: sorted.length ? sorted[sorted.length - 1].datetime : null,
    firstNewDatetime,
    lastNewDatetime,
    lastStoredDatetime: sorted.length ? sorted[sorted.length - 1].datetime : null,
    importStartedAt,
    importFinishedAt,
    mode: existingBeforeCount === 0 ? 'initial_h1_upload' : 'incremental_h1_update',
    conflicts: opts.returnDetailedSummary ? conflicts : [],
    currentDayH1Count: todayCandles.length,
    currentDayLastTime: todayCandles.length ? todayCandles[todayCandles.length - 1].time : null,
    currentDayDate: lastDate,
    isCurrentDayPartial: todayCandles.length > 0 && todayCandles.length < 20,
  };
}

async function getHourlyCandles(datasetId) {
  const list = await _getAllByIndex('hourly_candles', 'by_dataset', datasetId);
  return list.sort((a, b) => a.datetime.localeCompare(b.datetime));
}
async function getHourlyByDate(datasetId, dateStr) {
  const list = await _getAllByIndex('hourly_candles', 'by_dataset_date', [datasetId, dateStr]);
  return list.sort((a, b) => a.datetime.localeCompare(b.datetime));
}
async function getHourlyRange(datasetId, startDate, endDate) {
  const all = await getHourlyCandles(datasetId);
  return all.filter(c => (!startDate || c.date >= startDate) && (!endDate || c.date <= endDate));
}
async function countHourlyCandles(datasetId) {
  const db = await openDB();
  const idx = db.transaction('hourly_candles', 'readonly').objectStore('hourly_candles').index('by_dataset');
  return _req(idx.count(datasetId));
}

// ── MULTI-TIMEFRAME CANDLES (Phase 9 — M5 / M15 / M30 / H4 / …) ──
async function bulkSaveTFCandles(datasetId, timeframe, candles, options = {}) {
  const ds = await getDataset(datasetId);
  if (!ds) throw new Error('Dataset not found');
  const db = await openDB();
  const CHUNK = 800;
  const now = Date.now();
  for (let i = 0; i < candles.length; i += CHUNK) {
    const chunk = candles.slice(i, i + CHUNK);
    await new Promise((resolve, reject) => {
      const tx = db.transaction('tf_candles', 'readwrite');
      const store = tx.objectStore('tf_candles');
      chunk.forEach(c => store.put({
        datasetId, timeframe, instrumentId: ds.instrumentId, instrumentName: ds.instrumentName,
        datetime: c.datetime, date: c.date, time: c.time || '00:00',
        open: c.open, high: c.high, low: c.low, close: c.close,
        volume: c.volume || 0, sourceFileName: options.sourceFileName || '', createdAt: now,
      }));
      tx.oncomplete = resolve;
      tx.onerror = (e) => reject(e.target.error);
    });
    if (options.onProgress) options.onProgress(Math.min(i + CHUNK, candles.length), candles.length);
  }
}

// Incremental upsert: put() overwrites by composite key; count new vs existing.
async function bulkUpsertTFCandles(datasetId, timeframe, candles, options = {}) {
  const existingBefore = await countTFCandles(datasetId, timeframe);
  const existingKeys = new Set((await getTFCandles(datasetId, timeframe)).map(c => c.datetime));
  let newInserted = 0;
  candles.forEach(c => { if (!existingKeys.has(c.datetime)) newInserted++; });
  await bulkSaveTFCandles(datasetId, timeframe, candles, options);
  const existingAfter = await countTFCandles(datasetId, timeframe);
  const sorted = candles.slice().sort((a, b) => a.datetime.localeCompare(b.datetime));
  return {
    datasetId, timeframe, incomingCount: candles.length, existingBefore, existingAfter,
    newInserted, duplicateOrUpdated: candles.length - newInserted,
    firstDatetime: sorted.length ? sorted[0].datetime : null,
    lastDatetime: sorted.length ? sorted[sorted.length - 1].datetime : null,
    mode: existingBefore === 0 ? 'initial_tf_upload' : 'incremental_tf_update',
  };
}

async function getTFCandles(datasetId, timeframe) {
  const list = await _getAllByIndex('tf_candles', 'by_dataset_tf', [datasetId, timeframe]);
  return list.sort((a, b) => a.datetime.localeCompare(b.datetime));
}
async function getTFByDate(datasetId, timeframe, dateStr) {
  const list = await _getAllByIndex('tf_candles', 'by_dataset_tf_date', [datasetId, timeframe, dateStr]);
  return list.sort((a, b) => a.datetime.localeCompare(b.datetime));
}
async function countTFCandles(datasetId, timeframe) {
  const db = await openDB();
  const idx = db.transaction('tf_candles', 'readonly').objectStore('tf_candles').index('by_dataset_tf');
  return _req(idx.count([datasetId, timeframe]));
}
// All timeframes present for a dataset (tf_candles store only) → [{timeframe, count}]
async function getAvailableTimeframes(datasetId) {
  const all = await _getAllByIndex('tf_candles', 'by_dataset', datasetId);
  const map = {};
  all.forEach(c => { map[c.timeframe] = (map[c.timeframe] || 0) + 1; });
  return Object.entries(map).map(([timeframe, count]) => ({ timeframe, count }));
}
async function deleteTFCandles(datasetId, timeframe) {
  const list = await getTFCandles(datasetId, timeframe);
  const db = await openDB();
  const CHUNK = 800;
  for (let i = 0; i < list.length; i += CHUNK) {
    const chunk = list.slice(i, i + CHUNK);
    await new Promise((res, rej) => {
      const tx = db.transaction('tf_candles', 'readwrite');
      chunk.forEach(c => tx.objectStore('tf_candles').delete([datasetId, timeframe, c.datetime]));
      tx.oncomplete = res; tx.onerror = e => rej(e.target.error);
    });
  }
  return list.length;
}

// ── H1 SCENARIO FORECASTS (Phase 7.7 — isolated from daily forecasts) ──
async function saveH1ScenarioForecast(datasetId, forecast) {
  const db = await openDB();
  const rec = Object.assign({}, forecast, { datasetId, status: forecast.status || 'pending', savedAt: Date.now() });
  await new Promise((res, rej) => {
    const tx = db.transaction('h1_scenario_forecasts', 'readwrite');
    tx.objectStore('h1_scenario_forecasts').put(rec);   // upsert by [datasetId, forecastNextDatetime]
    tx.oncomplete = res; tx.onerror = e => rej(e.target.error);
  });
  return rec;
}
async function getH1ScenarioForecasts(datasetId) {
  const list = await _getAllByIndex('h1_scenario_forecasts', 'by_dataset', datasetId);
  return list.sort((a, b) => (a.forecastNextDatetime || '').localeCompare(b.forecastNextDatetime || ''));
}
async function getPendingH1ScenarioForecasts(datasetId) {
  return (await getH1ScenarioForecasts(datasetId)).filter(f => f.status !== 'resolved');
}
async function updateH1ScenarioForecast(datasetId, forecastNextDatetime, patch) {
  const db = await openDB();
  const key = [datasetId, forecastNextDatetime];
  const existing = await new Promise((res, rej) => {
    const tx = db.transaction('h1_scenario_forecasts', 'readonly');
    const r = tx.objectStore('h1_scenario_forecasts').get(key);
    r.onsuccess = () => res(r.result); r.onerror = e => rej(e.target.error);
  });
  if (!existing) return null;
  const merged = Object.assign({}, existing, patch);
  await new Promise((res, rej) => {
    const tx = db.transaction('h1_scenario_forecasts', 'readwrite');
    tx.objectStore('h1_scenario_forecasts').put(merged);
    tx.oncomplete = res; tx.onerror = e => rej(e.target.error);
  });
  return merged;
}
async function countH1ScenarioForecasts(datasetId) {
  const db = await openDB();
  const idx = db.transaction('h1_scenario_forecasts', 'readonly').objectStore('h1_scenario_forecasts').index('by_dataset');
  return _req(idx.count(datasetId));
}

// ── FORECASTS ────────────────────────────────────────────────
async function saveForecast(forecast) {
  const rec = { ...forecast };
  if (!rec.forecastId) rec.forecastId = uid('fc');
  if (rec.createdAt == null) rec.createdAt = Date.now();
  if (rec.status == null) rec.status = 'pending';
  await _tx('forecasts', 'readwrite', (tx) => tx.objectStore('forecasts').put(rec));
  return rec;
}
async function getForecasts(datasetId) {
  const list = await _getAllByIndex('forecasts', 'by_dataset', datasetId);
  return list.sort((a, b) => (a.forecastForDate || '').localeCompare(b.forecastForDate || ''));
}
async function getPendingForecasts(datasetId) {
  return (await getForecasts(datasetId)).filter(f => f.status !== 'resolved');
}
async function getForecastByDate(datasetId, forecastForDate) {
  const list = await _getAllByIndex('forecasts', 'by_dataset_fordate', [datasetId, forecastForDate]);
  return list.length ? list[0] : null;
}
async function getForecast(forecastId) {
  const db = await openDB();
  const r = await _req(db.transaction('forecasts', 'readonly').objectStore('forecasts').get(forecastId));
  return r || null;
}
async function updateForecastResult(forecastId, result) {
  const cur = await getForecast(forecastId);
  if (!cur) return null;
  const next = { ...cur, ...result };
  await _tx('forecasts', 'readwrite', (tx) => tx.objectStore('forecasts').put(next));
  if (result && result.resultRecord) {
    const rr = { ...result.resultRecord };
    if (!rr.resultId) rr.resultId = uid('res');
    await _tx('forecast_results', 'readwrite', (tx) => tx.objectStore('forecast_results').put(rr));
  }
  return next;
}
async function getForecastResults(datasetId) {
  return _getAllByIndex('forecast_results', 'by_dataset', datasetId);
}

// ── BACKTESTS ────────────────────────────────────────────────
async function saveBacktest(backtest) {
  const rec = { ...backtest };
  if (!rec.backtestId) rec.backtestId = uid('bt');
  if (rec.createdAt == null) rec.createdAt = Date.now();
  await _tx('backtests', 'readwrite', (tx) => tx.objectStore('backtests').put(rec));
  return rec;
}
async function getBacktests(datasetId) {
  const list = await _getAllByIndex('backtests', 'by_dataset', datasetId);
  return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}
async function getLatestBacktest(datasetId) {
  const list = await getBacktests(datasetId);
  return list.length ? list[list.length - 1] : null;
}

// ── MODEL SETTINGS ───────────────────────────────────────────
function defaultModelSettings(datasetId, instrumentId) {
  return {
    settingsId: 'ms_' + datasetId,
    datasetId, instrumentId: instrumentId || null,
    minSignalSamples: 20,
    bullishThreshold: 0.54,
    bearishThreshold: 0.46,
    neutralRange: 0.04,
    signalWeights: {},      // source -> multiplier (1.0 = neutral)
    lastOptimizedAt: null,
    createdAt: Date.now(), updatedAt: Date.now()
  };
}
async function getModelSettings(datasetId) {
  const db = await openDB();
  const rec = await _req(db.transaction('model_settings', 'readonly').objectStore('model_settings').get(datasetId));
  if (rec) return rec;
  const ds = await getDataset(datasetId);
  return defaultModelSettings(datasetId, ds ? ds.instrumentId : null);
}
async function saveModelSettings(datasetId, settings) {
  const cur = await getModelSettings(datasetId);
  const next = { ...cur, ...settings, datasetId, updatedAt: Date.now() };
  await _tx('model_settings', 'readwrite', (tx) => tx.objectStore('model_settings').put(next));
  return next;
}


// ── INTRADAY UPDATES (Phase 6) ───────────────────────────────
async function saveIntradayUpdate(update) {
  const rec = { ...update };
  if (!rec.updateId) rec.updateId = uid('iu');
  if (rec.createdAt == null) rec.createdAt = Date.now();
  await _tx('intraday_updates', 'readwrite', (tx) => tx.objectStore('intraday_updates').put(rec));
  return rec;
}
async function getIntradayUpdates(datasetId) {
  const list = await _getAllByIndex('intraday_updates', 'by_dataset', datasetId);
  return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}
async function getIntradayUpdatesByDate(datasetId, intradayDate) {
  const list = await _getAllByIndex('intraday_updates', 'by_dataset_date', [datasetId, intradayDate]);
  return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}
async function getLatestIntradayUpdate(datasetId) {
  const list = await getIntradayUpdates(datasetId);
  return list.length ? list[list.length - 1] : null;
}

// ── EXPORT / BACKUP ──────────────────────────────────────────
// Dumps every object store to a single JSON file the user can save.
// All datasetId relationships are preserved intact.
async function exportBackup() {
  const db = await openDB();
  const STORES = ['instruments','datasets','candles','hourly_candles','tf_candles','h1_scenario_forecasts',
                  'forecasts','forecast_results','backtests','model_settings','meta','intraday_updates'];
  const dump = {
    appName: 'ALKHAL227',
    exportVersion: 1,
    dbVersion: DB_VERSION,
    exportedAt: new Date().toISOString(),
    data: {}
  };
  for (const store of STORES) {
    try {
      dump.data[store] = await _req(db.transaction(store,'readonly').objectStore(store).getAll());
    } catch(e) {
      dump.data[store] = [];
    }
  }
  // summary for quick inspection
  dump.summary = {};
  STORES.forEach(s => { dump.summary[s] = (dump.data[s] || []).length; });

  const json = JSON.stringify(dump, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  const ts   = new Date().toISOString().slice(0,19).replace(/[T:]/g, '-');
  a.href = url; a.download = `ALKHAL227_Backup_${ts}.json`;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 2000);
  return dump.summary;
}

window.DB = {
  openDB, uid, getMeta, setMeta,
  // instruments
  createInstrument, getInstruments, getInstrument, updateInstrument, deleteInstrument,
  // datasets
  createDataset, getDatasetsByInstrument, getAllDatasets, getDataset, updateDataset,
  setActiveDataset, getActiveDatasetId, deleteDataset,
  // daily
  bulkSaveCandles, bulkUpsertDailyCandles, addCandle, getCandles, getCandleByDate, getCandlesRange, countCandles,
  // hourly
  bulkSaveHourlyCandles, bulkUpsertHourlyCandles, getHourlyCandles, getHourlyByDate, getHourlyRange, countHourlyCandles,
  // multi-timeframe (Phase 9)
  bulkSaveTFCandles, bulkUpsertTFCandles, getTFCandles, getTFByDate, countTFCandles, getAvailableTimeframes, deleteTFCandles,
  // H1 scenario forecasts (Phase 7.7)
  saveH1ScenarioForecast, getH1ScenarioForecasts, getPendingH1ScenarioForecasts, updateH1ScenarioForecast, countH1ScenarioForecasts,
  // forecasts
  saveForecast, getForecasts, getPendingForecasts, getForecastByDate, getForecast,
  updateForecastResult, getForecastResults,
  // backtests
  saveBacktest, getBacktests, getLatestBacktest,
  // model settings
  getModelSettings, saveModelSettings, defaultModelSettings,
  exportBackup,
  // intraday updates
  saveIntradayUpdate, getIntradayUpdates, getIntradayUpdatesByDate, getLatestIntradayUpdate,
};
