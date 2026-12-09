const { installLauncherGuard } = require('./lib/process-lifecycle');
const lifecycle = installLauncherGuard({ isMain: require.main === module });
const express = require('express');
const path = require('path');
const { randomUUID } = require('crypto');
const defaultStorage = require('./lib/storage');
const { localRequestPolicy } = require('./lib/local-request-policy');
const { migrateSettlementLedger } = require('./lib/settlement-ledger');
const { maxSequenceNumber, migrateEventSequences } = require('./lib/event-order');
const { isValidDate } = require('./lib/date-utils');
const { calculateStateFromDb } = require('./lib/calculator');
const { registerDemoRoutes } = require('./routes/demo');
const { registerApiRoutes } = require('./routes/api');
const { storedMemberIds } = require('./lib/stored-member-ids');
const {
  normalizeRemark,
  normalizeMemberName,
  stripSettlementEvents,
  buildReplayDb
} = require('./lib/ledger-shared');
const {
  fetchYahooPrices,
  fetchTickerAthData,
  fetchCnhRateFromApi
} = require('./lib/yahoo');
const {
  normalizeMarketHistory,
  replaceAdjustedTickerPrices,
  addUtcDays,
  benchmarkDates,
  historyRequestStart,
  mergeCustomBenchmarkCaches,
  materializeBenchmarkCaches
} = require('./lib/market-history');
const { normalizeCustomBenchmark } = require('./lib/custom-benchmark');
const {
  NotFoundError,
  StorageError,
  normalizeApiErrorResponses,
  apiErrorHandler
} = require('./lib/api-errors');

const PORT = process.env.PORT || 3000;
const EXTERNAL_SYNC_ENABLED = process.env.FUND_EXTERNAL_SYNC !== '0';
const DEPENDENCIES = require('./package.json').dependencies;
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "style-src-elem 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'none'",
  "media-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

// Market caches are shared, so their background workers must also be shared.
let benchmarkSyncQueue = Promise.resolve();
const tickerRefreshState = {};

function createLedgerContext(storage, { rootDir = path.dirname(defaultStorage.DB_FILE) } = {}) {
  const router = express.Router();
  let _stateCache = null;
  let _stateDirty = true;
  let _settlementLedgerValidated = false;
  let _sharedRevision = -1;

  function invalidateState({ resetMigration = false } = {}) {
    if (resetMigration) _settlementLedgerValidated = false;
    _stateCache = null;
    _stateDirty = true;
  }

  function runStorageWrite(action, message, { resetMigration = false, clearOnError = false } = {}) {
    try {
      const result = action();
      invalidateState({ resetMigration });
      return result;
    } catch (error) {
      if (clearOnError) {
        storage.clearDbCache();
        invalidateState({ resetMigration: true });
      }
      throw new StorageError(message, { cause: error });
    }
  }

  function runStorageRead(action, message) {
    try {
      return action();
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError(message, { cause: error });
    }
  }

  /**
   * Explicit one-time migration step for legacy ledgers (embedded settlements,
   * missing event sequence numbers, high-water marks, and settlement algorithm
   * versions). Invoked eagerly on server/ledger startup so normal read paths
   * stay side-effect free.
   */
  function ensureLedgerMigrated() {
    if (_settlementLedgerValidated) return;
    let db = storage.readDb();
    let settlementLedger = storage.readSettlements();
    const legacy = db.events.filter(event =>
      event.type === 'performance_settlement' || event.type === 'performance_settlement_reversal'
    );
    let movedLegacyRecords = false;
    let orderMigration = { migrated: false };
    if (legacy.length && settlementLedger.records.length === 0) {
      // Preserve the exact interleaving of legacy normal and settlement events
      // before moving settlement records to their dedicated ledger.
      orderMigration = migrateEventSequences(db.events);
      settlementLedger = { version: 1, records: legacy };
      db = { ...db, events: stripSettlementEvents(db.events) };
      movedLegacyRecords = true;
    }
    const combinedOrderMigration = migrateEventSequences(db.events, settlementLedger.records);
    const dbHighWater = db.lastEventSequence ?? 0;
    const settlementHighWater = settlementLedger.lastEventSequence ?? 0;
    if (!Number.isSafeInteger(dbHighWater) || dbHighWater < 0 ||
        !Number.isSafeInteger(settlementHighWater) || settlementHighWater < 0) {
      throw new Error('账本包含无效的事件顺序号高水位。');
    }
    const derivedHighWater = Math.max(
      dbHighWater,
      settlementHighWater,
      maxSequenceNumber(db.events, settlementLedger.records)
    );
    const highWaterMigrated = derivedHighWater > 0 && db.lastEventSequence !== derivedHighWater;
    if (highWaterMigrated) db.lastEventSequence = derivedHighWater;
    const migration = migrateSettlementLedger(db, settlementLedger);
    settlementLedger = migration.ledger;
    if (movedLegacyRecords || orderMigration.migrated || combinedOrderMigration.migrated ||
        highWaterMigrated || migration.migrated) {
      storage.writeSnapshot(db, storage.readConfig(), settlementLedger);
    }
    _settlementLedgerValidated = true;
  }

  const readCoreDb = () => runStorageRead(() => {
    ensureLedgerMigrated();
    return storage.readDb();
  }, '数据库读取失败。');

  const buildReplayInput = () => runStorageRead(() => buildReplayDb(
    readCoreDb(),
    storage.readSettlements(),
    {
      customBenchmarkCache: storage.readCustomBenchmarkCache(),
      indexCache: storage.readIndexCache(),
      marketHistory: storage.readMarketHistory(),
      cnhRate: storage.readCnhRateCache().rate
    }
  ), '数据库读取失败。');

  const writeDb = dbData => runStorageWrite(
    () => storage.writeDb({ ...dbData, events: stripSettlementEvents(dbData.events) }),
    '数据库写入失败。',
    { clearOnError: true }
  );
  const writeIndexCache = cacheData => runStorageWrite(() => storage.writeIndexCache(cacheData), '指数缓存写入失败。');
  const writeCustomBenchmarkCache = cacheData => runStorageWrite(() => storage.writeCustomBenchmarkCache(cacheData), '自定义标的缓存写入失败。');
  const writeMarketHistory = history => runStorageWrite(() => storage.writeMarketHistory(history), '逐日行情历史写入失败。');
  const readCnhRate = () => runStorageRead(() => storage.readCnhRateCache().rate, '汇率缓存读取失败。');
  const writeCnhRate = (rate, options) => runStorageWrite(() => storage.writeCnhRateCache(rate, options), '汇率缓存写入失败。');
  const readSettlements = () => runStorageRead(() => storage.readSettlements(), '结算账本读取失败。');
  const writeSettlements = data => runStorageWrite(() => storage.writeSettlements(data), '结算账本写入失败。', { clearOnError: true });
  const readConfig = () => runStorageRead(() => storage.readConfig(), '配置读取失败。');
  const writeConfig = configData => runStorageWrite(() => storage.writeConfig(configData), '配置写入失败。');
  const writeSnapshot = (dbData, configData, settlementsData) => runStorageWrite(
    () => storage.writeSnapshot(dbData, configData, settlementsData),
    '快照写入失败。',
    { resetMigration: true, clearOnError: true }
  );

  function calculateState() {
    const config = storage.readConfig();
    return calculateStateFromDb({
      ...buildReplayInput(),
      customBenchmark: config.customBenchmark || null,
      customBenchmark2: config.customBenchmark2 || null
    });
  }

  function getState() {
    const revision = storage.getSharedRevision?.() ?? 0;
    if (revision !== _sharedRevision) { _stateDirty = true; _sharedRevision = revision; }
    if (!_stateDirty && _stateCache) return _stateCache;
    _stateCache = calculateState();
    _stateDirty = false;
    return _stateCache;
  }

  function ensureIndexCache(dates) {
    const requestedDates = [...(dates || [])];
    const task = benchmarkSyncQueue.then(() => syncBenchmarkHistory(requestedDates));
    benchmarkSyncQueue = task.catch(() => {});
    return task;
  }

  async function syncBenchmarkHistory(dates) {
    if (!dates || dates.length === 0) return;
    const benchmarkClosePolicy = 'previous';
    const config = storage.readConfig();
    const customBenchmarks = [
      normalizeCustomBenchmark(config.customBenchmark),
      normalizeCustomBenchmark(config.customBenchmark2)
    ];
    dates = [...new Set([...dates, ...buildReplayInput().events.map(event => event.date),
      ...Object.keys(storage.readIndexCache()), ...Object.keys(storage.readCustomBenchmarkCache())])];
    const datesToBuild = benchmarkDates(dates);
    if (datesToBuild.length === 0) return;
    const requestedTickers = [...new Set([
      'VOO',
      'QQQM',
      ...customBenchmarks.flatMap(benchmark =>
        benchmark ? benchmark.components.map(component => component.ticker) : [])
    ])];

    console.log(`⏳ [Yahoo Sync Worker] Updating daily history for ${requestedTickers.length} benchmark tickers...`);

    try {
      let history = normalizeMarketHistory(storage.readMarketHistory());
      const fetchedPrices = new Map();
      const oldestRequired = addUtcDays(datesToBuild[0], -14);
      const today = new Date().toISOString().slice(0, 10);
      const nowSec = Math.floor(Date.now() / 1000);
      let changed = false;

      // Refresh the entire series, including every historical adjustment factor.
      await Promise.all(requestedTickers.map(async ticker => {
        const record = history.tickers[ticker];
        const requestStart = historyRequestStart(record, oldestRequired);
        const prices = await fetchYahooPrices(
          ticker,
          Math.floor(Date.parse(`${requestStart}T00:00:00Z`) / 1000),
          nowSec,
          { adjusted: true }
        );
        fetchedPrices.set(ticker, { prices, requestStart });
      }));

      // Network requests may overlap a settings edit or cache restore. Merge into
      // the latest shared history and materialize the currently selected recipes.
      history = normalizeMarketHistory(storage.readMarketHistory());
      for (const [ticker, { prices, requestStart }] of fetchedPrices) {
        changed = replaceAdjustedTickerPrices(history, ticker, prices, {
          from: requestStart,
          through: today
        }) || changed;
      }

      if (changed) {
        history.updatedAt = new Date().toISOString();
        writeMarketHistory(history);
      }

      const latestConfig = storage.readConfig();
      const latestBenchmarks = [normalizeCustomBenchmark(latestConfig.customBenchmark),
        normalizeCustomBenchmark(latestConfig.customBenchmark2)];
      dates = [...new Set([...dates, ...buildReplayInput().events.map(event => event.date),
        ...Object.keys(storage.readIndexCache()), ...Object.keys(storage.readCustomBenchmarkCache())])];
      const materialized = materializeBenchmarkCaches(
        dates,
        history,
        latestBenchmarks,
        benchmarkClosePolicy
      );
      writeIndexCache({ ...storage.readIndexCache(), ...materialized.indexCache });
      writeCustomBenchmarkCache(mergeCustomBenchmarkCaches(
        storage.readCustomBenchmarkCache(),
        materialized.customBenchmarkCache
      ));
      console.log(`✅ [Yahoo Sync Worker] Daily history saved and ${materialized.dates.length} NAV-date snapshots rebuilt.`);
    } catch (err) {
      console.error(`❌ [Yahoo Sync Worker Error]:`, err.message);
    }
  }

  function syncLedgerBenchmarks() {
    // Existing ledgers opened after startup need the same refresh as the default.
    if (EXTERNAL_SYNC_ENABLED) try {
      const db = buildReplayInput();
      if (db.events && db.events.length > 0) {
        return ensureIndexCache(db.events.map(e => e.date));
      }
    } catch (err) {
      console.error('❌ [Yahoo Sync Startup Error]:', err);
    }
  }

  registerApiRoutes(router, {
    tickerRefreshState,
    restoreSharedSettings: storage.restoreSharedSettings !== false,
    getStoredMemberIds: () => storedMemberIds(rootDir),
    readCoreDb,
    readDb: buildReplayInput,
    readCnhRate,
    writeDb,
    readSettlements,
    writeSettlements,
    getState,
    readConfig,
    writeConfig,
    readTickerCache: storage.readTickerCache,
    writeTickerCache: storage.writeTickerCache,
    writeSnapshot,
    writeIndexCache,
    writeCnhRate,
    ensureIndexCache: EXTERNAL_SYNC_ENABLED ? ensureIndexCache : () => {},
    calculateStateFromDb,
    fetchCnhRateFromApi,
    isValidDate,
    normalizeRemark,
    normalizeMemberName,
    fetchTickerAthData: EXTERNAL_SYNC_ENABLED ? fetchTickerAthData : async () => ({}),
    randomUUID
  });

  return {
    router,
    getState,
    calculateStateFromDb,
    ensureIndexCache,
    ensureLedgerMigrated,
    syncLedgerBenchmarks,
    writeCnhRate
  };
}

function createLedgerApplication(storage, { multiLedger = false } = {}) {
  const app = express();
  const rootDir = path.dirname(storage.DB_FILE);

  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(localRequestPolicy);

  const IMMUTABLE_ASSET_OPTIONS = { immutable: true, index: false, maxAge: '1y' };
  const vendorAssets = [
    {
      url: '/vendor/hyalite/0.5.0/hyalite.js',
      file: path.join(__dirname, 'public', 'vendor', 'hyalite', '0.5.0', 'hyalite.js')
    },
    {
      url: `/vendor/chart.js/${DEPENDENCIES['chart.js']}/chart.umd.min.js`,
      file: path.join(path.dirname(require.resolve('chart.js')), 'chart.umd.min.js')
    },
    {
      url: `/vendor/sortablejs/${DEPENDENCIES.sortablejs}/Sortable.min.js`,
      file: require.resolve('sortablejs/Sortable.min.js')
    },
    {
      url: `/vendor/fonts/inter/${DEPENDENCIES['@fontsource-variable/inter']}/index.css`,
      file: require.resolve('@fontsource-variable/inter/index.css')
    },
    {
      url: `/vendor/fonts/outfit/${DEPENDENCIES['@fontsource-variable/outfit']}/index.css`,
      file: require.resolve('@fontsource-variable/outfit/index.css')
    }
  ];

  vendorAssets.forEach(({ url, file }) => {
    app.get(url, (req, res) => res.sendFile(file, {
      headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }
    }));
  });

  [
    ['inter', '@fontsource-variable/inter'],
    ['outfit', '@fontsource-variable/outfit']
  ].forEach(([family, packageName]) => {
    const version = DEPENDENCIES[packageName];
    const filesDirectory = path.join(path.dirname(require.resolve(`${packageName}/index.css`)), 'files');
    app.use(`/vendor/fonts/${family}/${version}/files`, express.static(filesDirectory, IMMUTABLE_ASSET_OPTIONS));
  });

  app.use('/api', normalizeApiErrorResponses);
  app.use(express.json({ limit: '5mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  registerDemoRoutes(app, {
    calculateStateFromDb,
    publicDirectory: path.join(__dirname, 'public')
  });

  const context = createLedgerContext(storage, { rootDir });
  if (multiLedger) {
    require('./lib/ledgers').registerLedgerRoutes(app, {
      defaultStorage: storage,
      createLedgerContext: store => createLedgerContext(store, { rootDir }),
      getDefaultState: context.getState
    });
  }
  app.use(context.router);

  app.use('/api', (req, _res, next) => next(new NotFoundError('未找到该 API 接口。')));
  app.use(apiErrorHandler);

  function startServer({
    port = PORT,
    host = '127.0.0.1',
    openBrowser = false,
    launchBrowser = url => {
      const command = process.platform === 'win32' ? 'rundll32.exe' :
        process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
      const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
      require('./lib/runtime-children').runFile(command, args, { windowsHide: true }, error => {
        if (error) console.error('[浏览器打开失败] 请手动访问：', url);
      });
    }
  } = {}) {
    const server = app.listen(port, host, () => {
      console.log(`====================================================`);
      console.log(`🚀 家庭基金账目管理系统已在本地成功启动！`);
      console.log(`🌐 访问地址：http://localhost:${server.address().port}`);
      console.log(`📂 数据存储路径：${storage.DB_FILE}`);
      console.log(`====================================================`);

      try {
        context.ensureLedgerMigrated();
      } catch (err) {
        console.error('❌ [Startup Migration Error]:', err);
      }

      // 启动时静默同步一次汇率与美股指数数据
      const initialRateCache = EXTERNAL_SYNC_ENABLED ? JSON.stringify(storage.readCnhRateCache()) : null;
      if (EXTERNAL_SYNC_ENABLED) fetchCnhRateFromApi().then(rate => {
        if (rate && JSON.stringify(storage.readCnhRateCache()) === initialRateCache) {
          try {
            context.writeCnhRate(rate, { source: 'startup-sync' });
            console.log(`🌍 [Auto-Sync] 系统成功自适应获取全球最新汇率：1 USD = ${rate} CNH`);
          } catch (err) {
            console.error('Failed to auto-save fetched CNH rate:', err);
          }
        }
      });

      context.syncLedgerBenchmarks();
      if (openBrowser) {
        launchBrowser(`http://localhost:${server.address().port}`);
      }
    });
    return server;
  }

  return {
    app,
    getState: context.getState,
    calculateStateFromDb,
    ensureIndexCache: context.ensureIndexCache,
    ensureLedgerMigrated: context.ensureLedgerMigrated,
    syncLedgerBenchmarks: context.syncLedgerBenchmarks,
    startServer
  };
}

const { app, ensureIndexCache, startServer } = createLedgerApplication(defaultStorage, { multiLedger: true });

if (require.main === module) {
  const server = startServer({ openBrowser: process.argv.includes('--open-browser') });
  lifecycle.attachServer(server, { port: PORT });
}

module.exports = { app, calculateStateFromDb, ensureIndexCache, startServer, createLedgerApplication };
