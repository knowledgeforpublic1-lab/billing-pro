const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ExcelJS = require('exceljs');
function setup() {
    let app, output, clicks = 0, exportFails = false, saved;
    const requests = [], toasts = [];
    const oldReport = { contractorId: 'team-a', locationId: 'site-a', date: '2026-12-04', quantities: { 15: 2 }, version: 1 };
    const stock = { byContractorNorm: { teama: { materials: { 100: { desc: 'Material', uom: 'NO', netIssue: 20 } } } } };
    const context = { console, URLSearchParams, AbortController,
        window: { ExcelJS, location: { search: '?contractor=team-a' }, DailyProgressSeed: { items: [
            { id: 15, code: '100', name: 'Material', unit: 'SET' }, { id: 16, code: '100', name: 'Material', unit: 'NO' }
        ] } },
        document: { body: { appendChild() {}, removeChild() {} }, createElement: () => ({ click() { clicks++; } }) },
        localStorage: { getItem() { return null; }, setItem() {} },
        setTimeout() { return 0; }, clearTimeout() {},
        Blob: class { constructor(parts) { output = Buffer.from(parts[0]); } },
        URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
        fetch: async (url, options = {}) => {
            requests.push({ url, headers: options.headers });
            if (url === '/api/daily-progress/data' && options.method === 'POST') {
                saved = JSON.parse(options.body).reports[0];
                return { ok: true, json: async () => ({ success: true, reports: [saved] }) };
            }
            if (url.startsWith('/api/daily-progress/export-data?')) {
                if (exportFails) throw new Error('Export API unavailable');
                assert.equal(new URLSearchParams(url.split('?')[1]).get('locationId'), 'site-a');
                return { ok: true, json: async () => ({ success: true, stock, reports: [oldReport, { ...saved, quantities: { 16: 9 }, version: 3 }] }) };
            }
            assert.equal(url, '/api/daily-progress/template');
            return { ok: true, arrayBuffer: async () => fs.readFileSync('public/daily-progress-template.xlsx') };
        },
        Vue: { createApp(options) {
            app = { ...options.data(), ...options.methods };
            for (const [key, getter] of Object.entries(options.computed)) Object.defineProperty(app, key, { get: () => getter.call(app) });
            return { mount() {}, directive() {} };
        } }
    };
    vm.runInNewContext(fs.readFileSync('js/daily-progress.js', 'utf8'), context);
    vm.runInNewContext(fs.readFileSync('js/daily-progress-standalone.js', 'utf8'), context);
    Object.assign(app, { contractors: [{ id: 'team-a', name: 'Team A' }], locations: [{ id: 'site-a', name: 'Site A' }],
        selectedLocationId: 'site-a', selectedDate: '2026-12-05', sapStock: stock, quantities: { 16: 7 },
        reports: [oldReport], dirty: true, showToast(message) { toasts.push(message); } });
    return { app, requests, toasts, output: () => output, clicks: () => clicks, failExport() { exportFails = true; } };
}
test('share user saves then downloads latest location sheet with SET and NO preserved separately', async () => {
    const s = setup(), { app } = s;
    await app.saveProgress();
    assert.equal(app.dirty, false);
    assert.equal(app.saveStatus, 'saved');
    app.openExportTab();
    assert.equal(app.exportFrom, '2026-12-01');
    await app.downloadExcelReport();
    assert.equal(s.clicks(), 1, s.toasts.join('\n'));
    assert.equal(app.busy, false);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(s.output());
    const rows = [];
    book.worksheets[0].eachRow(row => { if (String(row.getCell(2).value) === '100') rows.push(row); });
    assert.equal(rows.length, 2);
    const units = Object.fromEntries(rows.map(row => [row.getCell(4).value, row]));
    assert.equal(units.NO.getCell(9).value, 9, 'Dec 5 uses fresh confirmed server data, not cached 7');
    assert.equal(units.SET.getCell(8).value, 2, 'Dec 4 original SET value remains SET');
    assert.match(units.SET.getCell(3).value, /saved unit; verify/);
    assert.equal(app.reports[0].quantities[15], 2);
    for (const request of s.requests) assert.equal(request.headers['X-DP-Share-Contractor'], 'team-a');
    app.selectedDate = '2026-11-27'; app.openExportTab();
    assert.equal(app.exportFrom, '2026-11-01'); assert.equal(app.exportTo, '2026-11-30');
});
test('failed fresh export releases download and preserves saved entry without producing a stale workbook', async () => {
    const s = setup(); await s.app.saveProgress(); s.app.openExportTab(); s.failExport();
    await s.app.downloadExcelReport();
    assert.equal(s.app.busy, false); assert.equal(s.clicks(), 0);
    assert.equal(s.app.quantities[16], 7); assert.equal(s.app.dirty, false);
    assert.ok(s.toasts.some(message => message.includes('Export API unavailable')));
});
