'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function syncApp(fetchImpl) {
    const window = {};
    vm.runInNewContext(fs.readFileSync('js/sync.js', 'utf8'), {
        window, console, fetch: fetchImpl, confirm: () => true, localStorage: { setItem() {}, removeItem() {} }
    });
    return { ...window.SyncModule, activeBillId: 'bill-a', projectMeta: { billNo: 'RA-1' },
        showToast() {}, checkAdminAccess: () => true, loadSavedBillsList: async () => {},
        resetAllManualDataKeepMapping() { this.cleared = true; } };
}

test('dashboard delete verifies admin before sending any delete request', async () => {
    const app = syncApp();
    let retry, calls = 0;
    app.checkAdminAccess = callback => { retry = callback; return false; };
    app.deleteBillFromCloud = async () => { calls++; return true; };
    await app.deleteBill({ dataId: 'bill-b' });
    assert.equal(calls, 0);
    app.checkAdminAccess = () => true;
    await retry();
    assert.equal(calls, 1);
});

test('failed active deletion leaves workspace and active bill intact', async () => {
    const app = syncApp();
    app.deleteBillFromCloud = async () => false;
    await app.discardActiveBill({ dataId: 'bill-a' });
    assert.equal(app.activeBillId, 'bill-a');
    assert.equal(app.projectMeta.billNo, 'RA-1');
    assert.equal(app.cleared, undefined);
});

test('active deletion waits for an outstanding save and blocks autosync during the request', async () => {
    let app, calls = 0, release;
    app = syncApp(async () => {
        calls++; assert.equal(app._isLoading, true);
        return { ok: true, json: async () => ({ success: true }) };
    });
    app._isLoading = false;
    app._cloudSyncPromise = new Promise(resolve => { release = resolve; });
    const deletion = app.deleteBillFromCloud('bill-a');
    assert.equal(calls, 0);
    release();
    assert.equal(await deletion, true);
    assert.equal(calls, 1);
    assert.equal(app._isLoading, false);
});

test('bulk delete only clears an active bill after a successful server delete and retains failed selections', async () => {
    const app = syncApp();
    app.selectedDashboardBillIds = ['bill-a', 'bill-b'];
    app.deleteBillFromCloud = async id => id === 'bill-b';
    await app.deleteSelectedDashboardBills();
    assert.equal(app.activeBillId, 'bill-a');
    assert.equal(app.cleared, undefined);
    assert.deepEqual(Array.from(app.selectedDashboardBillIds), ['bill-a']);
});

test('discarding a saved inactive bill does not clear the current workspace', async () => {
    const app = syncApp(); app.deleteBillFromCloud = async () => true;
    await app.discardActiveBill({ dataId: 'bill-b' });
    assert.equal(app.activeBillId, 'bill-a');
    assert.equal(app.cleared, undefined);
});

test('Daily Progress initializer shares one data request with base initialization', async () => {
    let dataRequests = 0, received;
    const payload = { contractors: [], reports: [], issues: [] };
    const window = { DailyProgressModule: {
        async initDailyProgress(options) { received = await options.cloudDataPromise; }
    } };
    vm.runInNewContext(fs.readFileSync('js/daily-progress-access.js', 'utf8'), { window, console, setInterval: () => 1 });
    const app = { ...window.DailyProgressModule,
        async dailyProgressRequest(path) { assert.equal(path, 'data'); dataRequests++; return { data: payload }; },
        ensureDailyProgressStockReady: async () => {}, syncDailyProgressContractorsList() {},
        refreshDailyProgressAccess: async () => {}, loadDailyProgressLocations: async () => {},
        loadDailyProgressReportForDate: async () => {}, showToast() {}
    };
    await app.initDailyProgress();
    assert.equal(dataRequests, 1);
    assert.equal(received, payload);
    assert.equal(app.dailyProgressLoadError, '');
    assert.equal(app.dailyProgressStockReady, true);
});

test('Daily Progress entry rows use exact stock names without mutating the master seed', () => {
    const source = fs.readFileSync('js/core/app.js', 'utf8');
    const body = source.slice(source.indexOf('            dailyProgressSeedItems() {'), source.indexOf('            dailyProgressActiveContractor() {'));
    const seed = [{ id: '15', code: '00100', name: 'Old spelling', unit: 'M' }];
    const window = { DailyProgressSeed: { items: seed }, ContractorSapStock: { byContractorNorm: {
        teama: { contractorName: 'Team A', materials: { '00100': { desc: 'Stock material exact name', uom: 'M', netIssue: 10 } } },
        teamb: { contractorName: 'Team B', materials: { '00100': { desc: 'Other contractor name', netIssue: 10 } } }
    } } };
    const computed = vm.runInNewContext('({' + body + '})', { window });
    const items = computed.dailyProgressSeedItems.call({ dailyProgressContractorId: 'teama', dailyProgressActiveContractor: { name: 'Team A' } });
    assert.equal(items[0].name, 'Stock material exact name');
    assert.equal(items[0].code, '00100');
    assert.equal(items[0].id, '15');
    assert.equal(seed[0].name, 'Old spelling');
});
