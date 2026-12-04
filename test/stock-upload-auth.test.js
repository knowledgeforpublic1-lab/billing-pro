'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('stock upload waits for admin verification and retries with the original file', async () => {
    const window = {};
    vm.runInNewContext(fs.readFileSync('js/stock-importer.js', 'utf8'), { window, console, setTimeout: fn => fn() });
    const file = { name: 'stock.xlsx' };
    let callback, verified = false, parsed = 0, saved = 0;
    window.StockImporterModule.parseStockFile = async original => {
        assert.equal(original, file); parsed++;
        return { meta: { matchedTxns: 1 }, byContractorNorm: {} };
    };
    window.BillingCloudDatasets = { async save(key, data, original) { assert.equal(original, file); saved++; } };
    const app = {
        ...window.StockImporterModule,
        checkAdminAccess(fn) { callback = fn; return verified; },
        showToast() {}, $forceUpdate() {}
    };
    const event = { target: { files: [file], value: 'stock.xlsx' } };
    await app.handleStockFileUpload(event);
    assert.equal(event.target.value, '');
    assert.equal(parsed, 0);
    assert.equal(saved, 0);
    verified = true;
    await callback();
    assert.equal(parsed, 1);
    assert.equal(saved, 1);
    assert.equal(app.hasCustomStock, true);
});

test('adding a work order reveals it even when an older search is active', () => {
    const window = {};
    vm.runInNewContext(fs.readFileSync('js/sap-work-orders.js', 'utf8'), { window });
    const app = {
        ...window.SapWorkOrdersModule,
        newSapWoForm: { docHeader: '31000999', contractorName: 'Team A', vendorCode: 'V1' },
        customSapWorkOrders: {}, sapWoSearchQuery: 'old contractor',
        saveCustomSapWorkOrders() {}
    };
    app.submitAddSapWorkOrder();
    assert.equal(app.sapWoSearchQuery, '31000999');
    assert.equal(app.customSapWorkOrders['31000999'].contractorName, 'Team A');
    assert.equal(app.showAddSapWoModal, false);
});

test('admin expiry during cloud save retains the selected file for verified retry', async () => {
    const window = {};
    vm.runInNewContext(fs.readFileSync('js/stock-importer.js', 'utf8'), {
        window, console: { error() {} }, setTimeout: fn => fn()
    });
    const file = { name: 'stock.xlsx' };
    let callback, attempts = 0;
    window.StockImporterModule.parseStockFile = async () => ({ meta: { matchedTxns: 1 }, byContractorNorm: {} });
    window.BillingCloudDatasets = { async save(key, data, original) {
        assert.equal(original, file);
        if (++attempts === 1) throw Error('Admin verification required');
    } };
    const app = {
        ...window.StockImporterModule, isAdminElevated: true,
        checkAdminAccess() { return this.isAdminElevated; },
        openAdminModal(fn) { callback = fn; }, showToast() {}, $forceUpdate() {}
    };
    await app.handleStockFileUpload({ target: { files: [file], value: '' } });
    assert.equal(app.isAdminElevated, false);
    assert.equal(app.stockUploading, false);
    assert.equal(app.hasCustomStock, undefined, 'Rejected cloud save must not report an updated stock');
    assert.equal(typeof callback, 'function');
    app.isAdminElevated = true;
    await callback();
    assert.equal(attempts, 2);
    assert.equal(app.hasCustomStock, true);
});

test('new work order is returned by the actual list filter and survives reload', () => {
    const store = new Map();
    const localStorage = { setItem(key, value) { store.set(key, value); }, getItem(key) { return store.get(key); } };
    const window = { MasterSapCodeMapping: { byDocHeader: {}, dhToGroupKey: {} } };
    vm.runInNewContext(fs.readFileSync('js/sap-work-orders.js', 'utf8'), { window, localStorage });
    const source = fs.readFileSync('js/core/app.js', 'utf8');
    const filter = source.slice(source.indexOf('            filteredSapWorkOrders() {'), source.indexOf('            currentActivity() {'));
    const computed = vm.runInNewContext('({' + filter + '})', { window });
    const app = {
        ...window.SapWorkOrdersModule, customSapWorkOrders: {}, sapWoSearchQuery: 'old contractor',
        newSapWoForm: { docHeader: '31000999', contractorName: 'Team A', vendorCode: 'V1' }
    };
    app.submitAddSapWorkOrder();
    assert.equal(computed.filteredSapWorkOrders.call(app)[0].docHeader, '31000999');
    const reloaded = { ...window.SapWorkOrdersModule, customSapWorkOrders: {}, sapWoSearchQuery: '' };
    reloaded.loadCustomSapWorkOrders();
    assert.equal(computed.filteredSapWorkOrders.call(reloaded)[0].docHeader, '31000999');
});
