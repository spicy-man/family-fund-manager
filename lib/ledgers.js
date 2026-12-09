const fs = require('fs');
const path = require('path');
const { InputError, NotFoundError, StorageError } = require('./api-errors');
const { LOCK_NAME } = require('./data-directory-lock');
const { isSecondaryLedgerId } = require('./ledger-id');
const { MAX_LEDGERS, normalizeLedgerName, resolveLedgerSelection } = require('./ledger-shared');

// Selection belongs to a request, never to a process-wide current ledger.
function registerLedgerRoutes(app, { defaultStorage, createLedgerContext, getDefaultState }) {
  const root = path.dirname(defaultStorage.DB_FILE);
  const instances = new Map();

  function ledgerStorage(dir, { preserveInitialBackups = false } = {}) {
    return defaultStorage.createStorage({
      dataDir: dir,
      backupDir: path.join(defaultStorage.BACKUP_DIR, path.basename(dir)),
      sharedStorage: defaultStorage,
      preserveInitialBackups
    });
  }

  function directory(id) {
    if (!isSecondaryLedgerId(id)) throw new NotFoundError('账本不存在。');
    const dir = path.join(root, id);
    if (!fs.existsSync(dir)) throw new NotFoundError('账本不存在。');
    // Reject junctions/symlinks so a selected ledger cannot alias another one.
    if (!fs.lstatSync(dir).isDirectory() || fs.lstatSync(dir).isSymbolicLink() ||
        fs.realpathSync(dir).toLowerCase() !== path.join(fs.realpathSync(root), id).toLowerCase()) {
      throw new StorageError('账本目录无效。');
    }
    return dir;
  }

  function metadata(id) {
    const file = path.join(id === 'default' ? root : directory(id), 'ledger.json');
    if (id === 'default' && !fs.existsSync(file)) return { id, name: '账本1', isDefault: true };
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.id !== id || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 50) {
      throw new StorageError('账本信息损坏。');
    }
    return { id, name: value.name, isDefault: id === 'default' };
  }

  function list() {
    return [metadata('default'),
      ...fs.readdirSync(root)
        .filter(id => isSecondaryLedgerId(id) && fs.existsSync(path.join(root, id, 'ledger.json')))
        .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)))
        .map(metadata)];
  }

  function instance(id) {
    metadata(id);
    if (!instances.has(id)) {
      const dir = directory(id);
      const store = ledgerStorage(dir);
      try {
        const context = createLedgerContext(store);
        try { context.ensureLedgerMigrated?.(); } catch (_) { /* surfaced on ledger access */ }
        instances.set(id, { storage: store, router: context.router, getState: context.getState });
        context.syncLedgerBenchmarks();
      } catch (error) { store.releaseDataDirectoryLock(); throw error; }
    }
    return instances.get(id);
  }

  app.get('/api/ledgers', (_req, res, next) => {
    try { res.json({ success: true, data: list() }); } catch (error) { next(error); }
  });

  app.get('/api/ledgers/combined', (_req, res, next) => {
    try {
      const entries = list().map(ledger => ({
        ...ledger,
        state: ledger.id === 'default' ? getDefaultState() : instance(ledger.id).getState()
      }));
      res.json({ success: true, data: require('./combined-overview').combineLedgers(entries) });
    } catch (error) { next(error); }
  });

  app.post('/api/ledgers', (req, res, next) => {
    try {
      const name = normalizeLedgerName(req.body?.name);
      const entries = list();
      if (entries.length >= MAX_LEDGERS) throw new InputError(`最多可创建 ${MAX_LEDGERS} 个账本。`);
      let id;
      for (let number = 2; number <= 999; number++) {
        const candidate = 'ledger-' + number;
        if (!fs.existsSync(path.join(root, candidate))) { id = candidate; break; }
      }
      if (!id) throw new InputError('账本数量已达上限。');
      const dir = path.join(root, id);
      const backupDir = path.join(defaultStorage.BACKUP_DIR, id);
      const hadBackups = fs.existsSync(backupDir);
      const previousBackups = new Set(hadBackups ? fs.readdirSync(backupDir) : []);
      fs.mkdirSync(dir); // Never overwrite an existing directory.
      let store;
      try {
        store = ledgerStorage(dir, { preserveInitialBackups: true });
        // Initialize a fresh ledger; do not copy the default ledger's data.
        store.writeSnapshot(store.readDb(), store.readConfig(), store.readSettlements());
        const context = createLedgerContext(store);
        // Publish metadata only after all initialization has succeeded.
        store.atomicWriteFile(path.join(dir, 'ledger.json'), JSON.stringify({ id, name }, null, 2));
        instances.set(id, { storage: store, router: context.router, getState: context.getState });
      } catch (error) {
        try {
          store?.releaseDataDirectoryLock();
          // Keep an ambiguous lease intact. Only remove paths created by this
          // request, and preserve any backups that already existed.
          if (!fs.existsSync(path.join(dir, LOCK_NAME))) {
            fs.rmSync(dir, { recursive: true, force: true });
            if (!hadBackups) fs.rmSync(backupDir, { recursive: true, force: true });
            else for (const entry of fs.readdirSync(backupDir)) {
              if (!previousBackups.has(entry) && entry.startsWith('snapshot_backup_') && entry.endsWith('.zip')) {
                fs.unlinkSync(path.join(backupDir, entry));
              }
            }
          }
        } catch (cleanupError) { console.error('[Ledger creation cleanup]:', cleanupError); }
        throw error;
      }
      res.status(201).json({ success: true, data: metadata(id) });
    } catch (error) { next(error); }
  });

  app.patch('/api/ledgers/:id', (req, res, next) => {
    try {
      const id = req.params.id;
      const name = normalizeLedgerName(req.body?.name);
      metadata(id);
      const store = id === 'default' ? defaultStorage : instance(id).storage;
      store.atomicWriteFile(path.join(id === 'default' ? root : directory(id), 'ledger.json'), JSON.stringify({ id, name }, null, 2));
      res.json({ success: true, data: metadata(id) });
    } catch (error) { next(error); }
  });

  app.use('/api', (req, res, next) => {
    try {
      if (req.path === '/demo' || req.path.startsWith('/demo/')) return next();
      const id = resolveLedgerSelection(req.get('X-Ledger-Id'), req.query.ledger);
      if (id === 'default') return next();
      // Express strips /api at this mount; restore it for the isolated ledger router.
      const url = req.url;
      req.url = '/api' + url;
      instance(id).router(req, res, error => { req.url = url; next(error); });
    } catch (error) { next(error); }
  });
}

module.exports = { registerLedgerRoutes };
