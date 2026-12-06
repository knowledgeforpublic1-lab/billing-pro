const express = require('express');
const rateLimit = require('express-rate-limit');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const createService = require('./daily-progress-service');
const createDrive = require('./daily-drive');
const crypto = require('node:crypto');
const { readDailyProgressData, newerReport, reportKey, locationId: normalizeLocation } = require('./daily-progress-data');
const { canonicalContractorId, normalize: normalizeContractorId } = require('./daily-progress-identities');

function normId(value) {
    return normalizeContractorId(value);
}
function mergeContractorByName(map, entry, preferIncomingId = false) {
    if (!entry || (!entry.id && !entry.name)) return;
    const key = normId(entry.name || entry.id);
    if (!key) return;
    const existing = map.get(key);
    if (!existing) {
        map.set(key, { project: '', feeder: '', engineer: '', ...entry });
        return;
    }
    map.set(key, {
        ...existing,
        ...entry,
        id: preferIncomingId ? (entry.id || existing.id) : (existing.id || entry.id),
        name: entry.name || existing.name,
        project: entry.project || existing.project || '',
        feeder: entry.feeder || existing.feeder || '',
        engineer: entry.engineer || existing.engineer || ''
    });
}
function loadScript(file, globalName) {
    const sandbox = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/data', file), 'utf8'), sandbox);
    return sandbox.window[globalName];
}
let publicContractorsCache = null;
let contractorDirectoryCache = null;
let stockCache = null;
let mappingCache = null;
function publicContractors(stock = stockDatabase()) {
    if (stock === stockCache && publicContractorsCache) return publicContractorsCache;
    const raw = loadScript('default-contractors.js', 'defaultContractorsList') || loadScript('default-contractors.js', 'DefaultContractors') || [];
    const defMap = new Map();
    for (const c of raw) {
        const nName = normId(c && (c.name || c.firmName)).replace(/eterprise/g, 'enterprise');
        const nId = normId(c && c.id).replace(/eterprise/g, 'enterprise');
        if (nName && !defMap.has(nName)) defMap.set(nName, c);
        if (nId && !defMap.has(nId)) defMap.set(nId, c);
    }
    const seen = new Map();
    if (stock && stock.byContractorNorm && Object.keys(stock.byContractorNorm).length > 0) {
        for (const [key, block] of Object.entries(stock.byContractorNorm)) {
            if (!block || !block.contractorName) continue;
            const name = String(block.contractorName).trim();
            const norm = normId(name).replace(/eterprise/g, 'enterprise');
            if (!norm || seen.has(norm)) continue;
            const def = defMap.get(norm) || defMap.get(normId(key).replace(/eterprise/g, 'enterprise'));
            const id = (def && def.id) || key;
            seen.set(norm, {
                id,
                name: name.slice(0, 200),
                project: 'Gadchiroli (T-10)',
                feeder: String((def && (def.feederName || def.feeder)) || 'ANGARA').slice(0, 200),
                engineer: String((def && def.engineer) || 'SUPERVISOR').slice(0, 200)
            });
        }
    }
    if (seen.size === 0) {
        for (const c of raw) {
            const id = String((c && (c.id || c.name)) || '').trim();
            const name = String((c && (c.name || c.firmName)) || '').trim();
            if (!id || !name || seen.has(id)) continue;
            seen.set(id, {
                id,
                name: name.slice(0, 200),
                project: 'Gadchiroli (T-10)',
                feeder: String((c && (c.feederName || c.feeder)) || '').slice(0, 200),
                engineer: String((c && c.engineer) || '').slice(0, 200)
            });
        }
    }
    const result = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    if (stock === stockCache) publicContractorsCache = result;
    return result;
}
function stockDatabase() {
    if (stockCache) return stockCache;
    stockCache = loadScript('contractor-sap-issues.js', 'ContractorSapStock') || { byContractorNorm: {} };
    if (!stockCache.byContractorNorm) stockCache.byContractorNorm = {};
    return stockCache;
}
function sapMapping() {
    if (mappingCache) return mappingCache;
    mappingCache = loadScript('default-sap-contractor-mapping.js', 'MasterSapCodeMapping') || loadScript('default-sap-contractor-mapping.js', 'DefaultSapContractorMapping') || { groups: {} };
    return mappingCache;
}

function splitWorkOrders(value) {
    const raw = Array.isArray(value) ? value : [value];
    return [...new Set(raw.flatMap(v => String(v || '').split(/[,/|;]+/))
        .map(v => v.trim())
        .filter(Boolean))];
}

function stockBlockWorkOrders(block) {
    if (!block) return [];
    return splitWorkOrders([block.allWorkOrders, block.workOrders, block.docHeader]);
}

function contractorDirectory() {
    if (contractorDirectoryCache) return contractorDirectoryCache;
    const raw = loadScript('default-contractors.js', 'defaultContractorsList') || loadScript('default-contractors.js', 'DefaultContractors') || [];
    contractorDirectoryCache = raw.map(c => ({
        id: String((c && (c.id || c.name)) || '').trim(),
        name: String((c && (c.name || c.firmName)) || '').trim(),
        workOrderNo: (c && c.workOrderNo) || '',
        workOrderNumbers: (c && c.workOrderNumbers) || '',
        workOrders: (c && c.workOrders) || '',
        allWorkOrders: (c && c.allWorkOrders) || ''
    })).filter(c => c.id || c.name);
    return contractorDirectoryCache;
}

function stockKeysForQuery(query, stock, directory = contractorDirectory()) {
    const byNorm = stock.byContractorNorm;
    const mapping = sapMapping();
    const qNorm = normId(query);
    if (!qNorm || qNorm.length < 2) return [];

    const contractors = [...publicContractors(stock), ...directory];
    const c = contractors.find(item => normId(item.id) === qNorm || normId(item.name) === qNorm);
    const candidateNames = [query];
    if (c) {
        if (c.id && !candidateNames.includes(c.id)) candidateNames.push(c.id);
        if (c.name && !candidateNames.includes(c.name)) candidateNames.push(c.name);
    }
    const qNorms = [...new Set(candidateNames.map(normId).filter(n => n.length >= 2))];

    const directoryMatch = directory.find(item => qNorms.includes(normId(item.id)) || qNorms.includes(normId(item.name)));
    const desiredWos = splitWorkOrders(directoryMatch ? [
        directoryMatch.workOrderNo,
        directoryMatch.workOrderNumbers,
        directoryMatch.workOrders,
        directoryMatch.allWorkOrders
    ] : []);
    const matchesDesiredWorkOrder = block => {
        if (!desiredWos.length) return true;
        const blockWos = stockBlockWorkOrders(block);
        if (!blockWos.length) return true;
        return blockWos.some(wo => desiredWos.includes(wo));
    };

    const keys = new Set();
    for (const q of qNorms) {
        if (byNorm[q] && matchesDesiredWorkOrder(byNorm[q])) keys.add(q);
    }

    const groups = (mapping && mapping.groups) || {};
    for (const [gKey, group] of Object.entries(groups)) {
        const names = [gKey, group && group.displayName, ...((group && group.rawNorms) || [])].map(normId).filter(Boolean);
        const groupWos = splitWorkOrders((group && group.wos) || []);
        const matchesGroup = names.some(n => qNorms.includes(n)) || groupWos.some(wo => desiredWos.includes(wo));
        if (!matchesGroup) continue;
        for (const [key, block] of Object.entries(byNorm)) {
            const blockWos = stockBlockWorkOrders(block);
            if ((names.includes(key) || blockWos.some(wo => groupWos.includes(wo))) && matchesDesiredWorkOrder(block)) keys.add(key);
        }
    }

    for (const [key, block] of Object.entries(byNorm)) {
        const cName = normId(block && block.contractorName);
        if (qNorms.includes(cName) && matchesDesiredWorkOrder(block)) keys.add(key);
    }

    return [...keys];
}

module.exports = function dailyRoutes({ db, auth, drive = createDrive(), seed: providedSeed, workers = require('./daily-worker-auth')({ db, auth }) } = {}) {
    let seed = providedSeed;
    if (!seed) {
        const sandbox = { window: {} };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/data/default-daily-progress.js'), 'utf8'), sandbox);
        seed = sandbox.window.DailyProgressSeed;
    }
    const items = (seed.items || []).map(({ id, name, code, unit, row }) => ({ id, name, code, unit, row }));
    const service = createService({ db, drive, items, async resolveReport(cid, date, locationId) {
        // Older imports used compact/spelling-variant contractor IDs. Resolve
        // the same saved report as the aggregate/export readers, without moving data.
        const data = await readData(true);
        return data.reports.filter(row => normId(row.contractorId) === normId(cid) && row.date === date && normalizeLocation(row.locationId) === locationId)
            .reduce((previous, row) => newerReport(previous, row), null);
    } });
    const locationFor = req => normalizeLocation(req.query.locationId || req.body?.locationId || req.body?.report?.locationId);
    const publicRouter = express.Router();
    const adminRouter = express.Router();
    const handle = fn => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try { await fn(req, res); }
        catch (error) { res.status(error.status || 503).json({ success: false, error: error.status ? error.message : 'Daily Progress service unavailable. Draft safe rakhein aur retry karein.' }); }
    };
    publicRouter.use(rateLimit({ windowMs: 60000, max: 1200, standardHeaders: true, legacyHeaders: false }));
    const { isAllowedOrigin } = require('./origin-check');
    function sameOrigin(req, res, next) {
        if (req.headers.origin && !isAllowedOrigin(req)) {
            return res.status(403).json({ error: 'Cross-origin request blocked' });
        }
        next();
    }
    publicRouter.use(sameOrigin);

    let cachedStock = null;
    let stockCacheTime = 0;
    let inFlightStockRead = null;
    const invalidateStockCache = () => { cachedStock = null; stockCacheTime = 0; };

    async function currentStock(forceFresh = false) {
        const nowMs = Date.now();
        if (!forceFresh && cachedStock && (nowMs - stockCacheTime < 30000)) {
            return cachedStock;
        }
        if (!forceFresh && inFlightStockRead) {
            return inFlightStockRead;
        }
        const work = (async () => {
            // Read through the storage router so Firestore and Drive uploads share the same source
            // as Master Reconciliation. Only an absent uploaded dataset falls back to the shipped ledger.
            const saved = await db.getDefaultConfig('stockMaster');
            let data;
            if (!saved || saved.data == null) {
                data = stockDatabase();
            } else if (!saved.data.byContractorNorm || typeof saved.data.byContractorNorm !== 'object' || Array.isArray(saved.data.byContractorNorm)) {
                throw Object.assign(new Error('Uploaded stock is unavailable; retry after checking the stock upload.'), { status: 503 });
            } else {
                data = saved.data;
            }
            cachedStock = data;
            stockCacheTime = Date.now();
            return data;
        })();
        if (!forceFresh) inFlightStockRead = work;
        try { return await work; }
        finally { if (inFlightStockRead === work) inFlightStockRead = null; }
    }

    async function buildContractorStockSlice(query, forceFresh = true) {
        if (!query || query.length > 150 || !/^[\w .&(),'/-]+$/.test(query)) {
            throw Object.assign(new Error('Invalid contractor'), { status: 400 });
        }
        const [stock, dpConfig] = await Promise.all([
            currentStock(forceFresh),
            db.getDefaultConfig('dailyProgressData')
        ]);
        const byNorm = stock.byContractorNorm || {};
        const saved = readDailyProgressData(dpConfig);
        const directory = [...contractorDirectory(), ...saved.contractors];
        const out = {};
        for (const key of stockKeysForQuery(query, stock, directory)) {
            const block = byNorm[key];
            if (!block) continue;
            out[key] = {
                contractorName: block.contractorName || '',
                workOrders: stockBlockWorkOrders(block),
                materials: block.materials || {}
            };
        }
        return { byContractorNorm: out, meta: stock.meta || null };
    }

    // Public, sanitized read-only data for the shareable /daily-progress.html page.
    // No PAN, GSTIN, bank details or other contractor records are exposed.
    publicRouter.get('/catalog', handle(async (req, res) => {
        const [stock, savedConfig, teams, assigned] = await Promise.all([
            currentStock(), db.getDefaultConfig('dailyProgressData'), service.list(),
            workers.listContractors ? workers.listContractors() : Promise.resolve([])
        ]);
        const stockList = publicContractors(stock);
        const hasStock = !!(stock && stock.byContractorNorm && Object.keys(stock.byContractorNorm).length > 0);
        const contractors = new Map();
        for (const c of stockList) mergeContractorByName(contractors, c, false);
        // Saved teams may not exist in the shipped contractor directory, but when Stock sheet is active,
        // skip unlinked legacy saved.contractors that are not in the Stock sheet.
        const saved = readDailyProgressData(savedConfig);
        for (const c of saved.contractors) {
            if (!c.id || !c.name) continue;
            if (hasStock && !contractors.has(normId(c.name || c.id))) continue;
            mergeContractorByName(contractors, { id: c.id, name: c.name, project: c.project || '', feeder: c.feeder || '', engineer: c.engineer || '' }, true);
        }
        for (const c of teams) {
            if (!c.id || !c.name) continue;
            mergeContractorByName(contractors, { id: c.id, name: c.name, project: c.project || '', feeder: c.feeder || '', engineer: c.engineer || '' }, true);
        }
        if (workers.listContractors) {
            for (const c of assigned) {
                mergeContractorByName(contractors, c, true);
            }
        }
        res.set('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=120');
        res.json({ success: true, contractors: [...contractors.values()], items });
    }));
    publicRouter.get('/stock/:contractorId', handle(async (req, res) => {
        const query = String(req.params.contractorId || '').trim();
        const slice = await buildContractorStockSlice(query);
        res.json({ success: true, ...slice });
    }));

    let cachedData = null;
    let cacheTime = 0;
    let inFlightRead = null;
    const invalidateDataCache = () => { cachedData = null; cacheTime = 0; };

    publicRouter.use(async (req, res, next) => {
        try {
            req.dpWorker = await workers.principal(req);
            req.dpContractor = await service.authorize(req.get('x-dp-link'));
            workers.assertContractor(req.dpWorker, req.dpContractor.id);
            next();
        }
        catch (e) { res.status(e.status || 503).json({ success: false, error: e.status ? e.message : 'Entry service unavailable' }); }
    });
    publicRouter.get('/bootstrap', handle(async (req, res) => {
        const c = req.dpContractor;
        res.json({
            success: true, contractor: { id: c.id, name: c.name, project: c.project, feeder: c.feeder }, items,
            today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
            storageReady: drive.configured(), locations: await service.locations.list(c.id)
        });
    }));
    publicRouter.get('/locations', handle(async (req, res) => res.json({ success: true, locations: await service.locations.list(req.dpContractor.id) })));
    publicRouter.get('/export-data', handle(async (req, res) => {
        const result = await queryExportData({ startDate: req.query.startDate, endDate: req.query.endDate, contractorId: req.dpContractor.id, locationId: req.query.locationId });
        res.set('Cache-Control', 'no-store').json({ success: true, ...result });
    }));
    publicRouter.get('/template', handle(async (req, res) => {
        const primary = path.join(__dirname, '../templates/Excel xport formate.xlsx');
        res.sendFile(fs.existsSync(primary) ? primary : path.join(__dirname, '../public/daily-progress-template.xlsx'));
    }));
    publicRouter.post('/locations', handle(async (req, res) => {
        const loc = await service.locations.create(req.dpContractor.id, req.body.name, req.dpWorker);
        invalidateDataCache();
        res.json({ success: true, location: loc });
    }));
    publicRouter.get('/report/:date', handle(async (req, res) => {
        res.json({ success: true, ...await service.access(req.dpContractor.id, req.params.date, req.get('x-dp-editor'), 'read', locationFor(req)) });
    }));
    for (const action of ['claim', 'heartbeat']) {
        publicRouter.post('/report/:date/' + action, handle(async (req, res) => {
            res.json({ success: true, ...await service.access(req.dpContractor.id, req.params.date, req.get('x-dp-editor'), action, locationFor(req)) });
        }));
    }
    publicRouter.post('/report/:date/save', handle(async (req, res) => {
        const saved = await service.save(req.dpContractor.id, req.params.date, req.get('x-dp-editor'), { ...req.body, locationId: locationFor(req) }, req.dpWorker);
        if (saved.savedBy && saved.savedAt) await workers.recordHistory({ contractorId: req.dpContractor.id, date: req.params.date, version: saved.version, savedAt: saved.savedAt, savedBy: saved.savedBy, report: saved.report, source: 'token' });
        invalidateDataCache();
        try {
            const telegram = require('./telegram');
            telegram.sendDailyProgressAlert({
                contractorName: req.dpContractor?.name || req.dpContractor?.id,
                feeder: req.body?.locationName || req.dpContractor?.feeder,
                date: req.params.date,
                report: saved.report || req.body,
                savedBy: saved.savedBy || req.dpWorker?.name,
                isFinal: saved.state === 'final' || req.body?.state === 'final'
            }).catch(e => console.warn('[Telegram] Alert error:', e.message));
        } catch (e) { }
        res.json({ success: true, ...saved });
    }));

    // Mounted after the normal session middleware. Management also needs admin elevation.
    adminRouter.get('/status', handle(async (req, res) => res.json({ success: true, configured: drive.configured(), links: await service.list() })));
    adminRouter.get('/workers', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, users: await workers.listUsers() })));
    adminRouter.get('/worker-contractors', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, contractors: await workers.listContractors() })));
    adminRouter.post('/workers', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, user: await workers.saveUser(req.body) })));
    adminRouter.post('/workers/contractors', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, user: await workers.assignContractors(req.body) })));
    adminRouter.post('/workers/disable', auth.requireAdmin, handle(async (req, res) => { await workers.disableUser(req.body.username); res.json({ success: true }); }));
    adminRouter.post('/workers/delete', auth.requireAdmin, handle(async (req, res) => { await workers.deleteUser(req.body.username); res.json({ success: true }); }));
    adminRouter.get('/entry-history', auth.requireAdmin, handle(async (req, res) => {
        let events = await workers.history(req.query.contractorId);
        if (req.query.locationId !== undefined) events = events.filter(row => normalizeLocation(row.locationId) === locationFor(req));
        res.json({ success: true, events });
    }));
    adminRouter.get('/locations', handle(async (req, res) => res.json({ success: true, locations: await service.locations.list(String(req.query.contractorId || '')) })));
    adminRouter.post('/locations', auth.requireAdmin, handle(async (req, res) => {
        const loc = await service.locations.create(req.body.contractorId, req.body.name, { id: 'admin' });
        invalidateDataCache();
        res.json({ success: true, location: loc });
    }));
    adminRouter.post('/storage-check', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, ...await drive.check() })));
    adminRouter.post('/links', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, ...await service.createLink(req.body.contractor || {}) })));
    adminRouter.post('/links/disable', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, disabled: await service.disable(req.body.contractorId) })));
    adminRouter.post('/reopen', auth.requireAdmin, handle(async (req, res) => {
        const reopened = await service.reopen(req.body.contractorId, req.body.date, 'reopen', locationFor(req));
        invalidateDataCache();
        res.json({ success: true, reopened });
    }));
    adminRouter.get('/audit', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, events: await service.audit(req.query.contractorId, req.query.date, locationFor(req)) })));
    adminRouter.get('/report', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, ...await service.access(req.query.contractorId, req.query.date, req.get('x-dp-editor'), 'read', locationFor(req)) })));
    adminRouter.post('/claim', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, ...await service.access(req.body.contractorId, req.body.date, req.get('x-dp-editor'), 'claim', locationFor(req)) })));
    adminRouter.post('/report', auth.requireAdmin, handle(async (req, res) => {
        const actor = { id: 'owner:' + (req.authSession && req.authSession.uid || 'admin'), name: 'Admin', username: 'admin', role: 'admin' };
        const saved = await service.save(req.body.contractorId, req.body.date, req.get('x-dp-editor'), req.body, actor);
        if (saved.savedBy && saved.savedAt) await workers.recordHistory({ contractorId: req.body.contractorId, date: req.body.date, version: saved.version, savedAt: saved.savedAt, savedBy: saved.savedBy, report: saved.report, source: 'token' });
        invalidateDataCache();
        try {
            const telegram = require('./telegram');
            telegram.sendDailyProgressAlert({
                contractorName: req.body.contractorName || req.body.contractorId,
                feeder: req.body.locationName || req.body.feeder,
                date: req.body.date,
                report: saved.report || req.body,
                savedBy: 'Admin',
                isFinal: saved.state === 'final' || req.body?.state === 'final'
            }).catch(e => console.warn('[Telegram] Alert error:', e.message));
        } catch (e) { }
        res.json({ success: true, ...saved });
    }));
    adminRouter.post('/heartbeat', auth.requireAdmin, handle(async (req, res) => res.json({ success: true, ...await service.access(req.body.contractorId, req.body.date, req.get('x-dp-editor'), 'heartbeat', locationFor(req)) })));
    adminRouter.post('/manage-reports', auth.requireAdmin, handle(async (req, res) => {
        const { contractorId, date, action, allDates, items } = req.body;
        if (!['delete', 'reset'].includes(action)) throw Object.assign(new Error('Valid action required.'), { status: 400 });
        if (Array.isArray(items) && items.length) {
            const results = [];
            try {
                const batch = items.slice(0, 100);
                const settled = await Promise.all(batch.map(item => {
                    if (!item || !item.contractorId || !item.date) throw Object.assign(new Error('Invalid batch item.'), { status: 400 });
                    const loc = normalizeLocation(item.locationId);
                    return service.manage(item.contractorId, item.date, loc, action, { version: Number(item.version) || 0 });
                }));
                results.push(...settled);
            } catch (error) {
                invalidateDataCache();
                return res.status(error.status || 503).json({ success: false, error: `${results.length} dates updated. ` + error.message, results });
            }
            invalidateDataCache();
            return res.json({ success: true, count: results.length, results });
        }
        if (!contractorId) throw Object.assign(new Error('Contractor, location and action required.'), { status: 400 });
        const locationId = locationFor(req);
        if (locationId) await service.locations.get(contractorId, locationId);
        const rows = allDates === true
            ? (await readData()).reports.filter(row => row.contractorId === contractorId && normalizeLocation(row.locationId) === locationId)
            : [{ contractorId, date, locationId, version: Number(req.body.version) || 0 }];
        const results = [];
        try { for (const row of rows) results.push(await service.manage(contractorId, row.date, locationId, action, row)); }
        catch (error) { invalidateDataCache(); return res.status(error.status || 503).json({ success: false, error: `${results.length} dates updated. ` + error.message, results }); }
        invalidateDataCache();
        res.json({ success: true, count: results.length, results });
    }));
    adminRouter.post('/import', auth.requireAdmin, handle(async (req, res) => {
        const report = req.body.report;
        if (!report || typeof report.contractorId !== 'string') throw Object.assign(new Error('Historical report required'), { status: 400 });
        const editor = req.get('x-dp-editor');
        const status = await service.access(report.contractorId, report.date, editor, 'claim', normalizeLocation(report.locationId));
        if (status.version || status.state === 'final') return res.json({ success: true, skipped: true });
        if (!status.editable) throw Object.assign(new Error('Another editor is active. Historical import stopped.'), { status: 409 });
        const saved = await service.save(report.contractorId, report.date, editor, {
            report, locationId: normalizeLocation(report.locationId), final: true, version: status.version, epoch: status.epoch, requestId: req.body.requestId
        });
        invalidateDataCache();
        res.json({ success: true, ...saved });
    }));
    async function readData(forceFresh = false) {
        const nowMs = Date.now();
        if (!forceFresh && cachedData && (nowMs - cacheTime < 30000)) {
            return cachedData;
        }
        if (!forceFresh && inFlightRead) {
            return inFlightRead;
        }
        const work = (async () => {
            const [legacy, controlledReports, sharedReports, teams, auxRecords, sharedControls] = await Promise.all([
                db.getDefaultConfig('dailyProgressData'),
                service.reports(),
                workers.sharedReports(),
                service.list(),
                db.listDailyRecords('aux_'),
                db.listDailyRecords('control_')
            ]);
            const base = readDailyProgressData(legacy);
            const reports = new Map((base.reports || []).map(r => [reportKey(r), r]));
            for (const r of [...sharedReports, ...controlledReports]) {
                const key = reportKey(r);
                reports.set(key, r.deleted || r.managed ? r : newerReport(reports.get(key), r));
            }
            const contractors = new Map();
            for (const c of (base.contractors || [])) mergeContractorByName(contractors, c, false);
            for (const c of teams) mergeContractorByName(contractors, c, true);
            const aux = { contractors: [], issues: [] };
            const auxDocs = await Promise.all(auxRecords.map(async ({ value }) => {
                if (!value?.fileId) return null;
                return drive.read(value.fileId);
            }));
            for (const stored of auxDocs) {
                if (stored?.value) aux[stored.kind === 'issue' ? 'issues' : 'contractors'].push(stored.value);
            }
            for (const c of aux.contractors) mergeContractorByName(contractors, c, false);
            const issues = new Map((base.issues || []).map(i => [i.id, i]));
            for (const issue of aux.issues) issues.set(issue.id, issue);
            const stateMap = new Map();
            controlledReports.forEach(({ contractorId, date, locationId, version, state, deleted, savedAt, savedBy }) => {
                stateMap.set(contractorId + '|' + date + '|' + normalizeLocation(locationId), { contractorId, date, locationId: normalizeLocation(locationId), version, state, deleted, savedAt, savedBy });
            });
            for (const row of sharedControls) {
                const val = row.value || {};
                if (val.contractorId && val.date) {
                    const k = val.contractorId + '|' + val.date + '|' + normalizeLocation(val.locationId);
                    stateMap.set(k, { contractorId: val.contractorId, date: val.date, locationId: normalizeLocation(val.locationId), version: val.version || 1, state: val.state || 'final', deleted: !!val.deleted, savedAt: val.savedAt || val.baseReport?.savedAt, savedBy: val.savedBy || val.baseReport?.savedBy });
                }
            }
            const reportStates = Array.from(stateMap.values());
            const result = { contractors: [...contractors.values()], reports: canonicalReports([...reports.values()].filter(row => !row.deleted)), issues: [...issues.values()].map(canonicalReport), reportStates: canonicalReports(reportStates) };
            cachedData = result;
            cacheTime = Date.now();
            return result;
        })();
        if (!forceFresh) inFlightRead = work;
        try {
            return await work;
        } finally {
            if (inFlightRead === work) inFlightRead = null;
        }
    }
    function filterDataByQuery(data, query = {}) {
        const startDate = /^\d{4}-\d{2}-\d{2}$/.test(query.startDate || '') ? query.startDate : '';
        const endDate = /^\d{4}-\d{2}-\d{2}$/.test(query.endDate || '') ? query.endDate : '';
        const cid = String(query.contractorId || '').trim();
        const targetNorm = cid ? normId(cid) : '';
        const hasLoc = query.locationId !== undefined && query.locationId !== null && String(query.locationId).trim() !== '';
        const targetLoc = hasLoc ? normalizeLocation(query.locationId) : '';
        if (!startDate && !endDate && !targetNorm && !hasLoc) return data;

        const matchesContractor = rowCid => !targetNorm || normId(rowCid) === targetNorm;
        const matchesLocation = rowLoc => !hasLoc || normalizeLocation(rowLoc) === targetLoc;
        const matchesDate = d => {
            const ds = String(d || '').slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) return !startDate && !endDate;
            if (startDate && ds < startDate) return false;
            if (endDate && ds > endDate) return false;
            return true;
        };

        const filteredReports = (data.reports || []).filter(r =>
            r && !r.deleted && matchesContractor(r.contractorId) && matchesLocation(r.locationId) && matchesDate(r.date)
        ).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

        const filteredIssues = (data.issues || []).filter(iss => {
            if (!iss || !matchesContractor(iss.contractorId)) return false;
            const d = String(iss.date || '').slice(0, 10);
            if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(d) && d > endDate) return false;
            return true;
        });

        const filteredStates = (data.reportStates || []).filter(s =>
            s && !s.deleted && matchesContractor(s.contractorId) && matchesLocation(s.locationId) && matchesDate(s.date)
        );

        return {
            ...data,
            reports: filteredReports,
            issues: filteredIssues,
            reportStates: filteredStates
        };
    }

    function canonicalReport(row) {
        const id = canonicalContractorId(row.contractorId);
        return id === row.contractorId ? row : { ...row, contractorId: id };
    }
    function canonicalReports(rows) {
        const result = new Map();
        for (const row of rows) {
            const report = canonicalReport(row), key = reportKey(report);
            result.set(key, newerReport(result.get(key), report));
        }
        return [...result.values()];
    }

    async function queryExportData({ startDate = '', endDate = '', contractorId = '', locationId, includeStock = true } = {}) {
        const sDate = /^\d{4}-\d{2}-\d{2}$/.test(startDate || '') ? startDate : '';
        const eDate = /^\d{4}-\d{2}-\d{2}$/.test(endDate || '') ? endDate : '';
        if (sDate && eDate && sDate > eDate) {
            throw Object.assign(new Error('Invalid date range: startDate must be <= endDate'), { status: 400 });
        }
        // Bypass 30s cache and query DB directly with date range when available
        const [legacy, rangeControlRows, sharedReports, auxRecords, stockSlice] = await Promise.all([
            db.getDefaultConfig('dailyProgressData'),
            typeof db.listDailyReportsInRange === 'function'
                ? db.listDailyReportsInRange({ startDate: sDate, endDate: eDate })
                : db.listDailyRecords('report_'),
            workers.sharedReports(),
            db.listDailyRecords('aux_'),
            contractorId && includeStock ? buildContractorStockSlice(contractorId).catch(() => null) : Promise.resolve(null)
        ]);
        const controlledReports = await Promise.all(
            rangeControlRows
                .filter(row => row.value && (row.value.fileId || row.value.baseReport || row.value.deleted))
                .map(async ({ value: r }) => {
                    const data = r.fileId ? await drive.read(r.fileId) : r.baseReport || r;
                    return { ...data, state: r.state, version: r.version, deleted: !!r.deleted, managed: !!r.managed };
                })
        );
        const base = readDailyProgressData(legacy);
        const reports = new Map((base.reports || []).map(r => [reportKey(r), r]));
        for (const r of [...sharedReports, ...controlledReports]) {
            const key = reportKey(r);
            reports.set(key, r.deleted || r.managed ? r : newerReport(reports.get(key), r));
        }
        const issues = new Map((base.issues || []).map(i => [i.id, i]));
        const auxDocs = await Promise.all(auxRecords.map(async ({ value }) => (value?.fileId ? drive.read(value.fileId) : null)));
        for (const stored of auxDocs) {
            if (stored?.kind === 'issue' && stored.value) issues.set(stored.value.id, stored.value);
        }
        const filtered = filterDataByQuery(
            { contractors: base.contractors || [], reports: [...reports.values()].filter(row => !row.deleted), issues: [...issues.values()], reportStates: [] },
            { startDate: sDate, endDate: eDate, contractorId, locationId }
        );
        const exportedReports = canonicalReports(filtered.reports);
        return {
            startDate: sDate,
            endDate: eDate,
            contractorId: String(contractorId || ''),
            locationId: locationId !== undefined ? normalizeLocation(locationId) : '',
            count: exportedReports.length,
            reports: exportedReports,
            issues: filtered.issues.map(canonicalReport),
            stock: stockSlice
        };
    }

    adminRouter.get('/data', handle(async (req, res) => {
        const data = await readData(Boolean(req.query.fresh));
        res.json({ success: true, data: filterDataByQuery(data, req.query) });
    }));
    adminRouter.get('/export-data', handle(async (req, res) => {
        const result = await queryExportData({
            startDate: req.query.startDate,
            endDate: req.query.endDate,
            contractorId: req.query.contractorId,
            locationId: req.query.locationId
        });
        res.json({ success: true, ...result });
    }));
    adminRouter.get('/stock/:contractorId', auth.requireAdmin, handle(async (req, res) => {
        const query = String(req.params.contractorId || '').trim();
        const slice = await buildContractorStockSlice(query, false);
        res.json({ success: true, contractorId: query, ...slice });
    }));
    adminRouter.post('/auxiliary', auth.requireAdmin, handle(async (req, res) => {
        const body = req.body;
        if (body.kind !== 'contractor' && body.kind !== 'issue') throw Object.assign(new Error('Invalid record type'), { status: 400 });
        const value = body.value || {};
        if (typeof value.id !== 'string' || !/^[\w -]{1,150}$/.test(value.id)) throw Object.assign(new Error('Invalid record ID'), { status: 400 });
        let clean;
        if (body.kind === 'contractor') {
            if (!String(value.name || '').trim()) throw Object.assign(new Error('Name required'), { status: 400 });
            clean = { id: value.id, name: String(value.name).slice(0, 200), project: String(value.project || '').slice(0, 200), feeder: String(value.feeder || '').slice(0, 200), engineer: String(value.engineer || '').slice(0, 200) };
        } else {
            if (!items.some(i => i.id === value.itemId) || !Number.isFinite(value.quantity) || value.quantity <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(value.date || '') || typeof value.contractorId !== 'string') throw Object.assign(new Error('Invalid issue'), { status: 400 });
            clean = { id: value.id, itemId: value.itemId, quantity: value.quantity, date: value.date, contractorId: value.contractorId, reference: String(value.reference || '').slice(0, 500) };
        }
        const digest = crypto.createHash('sha256').update(JSON.stringify(clean)).digest('hex');
        const key = 'aux_' + body.kind + '_' + crypto.createHash('sha256').update(clean.id).digest('hex');
        const existing = await db.atomicDailyRecord(key, old => ({ result: old }));
        if (existing && existing.digest !== digest) throw Object.assign(new Error('Record ID already exists'), { status: 409 });
        if (!existing) {
            const fileId = await drive.write(key, { kind: body.kind, value: clean, version: 1 });
            await db.atomicDailyRecord(key, old => {
                if (old && old.digest !== digest) throw Object.assign(new Error('Record ID already exists'), { status: 409 });
                return old ? { result: null } : { value: { fileId, digest, ...(body.kind === 'contractor' ? { contractor: clean } : {}) }, result: null };
            });
        }
        invalidateDataCache();
        res.json({ success: true });
    }));
    return { publicRouter, adminRouter, service, readData, filterDataByQuery, queryExportData, invalidateDataCache, invalidateStockCache };
};
