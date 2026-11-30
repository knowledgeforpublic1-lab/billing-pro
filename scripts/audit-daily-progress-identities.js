'use strict';
const { createResolver } = require('../api/daily-progress-identities');
const { readDailyProgressData, reportKey, newerReport } = require('../api/daily-progress-data');

function audit(directory, reports) {
    const identity = createResolver(directory), ids = new Map();
    for (const row of reports) {
        const id = String(row.contractorId || ''), entry = ids.get(id) || { ...identity.inspect(id), reports: 0, materialRows: 0 };
        entry.reports++;
        entry.materialRows += Object.values(row.quantities || {}).filter(value => Number(value) > 0).length;
        ids.set(id, entry);
    }
    const aliases = [...ids.values()].filter(row => row.status === 'alias');
    return { directoryIds: new Set(directory.map(row => row.id).filter(Boolean)).size,
        savedReports: reports.length, storedContractorIds: ids.size,
        affectedContractors: new Set(aliases.map(row => row.canonicalId)).size,
        legacyReports: aliases.reduce((sum, row) => sum + row.reports, 0), aliases,
        ambiguous: [...ids.values()].filter(row => row.status === 'ambiguous'),
        unknown: [...ids.values()].filter(row => row.status === 'unknown') };
}

function fingerprint(report) {
    const quantities = Object.fromEntries(Object.entries(report?.quantities || {}).map(([key, value]) => [key, Number(value) || 0]).filter(([, value]) => value !== 0).sort(([a], [b]) => a.localeCompare(b)));
    const manpower = Object.fromEntries(['leader', 'skilled', 'unskilled', 'tractor', 'augur', 'room'].map(key => [key, Number(report?.manpower?.[key]) || 0]));
    return JSON.stringify({ quantities, manpower, remarks: String(report?.remarks || '') });
}

async function run() {
    const db = require('../api/db'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
    const auth = require('../api/auth')({ db, config: require('../api/auth-settings') });
    const workers = require('../api/daily-worker-auth')({ db, auth });
    const routes = require('../api/daily-progress-routes')({ db, auth, workers });
    await db.connect();
    const [legacy, controlled, shared, data] = await Promise.all([
        db.getDefaultConfig('dailyProgressData'), routes.service.reports(), workers.sharedReports(), routes.readData(true)
    ]);
    const raw = new Map();
    for (const report of [...readDailyProgressData(legacy).reports, ...shared, ...controlled]) {
        const key = reportKey(report);
        raw.set(key, report.deleted || report.managed ? report : newerReport(raw.get(key), report));
    }
    const reports = [...raw.values()].filter(row => !row.deleted);
    const box = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/data/default-contractors.js'), 'utf8'), box);
    const directory = [...(box.window.defaultContractorsList || box.window.DefaultContractors || []), ...data.contractors];
    const result = audit(directory, reports);
    if (process.argv.includes('--verify-readers')) {
        const identity = createResolver(directory), expected = new Map();
        for (const rawReport of reports) {
            const report = { ...rawReport, contractorId: identity.resolve(rawReport.contractorId) }, key = reportKey(report);
            expected.set(key, newerReport(expected.get(key), report));
        }
        const checks = [], list = [...expected.values()];
        for (let offset = 0; offset < list.length; offset += 3) {
            checks.push(...await Promise.all(list.slice(offset, offset + 3).map(async row => {
                const status = await routes.service.access(row.contractorId, row.date, 'identity_audit_read_only'.padEnd(40, 'x'), 'read', row.locationId || '');
                const exported = await routes.queryExportData({ contractorId: row.contractorId, startDate: row.date, endDate: row.date, locationId: row.locationId || '', includeStock: false });
                const report = exported.reports.find(value => identity.resolve(value.contractorId) === row.contractorId);
                return { contractorId: row.contractorId, date: row.date, locationId: row.locationId || '', adminMatches: fingerprint(status.report) === fingerprint(row), excelMatches: fingerprint(report) === fingerprint(row) };
            })));
        }
        result.readerChecks = checks.length;
        result.mismatches = checks.filter(check => !check.adminMatches || !check.excelMatches);
    }
    console.log(JSON.stringify(result, null, 2));
    return result.ambiguous.length || result.unknown.length || result.mismatches?.length ? 1 : 0;
}

module.exports = { audit, fingerprint };
if (require.main === module) run().then(code => process.exit(code)).catch(error => { console.error(error.message); process.exit(1); });
