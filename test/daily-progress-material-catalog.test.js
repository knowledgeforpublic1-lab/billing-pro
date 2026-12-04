'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function setup() {
    const window = {};
    vm.runInNewContext(fs.readFileSync('js/data/default-daily-progress.js','utf8') + fs.readFileSync('js/daily-progress.js','utf8'), { window });
    const materials = {
        '17000120': { desc: 'ACSR WEASEL CONDUCTOR', uom: 'KM', grossIssue: 10, netIssue: 10 },
        '17000704': { desc: 'STRAIN HARDWARE FOR ACSR RABBIT B&S TYPE', uom: 'NO', netIssue: 20 },
        '17001261': { desc: 'AAAC RABBIT CONDUCTOR', uom: 'KM', netIssue: 10 },
        '17005597': { desc: 'COVERED CONDUCTOR 55 SQMM', uom: 'KM', netIssue: 10 },
        'zero': { desc: 'Not issued', uom: 'NO', netIssue: 0, grossIssue: 0 },
        'new-code': { desc: 'New issued material outside template', uom: 'M', netIssue: 2 }
    };
    const ctx = { ...window.DailyProgressModule };
    const items = ctx.getDailyProgressExportMaterials(window.DailyProgressSeed.items, '', materials);
    return { ctx, items, materials };
}
test('contractor stock defines the entire catalog: unique codes, exact names/units, no unissued template rows', () => {
    const { items, materials } = setup();
    assert.equal(items.length, 5);
    assert.equal(new Set(items.map(item => item.code)).size, 5);
    for (const item of items) {
        assert.equal(item.name, materials[item.code].desc);
        assert.equal(item.unit, materials[item.code].uom);
    }
    assert.equal(items.some(item => item.code === 'zero'), false);
    assert.equal(items.some(item => item.code === 'new-code'), true);
});
test('stock-unit input displays historical metre totals and editing replaces only that material aliases', () => {
    const { ctx, items } = setup();
    ctx.dailyProgressSeedItems = items;
    ctx.dailyProgressQuantities = { '73': 2542, '296': 0.25, unrelated: 8 };
    ctx.syncCurrentDailyProgressDraft = () => {};
    ctx.debouncedSaveDailyProgressData = () => {};
    const item = items.find(row => row.code === '17005597');
    assert.equal(item.id, '296');
    assert.equal(ctx.getDailyProgressEntryQty(item), 2.792);
    ctx.onDailyProgressQuantityChange(item.id, '3');
    assert.equal(ctx.dailyProgressQuantities['73'], undefined);
    assert.equal(ctx.dailyProgressQuantities['296'], 3);
    assert.equal(ctx.dailyProgressQuantities.unrelated, 8);
    assert.equal(ctx.getDailyProgressEntryQty(item), 3);
});
test('re-grouping a catalog never converts historical metre quantities twice', () => {
    const { ctx, items, materials } = setup();
    const regrouped = ctx.getDailyProgressExportMaterials(items, '', materials);
    const item = regrouped.find(row => row.code === '17005597');
    assert.equal(ctx.getDailyProgressMaterialQuantity(item, { '73': 2542 }), 2.542);
});
