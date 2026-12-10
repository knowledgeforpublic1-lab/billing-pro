const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ExcelJS = require('exceljs');
global.window = global;
require('../js/reco-units.js');
require('../js/views.js');
require('../js/export.js');
let options;
vm.runInNewContext(fs.readFileSync('js/core/app.js', 'utf8'), {
    window: {}, console,
    Vue: { createApp(o) { options = o; return { directive() {}, config: {}, mount() { return {}; } }; } }
});
function material(code, desc, unit = 'Rmt', component = {}) {
    return { no: code, desc, unit, sapItems: [{ code, desc, uom: 'KM', qty: 1, ...component }] };
}
const covered = material('COVER', 'Covered Conductor 55 SQMM');
const rabbit = material('RABBIT', 'AAAC Rabbit Conductor');
const inKm = material('ALREADY-KM', 'Covered Conductor', 'KM');
const manual = material('MANUAL', 'Rabbit Conductor', 'mtr', { isManual: true, manualQty: 0.123456 });
const app = Object.assign({}, window.RecoUnitModule, window.ViewsModule, {
    activities: { '922': { materials: [material('ACTIVITY', 'Rabbit Conductor', 'MTR')] } },
    activityQuantities: { '922': [[2.75]] },
    poleSchedules: { '907': { materials: [covered, rabbit, inKm, manual] } },
    poleScheduleQuantities: { '907': { 0: { 0: 1000, 1: 1500, 2: 1.25, 3: 5000 }, 1: { 0: 125.5, 1: 0.25 } } },
    sapMaterialsMaster: [{ code: 'COVER', desc: covered.desc, uom: 'MTR' }],
    getContractorSapIssues() { return { materials: { COVER: { uom: 'KM', netIssue: 10 } } }; },
    getActLocations() { return [{}]; },
    format2Dec(value) { return Number(value).toFixed(2); }
});
const unchanged = JSON.stringify([app.poleScheduleQuantities, app.activityQuantities, app.poleSchedules]);
const result = options.computed.pivotReconciliationData.call(app);
const row = code => result.rows.find(r => r.code === code);
assert.equal(row('COVER').uom, 'KM', 'Issued-stock UOM takes priority over stale master UOM');
assert.equal(row('COVER').totalQty, 1.126, '1125.5 metres -> 1.126 KM (3 decimals)');
assert.equal(row('RABBIT').totalQty, 1.5, 'Rabbit conductor metres converted once (3 decimals)');
assert.equal(row('ACTIVITY').totalQty, 0.003, 'Activity fallback path converts without losing short lengths (3 decimals)');
assert.equal(row('ALREADY-KM').totalQty, 1.25, 'Already-KM quantities must not be divided again');
assert.equal(row('MANUAL').totalQty, 0.123, 'Manual reconciliation override rounded to 3 decimals');
assert.equal(app.getRecoUnitDivisor(material('CLAMP', 'PG Clamp for ACSR Rabbit Conductor'), { code: 'CLAMP' }, 'KM'), 1, 'Conductor accessories excluded');
assert.equal(app.getRecoUnitDivisor(covered, covered.sapItems[0], 'MTR'), 1, 'No conversion when issue is in metres');
assert.equal(JSON.stringify([app.poleScheduleQuantities, app.activityQuantities, app.poleSchedules]), unchanged, 'Original metre entries and mappings remain unchanged');
assert.equal(app.formatRecoQuantity(row('ACTIVITY').totalQty, row('ACTIVITY')), '0.003');
app.activeSapManagerItem = covered;
app.activeSapManagerContextType = 'poleSchedule';
app.activeSapManagerContextKey = '907';
app.activeSapManagerOrigIndex = 0;
assert.equal(app.getSapComponentCalculatedRecoQty(covered, covered.sapItems[0]), '1.126', 'SAP mapping preview matches reconciliation KM');

window.sanitizeExcelText = value => value;
app.pivotReconciliationData = result;
app.reconRows = result.rows;
app.getContractorDisplayName = () => 'Unit Test';
const workbook = new ExcelJS.Workbook();
const sheet = window.ExportModule.addStyledReconciliationToWorkbook.call(app, workbook);
const excelIndex = result.rows.findIndex(r => r.code === 'ACTIVITY') + 3;
const activityCol = 8 + result.columns.indexOf('922');
assert.equal(sheet.getCell(excelIndex, activityCol).value, 0.003, 'Excel uses converted KM, not metre values');
assert.equal(sheet.getCell(excelIndex, activityCol).numFmt, '#,##0.###', 'Excel preserves 3-decimal KM precision');
app.reconRows = [];
const empty = window.ExportModule.addStyledReconciliationToWorkbook.call(app, new ExcelJS.Workbook());
assert.match(String(empty.getCell(3, 1).value), /0 Items/, 'An empty filter does not export unfiltered data');

// 600 meters in Pole Schedule / Activity must convert to 0.6 KM even when mappingRoundMode is 'ceil' or 'round',
// and ACSR Weasel Conductor (230 Rmt) must convert to 0.23 KM (not 230 KM)
const appCeil = Object.assign({}, window.RecoUnitModule, window.ViewsModule, {
    mappingRoundMode: 'ceil',
    applyRoundValue(val, mode) { return mode === 'ceil' ? Math.ceil(Number(val)) : Math.round(Number(val)); },
    activities: {
        '922': { materials: [material('ACT600', 'Rabbit Conductor', 'MTR')] },
        '1425A': { materials: [material('17000120', 'ACSR WEASEL CONDUCTOR', 'Rmt')] }
    },
    activityQuantities: { '922': [[600]], '1425A': [[230]] },
    poleSchedules: { '907': { materials: [material('PS600', 'Covered Conductor 55 SQMM', 'MTR')] } },
    poleScheduleQuantities: { '907': { 0: { 0: 600 } } },
    sapMaterialsMaster: [],
    getContractorSapIssues() { return { materials: { ACT600: { uom: 'KM', netIssue: 5 }, PS600: { uom: 'KM', netIssue: 5 }, '17000120': { uom: 'KM', netIssue: 3.223 } } }; },
    getActLocations() { return [{}]; },
    format2Dec(value) { return Number(value).toFixed(2); }
});
const ceilResult = options.computed.pivotReconciliationData.call(appCeil);
assert.equal(ceilResult.rows.find(r => r.code === 'PS600').totalQty, 0.6, '600m Pole Schedule converts to 0.6 KM, not rounded up to 1');
assert.equal(ceilResult.rows.find(r => r.code === 'ACT600').totalQty, 0.6, '600m Activity converts to 0.6 KM, not rounded up to 1');
assert.equal(ceilResult.rows.find(r => r.code === '17000120').totalQty, 0.23, '230 Rmt ACSR Weasel Conductor converts to 0.23 KM, not 230 KM');
appCeil.activeSapManagerItem = appCeil.poleSchedules['907'].materials[0];
appCeil.activeSapManagerContextType = 'poleSchedule';
appCeil.activeSapManagerContextKey = '907';
appCeil.activeSapManagerOrigIndex = 0;
assert.equal(appCeil.getSapComponentCalculatedRecoQty(appCeil.poleSchedules['907'].materials[0], appCeil.poleSchedules['907'].materials[0].sapItems[0]), '0.6', 'SAP Manager preview shows 0.6 KM, not 1');

console.log('Conductor units: metre -> KM, issued UOM, multiple locations, precision, manual/already-KM handling, previews and Excel passed.');
