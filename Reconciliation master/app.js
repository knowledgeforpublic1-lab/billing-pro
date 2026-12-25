
function sanitizeCsvValue(val) {
    if (val === null || val === undefined) return '""';
    let str = String(val).trim();
    if (/^[=+\-@\t\r]/.test(str)) {
        str = "'" + str;
    }
    return '"' + str.replace(/"/g, '""') + '"';
}

let rawData = null;
let currentTab = 'overview';
let topConsChart = null;
let topBalChart = null;

// Pagination configuration
const paginationLimit = 50;
const pageState = {
    contractor: 1,
    material: 1,
    debit: 1,
    alerts: 1
};

// Large snapshots and their sync status commit together in IndexedDB.
const RECON_LOCAL_KEY = 'billing_master_reconciliation';
let reconLocalPending = false;
async function persistReconLocal(data, pending) {
    if (!window.BillingStorage) throw new Error('Browser storage could not load. Refresh and try again.');
    const record = { data, pending: !!pending, savedAt: Date.now() };
    const result = await window.BillingStorage.setItem(RECON_LOCAL_KEY, record);
    if (!result || !result.saved) throw new Error('Browser backup could not be saved. Check available disk space or browser storage permissions.');
    reconLocalPending = record.pending;
    // Remove only the old reconciliation cache, after the new backup is confirmed.
    try {
        localStorage.removeItem('materialAppData');
        localStorage.removeItem('materialAppPending');
    } catch (error) { console.warn('Legacy reconciliation cache cleanup failed:', error); }
    return record;
}
async function loadReconLocal() {
    if (window.BillingStorage) {
        let record = await window.BillingStorage.getItemAsync(RECON_LOCAL_KEY);
        if (typeof record === 'string') { try { record = JSON.parse(record); } catch (_) { record = null; } }
        if (record && record.data && Array.isArray(record.data.Contractors)) {
            reconLocalPending = !!record.pending;
            return record.data;
        }
    }
    // Existing browsers migrate without losing an upload that is still pending.
    try {
        const legacy = localStorage.getItem('materialAppData');
        if (!legacy) return null;
        const data = JSON.parse(legacy);
        if (!data || !Array.isArray(data.Contractors)) return null;
        reconLocalPending = !!localStorage.getItem('materialAppPending');
        try { await persistReconLocal(data, reconLocalPending); }
        catch (error) { console.warn('Legacy cache kept because migration failed:', error); }
        return data;
    } catch (error) { console.warn('Local reconciliation cache unavailable:', error); return null; }
}

// ---------- Cloud (MongoDB) helpers — ye hi ab primary online save hai ----------
function reconApiHeaders(jsonBody) {
    var h = {};
    if (jsonBody) h['Content-Type'] = 'application/json';
    try { var k = localStorage.getItem('billing_api_key'); if (k) h['x-api-key'] = k; } catch (e) {}
    return h;
}

async function fetchReconCloud() {
    try {
        var res = await fetch('/api/reconciliation', { headers: reconApiHeaders(false) });
        if (!res.ok) return null;
        var j = await res.json();
        if (j && j.success) { reconRevision = Number(j.rev) || 0; return j; }
    } catch (e) { console.warn('Recon cloud load failed:', e); }
    return null;
}

let reconRevision = null;
let masterStockStamp = null;
let masterStockRefreshing = false;
let masterStockError = false;
async function refreshMasterStock(render = true) {
    if (!rawData || reconLocalPending || masterStockRefreshing || !window.MasterStockSync) return;
    masterStockRefreshing = true;
    const snapshot = rawData;
    try {
        const response = await fetch('/api/storage/business?key=stockMaster', { cache: 'no-store', credentials: 'same-origin', headers: reconApiHeaders(false) });
        if (response.status === 404) return;
        const body = await response.json();
        if (!response.ok || !body.success) throw new Error(body.error || 'Latest uploaded stock unavailable');
        if (rawData !== snapshot || reconLocalPending) return;
        masterStockError = false;
        if (!body.data) return;
        let directory = window.defaultContractorsList || [];
        try {
            if (window.parent !== window && Array.isArray(window.parent?.vm?.contractorsList)) directory = window.parent.vm.contractorsList;
        } catch (_) {}
        const directoryStamp = JSON.stringify(directory.map(row => [row.id, row.name, row.workOrderNo, row.workOrderNumbers]));
        const stamp = (response.headers?.get('x-billing-storage-versions') || JSON.stringify(body.data)) + directoryStamp;
        if (stamp === masterStockStamp) { if (render) updateDataQuality(); return; }
        rawData = window.MasterStockSync.apply(rawData, body.data, { directory, referenceData: window.ReconciliationStockAliases || (typeof DATA !== 'undefined' ? DATA : undefined) });
        masterStockStamp = stamp;
        if (render) {
            const selected = document.getElementById('contractorSelect')?.value;
            populateDropdowns();
            if (selected) document.getElementById('contractorSelect').value = selected;
            updateDataQuality();
            if (currentTab === 'overview') renderOverview();
            else if (currentTab === 'contractor') renderContractorView();
            else if (currentTab === 'item-balance') renderItemBalanceView();
            else if (currentTab === 'material') renderMaterialView();
            else if (currentTab === 'debit') renderDebitView();
            else if (currentTab === 'alerts') renderAlertsView();
            else if (currentTab === 'reports') renderReportsView();
        }
    } catch (error) {
        console.warn('Master stock refresh failed:', error.message);
        masterStockError = true;
        if (render) updateDataQuality();
    } finally { masterStockRefreshing = false; }
}
window.addEventListener('focus', () => refreshMasterStock());
async function saveReconCloud(payloadOrJson) {
    if (reconRevision === null) throw new Error('Cloud revision unavailable. Refresh online before uploading.');
    const dataObj = typeof payloadOrJson === 'string' ? JSON.parse(payloadOrJson) : payloadOrJson;
    const res = await fetch('/api/reconciliation', {
        method: 'POST', headers: reconApiHeaders(true),
        body: JSON.stringify({ data: dataObj, expectedRev: reconRevision })
    });
    const result = await res.json();
    if (!res.ok || !result.success) throw new Error(result.error || ('Cloud save failed: HTTP ' + res.status));
    reconRevision = result.rev;
    try { await persistReconLocal(dataObj, false); }
    catch (error) { console.warn('Cloud saved, but local acknowledgement failed:', error); }
    updateDataQuality();
    return result;
}

function selectedContractorEntry(value) {
    if (!rawData || !value) return null;
    if (/^entry:\d+$/.test(value)) {
        const index = Number(value.slice(6));
        return rawData.Contractors.find(row => row.StockSyncEntryIndices?.includes(index)) || rawData.Contractors[index] || null;
    }
    const matches = rawData.Contractors.filter(c => c.ContractorName === value);
    return matches.length === 1 ? matches[0] : null;
}
function contractorEntryValue(entry) {
    return 'entry:' + (entry.StockSyncEntryIndices?.[0] ?? rawData.Contractors.indexOf(entry));
}
function positiveBalanceCost(item) {
    return Math.max(0, Number(item.BalanceQty) || 0) * Math.max(0, Number(item.DebitRate) || 0);
}
function updateDataQuality() {
    const banner = document.getElementById('reconciliationStatus');
    if (!banner || !rawData) return;
    const quality = MasterAnalytics.build(rawData);
    const stockDate = rawData.StockSource?.generatedAt?.slice(0, 10) || 'Unknown';
    const consumptionDate = rawData.ConsumptionDataAsOf?.slice(0, 10) || 'Unknown';
    banner.textContent = 'Stock: ' + stockDate + ' · Consumption: ' + consumptionDate +
        (stockDate === 'Unknown' || consumptionDate === 'Unknown' || stockDate !== consumptionDate ? ' · Dates need verification' : '') +
        ' · ' + quality.missingRates + ' unpriced rows · ' + quality.formulaDifferences + ' balance formula differences' +
        (reconLocalPending ? ' · UNSYNCED LOCAL IMPORT' : '') +
        (masterStockError ? ' · Latest stock unavailable; refresh to retry' : '') +
        (rawData.StockSyncWarnings?.length ? ' · ' + rawData.StockSyncWarnings.length + ' stock mappings need review' : '') +
        (rawData.StockSyncCorrections?.length ? ' · ' + rawData.StockSyncCorrections.length + ' unit labels corrected' : '') +
        (rawData.StockSyncArchivedEntries?.length ? ' · ' + rawData.StockSyncArchivedEntries.length + ' duplicate snapshot preserved in history' : '');
    banner.title = (rawData.StockSyncWarnings || []).join('\n');
}
function exportReconciliationHistory() {
    if (!rawData) return;
    const history = { stockSource: rawData.StockSource, unitCorrections: rawData.StockSyncCorrections || [], archivedEntries: rawData.StockSyncArchivedEntries || [] };
    downloadFile(new Blob([JSON.stringify(history, null, 2)], { type: 'application/json' }), 'Reconciliation_Corrections_History.json');
}
function exportDataChecks() {
    if (!rawData) return;
    const rows = [['Entry', 'Contractor', 'Item Code', 'Description', 'UOM', 'Issue', 'Consumption', 'WIP', 'Theft', 'Recorded Balance', 'Calculated Balance', 'Difference', 'Rate', 'Checks', 'Stock Date', 'Consumption Date']];
    rawData.Contractors.forEach((contractor, index) => (contractor.Items || []).forEach(item => {
        const calculated = item.NetIssue - item.Consumption - (item.WIP || 0) - (item.Theft || 0);
        const checks = [];
        if (!(item.DebitRate > 0) && (item.NetIssue || item.Consumption || item.BalanceQty)) checks.push('Missing rate');
        if (Math.abs(item.BalanceQty - calculated) > 0.01) checks.push('Balance formula difference');
        if (item.BalanceQty < 0) checks.push('Negative balance');
        if (checks.length) rows.push([index + 1, contractor.ContractorName, item.ItemCode, item.ItemDescription, item.UOM, item.NetIssue, item.Consumption, item.WIP, item.Theft, item.BalanceQty, calculated, item.BalanceQty - calculated, item.DebitRate, checks.join('; '), rawData.StockSource?.generatedAt || 'Unknown', rawData.ConsumptionDataAsOf || 'Unknown']);
    }));
    downloadFile(new Blob(['\uFEFF' + rows.map(row => row.map(sanitizeCsvValue).join(',')).join('\r\n')], {type:'text/csv;charset=utf-8;'}), 'Reconciliation_Data_Checks.csv');
}
function materialKey(item) {
    return String(item.ItemCode || item.ItemDescription || '').trim() + '|' + MasterAnalytics.normalizeUnit(item.UOM);
}
function quantitySummary(rows, field) {
    const units = new Map();
    for (const row of rows) {
        const unit = MasterAnalytics.normalizeUnit(row.uom);
        units.set(unit, (units.get(unit) || 0) + (Number(row[field]) || 0));
    }
    return [...units].map(([unit, qty]) => formatNum(qty) + ' ' + unit).join(' · ') || '0';
}

function reconTimeMs(v) {
    if (!v) return 0;
    var t = new Date(v).getTime();
    return isNaN(t) ? 0 : t;
}

// Initialize App
document.addEventListener('DOMContentLoaded', async () => {
    try {
        rawData = await loadReconLocal();
        if (typeof DATA !== 'undefined' && DATA && !reconLocalPending &&
            (!rawData || reconTimeMs(DATA.ExtractedAt) >= reconTimeMs(rawData.ExtractedAt))) {
            rawData = DATA;
        }

        if (!rawData) {
            try {
                const response = await fetch('data.json?t=' + new Date().getTime()); // Prevent caching
                if (response.ok) {
                    rawData = await response.json();
                    console.log('Loaded data from data.json (fetched)');
                } else {
                    rawData = null;
                }
            } catch (e) {
                rawData = null;
            }
        }

        // Cloud (MongoDB) copy — online me sabse nayi data yahan se aayegi
        let cloudUsed = false;
        const cloud = await fetchReconCloud();
        if (cloud && cloud.data) {
            const cloudHasData = Array.isArray(cloud.data.Contractors) && cloud.data.Contractors.length > 0;
            const cloudMs = reconTimeMs(cloud.updatedAt) || reconTimeMs(cloud.data.ExtractedAt);
            const localMs = rawData ? (reconTimeMs(rawData.ExtractedAt) || reconTimeMs(rawData.savedAt)) : 0;
            // Khali cloud copy kabhi jeetegi nahi — sirf tab lo jab local hi na ho ya cloud naya+bhara ho
            if (!reconLocalPending && ((!rawData && cloudHasData) || (cloudHasData && cloudMs > localMs) || (!rawData && cloud.data))) {
                rawData = cloud.data;
                cloudUsed = true;
                try { await persistReconLocal(rawData, false); } catch (error) { console.warn('Cloud loaded; local cache save failed:', error); }
                console.log('Loaded freshest data from cloud (MongoDB)');
            }
        }
        // Opening a dashboard is read-only; never push a cached copy over cloud.
        window.masterDataSource = cloudUsed ? 'Cloud database' : 'Local / embedded snapshot';
        
        if (rawData) {
            await refreshMasterStock(false);
            updateDataQuality();
            console.log('Loaded Data:', rawData);
            setupNavigation();
            setupFilters();
            populateDropdowns();
            
            // Restore active tab and contractor selection
            const savedContractor = localStorage.getItem('selectedContractor');
            if (savedContractor) {
                const contractorSelect = document.getElementById('contractorSelect');
                if (contractorSelect) {
                    const entry = selectedContractorEntry(savedContractor);
                    contractorSelect.value = entry ? contractorEntryValue(entry) : '';
                }
            }

            const savedTab = localStorage.getItem('activeTab') || 'overview';
            const tabBtn = document.querySelector(`.tab-btn[data-tab="${savedTab}"]`);
            if (tabBtn) {
                tabBtn.click(); // This will trigger the render function for that tab
            } else {
                renderOverview();
            }
        } else {
            console.log('No data found, please upload an Excel file.');
            const kpiGrid = document.querySelector('.kpi-grid');
            if(kpiGrid) {
                kpiGrid.innerHTML = '<div style="grid-column: 1 / -1; padding: 40px; text-align: center; background: white; border-radius: 8px; border: 1px solid #e2e8f0; color: #64748b;"><h3>Data Not Found</h3><p>Please click on "Upload Excel" at the top right to upload the contractor details and populate the dashboard.</p></div>';
            }
        }
    } catch (err) {
        console.error('Error loading data:', err);
    }
});

// Navigation Handling
function setupNavigation() {
    const tabBtns = document.querySelectorAll('.tab-btn');
    tabBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            tabBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            
            const target = btn.dataset.tab;
            currentTab = target;
            localStorage.setItem('activeTab', target);
            
            document.querySelectorAll('.tab-content').forEach(c => c.style.display = 'none');
            document.getElementById(`tab-${target}`).style.display = 'block';
            
            if (target === 'overview') renderOverview();
            else if (target === 'contractor') renderContractorView();
            else if (target === 'item-balance') renderItemBalanceView();
            else if (target === 'material') renderMaterialView();
            else if (target === 'debit') renderDebitView();
            else if (target === 'alerts') renderAlertsView();
            else if (target === 'reports') renderReportsView();
        });
    });
}

// Formatters
function formatCurrency(val) {
    const num = parseFloat(val) || 0;
    return '₹ ' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatNum(val) {
    const num = parseFloat(val) || 0;
    return num.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

// KPI count-up — dashboard numbers 0 se gin kar aate hain
const kpiAnimations = new WeakMap();
function animateKpiValue(id, target, formatter) {
    const el = document.getElementById(id);
    if (!el) return;
    const animation = {};
    kpiAnimations.set(el, animation);
    try {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            el.textContent = formatter(target);
            return;
        }
    } catch(e) {}
    const dur = 900, t0 = performance.now();
    function frame(t) {
        if (kpiAnimations.get(el) !== animation) return;
        const p = Math.max(0, Math.min(1, (t - t0) / dur));
        const e = 1 - Math.pow(1 - p, 3);
        el.textContent = formatter(target * e);
        if (p < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
}

// Populate Select Dropdowns
let materialOptionsData = []; // store for search/filter
let selectedMaterials = new Set(); // track selected material keys

function populateDropdowns() {
    const contractorSelect = document.getElementById('contractorSelect');
    
    if (contractorSelect && rawData.Contractors) {
        contractorSelect.innerHTML = '<option value="">-- All Contractors --</option>';
        rawData.Contractors.forEach((c, index) => {
            const opt = document.createElement('option');
            opt.value = contractorEntryValue(c);
            opt.textContent = `${c.ContractorName} (#${index + 1}, ${c.ItemCount} items)`;
            contractorSelect.appendChild(opt);
        });
    }
    
    // Build material options for custom multi-select
    if (rawData.Contractors) {
        const matMap = new Map();
        rawData.Contractors.forEach(c => {
            c.Items.forEach(i => {
                const code = i.ItemCode ? i.ItemCode.trim() : '';
                const desc = i.ItemDescription ? i.ItemDescription.trim() : '';
                
                if (code || desc) {
                    const uniqueKey = materialKey(i);
                    if (!matMap.has(uniqueKey)) {
                        let label = '';
                        if (code && desc) label = `[${code}] ${desc}`;
                        else if (code) label = `[${code}] Unspecified Material`;
                        else label = desc;
                        label += ' (' + MasterAnalytics.normalizeUnit(i.UOM) + ')';
                        
                        matMap.set(uniqueKey, { code, desc, label, key: uniqueKey });
                    }
                }
            });
        });
        
        materialOptionsData = Array.from(matMap.values()).sort((a, b) => a.label.localeCompare(b.label));
        renderMaterialOptions();
        setupMultiSelect();
        populateItemBalanceDropdown();
    }
}

// Render material options in the dropdown
function renderMaterialOptions(filterText = '') {
    const container = document.getElementById('materialOptions');
    if (!container) return;
    container.innerHTML = '';
    
    const search = filterText.toLowerCase().trim();
    let visibleCount = 0;
    
    materialOptionsData.forEach(m => {
        const matchesSearch = !search || 
            m.label.toLowerCase().includes(search) || 
            m.code.toLowerCase().includes(search) || 
            m.desc.toLowerCase().includes(search);
        
        if (!matchesSearch) return;
        
        visibleCount++;
        
        const div = document.createElement('div');
        div.className = 'ms-option' + (selectedMaterials.has(m.key) ? ' selected' : '');
        div.dataset.key = m.key;
        div.dataset.code = m.code;
        div.dataset.desc = m.desc;
        div.dataset.label = m.label;
        
        div.innerHTML = `
            <div class="ms-checkbox">✓</div>
            <span class="ms-option-label">
                ${m.code ? `<span class="ms-option-code">[${m.code}]</span>` : ''}${m.desc || 'Unspecified Material'} (${m.key.split('|').at(-1)})
            </span>
        `;
        
        div.addEventListener('click', () => {
            toggleMaterialOption(m.key, div);
        });
        
        container.appendChild(div);
    });
    
    if (visibleCount === 0) {
        container.innerHTML = '<div class="ms-no-results">No materials found matching your search</div>';
    }
}

// Toggle a single material option
function toggleMaterialOption(key, optionEl) {
    if (selectedMaterials.has(key)) {
        selectedMaterials.delete(key);
        optionEl.classList.remove('selected');
    } else {
        selectedMaterials.add(key);
        optionEl.classList.add('selected');
    }
    updateMaterialTags();
    updateSelectedCount();
}

// Update the tags shown in the trigger
function updateMaterialTags() {
    const tagsContainer = document.getElementById('materialSelectedTags');
    tagsContainer.innerHTML = '';
    
    if (selectedMaterials.size === 0) {
        tagsContainer.innerHTML = '<span class="multi-select-placeholder">-- All Materials / Select Items --</span>';
        return;
    }
    
    const MAX_VISIBLE_TAGS = 3;
    let count = 0;
    
    for (const key of selectedMaterials) {
        if (count >= MAX_VISIBLE_TAGS) break;
        count++;
        
        const mat = materialOptionsData.find(m => m.key === key);
        if (!mat) continue;
        
        const tag = document.createElement('span');
        tag.className = 'ms-tag';
        
        const shortLabel = mat.label.length > 25 ? mat.label.substring(0, 22) + '...' : mat.label;
        tag.innerHTML = `${shortLabel} <span class="ms-tag-remove" data-key="${key}">×</span>`;
        
        tag.querySelector('.ms-tag-remove').addEventListener('click', (e) => {
            e.stopPropagation();
            selectedMaterials.delete(key);
            // Update option state in dropdown
            const optEl = document.querySelector(`.ms-option[data-key="${key}"]`);
            if (optEl) optEl.classList.remove('selected');
            updateMaterialTags();
            updateSelectedCount();
            renderMaterialView();
        });
        
        tagsContainer.appendChild(tag);
    }
    
    if (selectedMaterials.size > MAX_VISIBLE_TAGS) {
        const overflow = document.createElement('span');
        overflow.className = 'ms-tag ms-tag-overflow';
        overflow.textContent = `+${selectedMaterials.size - MAX_VISIBLE_TAGS} more`;
        tagsContainer.appendChild(overflow);
    }
}

// Update selected count in footer
function updateSelectedCount() {
    const countEl = document.getElementById('materialSelectedCount');
    if (countEl) {
        countEl.textContent = `${selectedMaterials.size} selected`;
    }
}

// Setup multi-select component interactions
const multiSelectBindings = new WeakSet();
function setupMultiSelect() {
    const trigger = document.getElementById('materialSelectTrigger');
    if (multiSelectBindings.has(trigger)) return;
    multiSelectBindings.add(trigger);
    const dropdown = document.getElementById('materialDropdown');
    const searchInput = document.getElementById('materialDropdownSearch');
    const selectAllBtn = document.getElementById('materialSelectAll');
    const clearAllBtn = document.getElementById('materialClearAll');
    const applyBtn = document.getElementById('materialApplyFilter');
    
    // Toggle dropdown
    trigger.addEventListener('click', () => {
        const isOpen = dropdown.classList.contains('show');
        if (isOpen) {
            closeMultiSelectDropdown();
        } else {
            dropdown.classList.add('show');
            trigger.classList.add('active');
            searchInput.focus();
        }
    });
    
    // Search filter
    searchInput.addEventListener('input', () => {
        renderMaterialOptions(searchInput.value);
    });
    
    // Prevent dropdown close when clicking inside
    dropdown.addEventListener('click', (e) => {
        e.stopPropagation();
    });
    
    // Select All (visible only)
    selectAllBtn.addEventListener('click', () => {
        const visibleOptions = document.querySelectorAll('.ms-option:not(.hidden)');
        visibleOptions.forEach(opt => {
            const key = opt.dataset.key;
            selectedMaterials.add(key);
            opt.classList.add('selected');
        });
        // Also add items from materialOptionsData that match current search
        const search = searchInput.value.toLowerCase().trim();
        materialOptionsData.forEach(m => {
            const matchesSearch = !search || 
                m.label.toLowerCase().includes(search) || 
                m.code.toLowerCase().includes(search) || 
                m.desc.toLowerCase().includes(search);
            if (matchesSearch) selectedMaterials.add(m.key);
        });
        updateMaterialTags();
        updateSelectedCount();
    });
    
    // Clear All
    clearAllBtn.addEventListener('click', () => {
        selectedMaterials.clear();
        document.querySelectorAll('.ms-option.selected').forEach(opt => {
            opt.classList.remove('selected');
        });
        updateMaterialTags();
        updateSelectedCount();
    });
    
    // Apply Filter
    applyBtn.addEventListener('click', () => {
        closeMultiSelectDropdown();
        pageState.material = 1;
        renderMaterialView();
    });
    
    // Close on outside click
    document.addEventListener('click', (e) => {
        const wrapper = document.getElementById('materialMultiSelect');
        if (wrapper && !wrapper.contains(e.target)) {
            closeMultiSelectDropdown();
        }
    });
}

function closeMultiSelectDropdown() {
    const dropdown = document.getElementById('materialDropdown');
    const trigger = document.getElementById('materialSelectTrigger');
    if (dropdown) dropdown.classList.remove('show');
    if (trigger) trigger.classList.remove('active');
}


// 1. OVERVIEW DASHBOARD
let overviewCharts = [];
function renderOverview() {
    if (!rawData) return;
    const select = document.getElementById('dashboardContractor');
    if (select && select.options.length === 1) (rawData.Contractors||[]).forEach((c,i)=>{
        const option=document.createElement('option');option.value=String(i);option.textContent=c.ContractorName+' (#'+(i+1)+')';select.appendChild(option);
    });
    const stats=MasterAnalytics.build(rawData,select ? select.value : '');
    const count=Number(document.getElementById('dashboardTop').value)||8;
    animateKpiValue('kpi-contractors',stats.contractors,v=>Math.round(v).toLocaleString('en-IN'));
    animateKpiValue('kpi-items',stats.rows,v=>Math.round(v).toLocaleString('en-IN'));
    animateKpiValue('kpi-issue-cost',stats.issue,formatCurrency);
    animateKpiValue('kpi-balance-cost',stats.balance,formatCurrency);
    document.getElementById('dashboardContext').textContent=(window.masterDataSource || 'Loaded dataset')+' | Stock source: '+(rawData.StockSource?.generatedAt?.slice(0,10)||'Not available')+' | Consumption as of: '+(rawData.ConsumptionDataAsOf?.slice(0,10)||'Not available')+' | '+stats.updated+'/'+stats.contractors+' entries have updated stock mapping';
    document.getElementById('dashboardQuality').textContent=(reconLocalPending ? 'UNSYNCED LOCAL IMPORT · ' : '')+stats.formulaDifferences+' rows differ from the balance formula · '+stats.missingRates+' rows have missing/zero rates · '+stats.negativeRows+' rows have negative balance · Excess consumption value: '+formatCurrency(stats.deficit)+'. Values use debit rates; unpriced rows are excluded from value totals. Historical issue rows absent from the stock snapshot may remain; this is a mixed-date reconciliation, not a stock movement trend.';
    overviewCharts.forEach(c=>c.destroy());overviewCharts=[];
    if(typeof Chart==='undefined'){document.getElementById('dashboardQuality').textContent+=' Charts could not load. Check internet and refresh.';return;}
    const chartText = getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim() || '#64748b';
    Chart.defaults.color = chartText;
    Chart.defaults.borderColor = getComputedStyle(document.documentElement).getPropertyValue('--border-color').trim();
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    const money=v=>formatCurrency(Number(v)||0);
    const bar=(id,rows,label,color,onClick)=>{
        overviewCharts.push(new Chart(document.getElementById(id),{type:'bar',data:{labels:rows.map(r=>r.label),datasets:[{label,data:rows.map(r=>r.value),backgroundColor:color,borderRadius:4}]},options:{indexAxis:'y',responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false},tooltip:{callbacks:{label:ctx=>money(ctx.raw)}}},scales:{x:{beginAtZero:true,ticks:{color:chartText,callback:v=>'₹ '+Intl.NumberFormat('en-IN',{notation:'compact'}).format(v)}},y:{ticks:{color:chartText,callback:function(v){const t=this.getLabelForValue(v);return t.length>34?t.slice(0,31)+'…':t;}}}},onClick:(event,elements)=>{if(elements.length&&onClick)onClick(rows[elements[0].index]);}}}));
    };
    const mats=stats.materials.filter(m=>m.consumed>0).slice(0,count).map(m=>({...m,label:m.code+' · '+m.label+' ('+m.unit+')',value:m.consumed}));
    const openMaterial=row=>{selectedMaterials.clear();selectedMaterials.add((row.code || row.label)+'|'+MasterAnalytics.normalizeUnit(row.unit));document.querySelector('[data-tab="material"]').click();updateMaterialTags();updateSelectedCount();renderMaterialView();};
    bar('chartCons',mats,'Consumed value (₹)','#3b82f6',openMaterial);
    bar('chartBal',stats.ranking.filter(r=>r.value>0).slice(0,count).map(r=>({...r,label:r.name})),'Positive balance value (₹)','#f59e0b',r=>openContractorModal(r.name,r.index));
    bar('chartMaterialBalance',stats.materials.filter(m=>m.balance>0).sort((a,b)=>b.balance-a.balance).slice(0,count).map(m=>({...m,label:m.code+' · '+m.label+' ('+m.unit+')',value:m.balance})),'Material balance value (₹)','#8b5cf6',openMaterial);
    bar('chartValueComparison',[{label:'Net issued',value:stats.issue},{label:'Consumed',value:stats.consumed},{label:'WIP',value:stats.wip},{label:'Positive balance',value:stats.balance},{label:'Excess consumption',value:stats.deficit}],'Debit-rate value (₹)',['#3b82f6','#10b981','#06b6d4','#f59e0b','#ef4444']);
}

// Preserve the user's visibility choice while filtering or switching contractors.
const contractorProfileVisibility = new Map();
function toggleContractorProfile(button) {
    const profile = button.closest('.contractor-profile');
    if (!profile) return;
    const expanded = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(expanded));
    button.title = expanded ? 'Hide contractor details' : 'Show contractor details';
    profile.classList.toggle('profile-is-collapsed', !expanded);
    const content = profile.querySelector('.contractor-profile-content');
    content.setAttribute('aria-hidden', String(!expanded));
    content.inert = !expanded;
    contractorProfileVisibility.set(profile.dataset.entry, expanded);
}

// 2. CONTRACTOR VIEW
function renderContractorView() {
    const selected = document.getElementById('contractorSelect').value;
    const search = document.getElementById('contractorSearch').value.toLowerCase();
    const tbody = document.querySelector('#contractorTable tbody');
    const infoPanel = document.getElementById('contractorInfoPanel');
    tbody.innerHTML = '';
    
    if (!rawData) return;

    // Handle Contractor Info Card display
    if (selected) {
        const conData = selectedContractorEntry(selected);
        if (conData && conData.Metadata) {
            const meta = conData.Metadata;
            
            const getStatusBadge = (status) => {
                if (!status) return `<span class="badge badge-info">N/A</span>`;
                let cls = 'badge-info';
                const s = status.toLowerCase();
                if ((s.includes('active') && !s.includes('inactive')) || s === 'working' || s === 'y' || s === 'yes') {
                    cls = 'badge-success';
                } else if (s.includes('inactive') || s.includes('nonworking') || s === 'n' || s === 'no') {
                    cls = 'badge-danger';
                } else if (s.includes('notice') || s.includes('pending')) {
                    cls = 'badge-warning';
                }
                return `<span class="badge ${cls}">${status}</span>`;
            };

            const profileExpanded = contractorProfileVisibility.get(selected) !== false;
            infoPanel.innerHTML = `
                <section class="contractor-profile${profileExpanded ? '' : ' profile-is-collapsed'}" data-entry="${selected}" aria-label="Contractor basic details">
                <div class="info-card-header">

                    <div class="info-card-title">
                        <h2><button type="button" class="contractor-name-toggle" onclick="toggleContractorProfile(this)" aria-expanded="${profileExpanded}" aria-controls="contractorProfileContent" title="${profileExpanded ? 'Hide' : 'Show'} contractor details">👷 ${conData.ContractorName}<span class="profile-chevron" aria-hidden="true">⌄</span></button></h2>
                        <p class="subtitle">${meta.FirmName !== conData.ContractorName ? meta.FirmName : 'Sub-Contractor Statement'} | WO No: <strong>${meta.WONo || 'N/A'}</strong></p>
                    </div>
                    <div class="info-card-badges">
                        ${getStatusBadge(meta.ActiveStatus)}
                        ${getStatusBadge(meta.WorkingStatus)}
                        ${meta.ChequeSubmitted ? `<span class="badge badge-success">Cheque: ${meta.ChequeSubmitted}</span>` : ''}
                    </div>
                </div>
                <div id="contractorProfileContent" class="contractor-profile-content" aria-hidden="${!profileExpanded}" ${profileExpanded ? '' : 'inert'}>
                <div class="contractor-profile-body">
                <div class="contractor-profile-inner">
                <div class="info-card-grid">
                    <!-- Group 1: General Info -->
                    <div class="info-group">
                        <h4>General Details</h4>
                        <div class="info-item"><span>Owner/Contact:</span> <strong>${meta.OwnerName || 'N/A'}</strong></div>
                        <div class="info-item"><span>Phone Number:</span> <strong>${meta.ContactNumbers || 'N/A'}</strong></div>
                        <div class="info-item"><span>Office Address:</span> <span class="text-sm">${meta.Address || 'N/A'}</span></div>
                        <div class="info-item"><span>Supervisor/In-charge:</span> <span class="text-sm">${[meta.ProjectIncharge, meta.Supervisor].filter(Boolean).join(' / ') || 'N/A'}</span></div>
                    </div>

                    <!-- Group 2: Compliance & Registration -->
                    <div class="info-group">
                        <h4>Compliance & Registration</h4>
                        <div class="info-item"><span>GSTIN:</span> <code>${meta.GST || 'N/A'}</code></div>
                        <div class="info-item"><span>PAN:</span> <code>${meta.PAN || 'N/A'}</code></div>
                        <div class="info-item"><span>Aadhar No:</span> <code>${meta.Aadhar || 'N/A'}</code></div>
                        <div class="info-item"><span>PF Reg / Licence No:</span> <code>${[meta.PFRegNo, meta.LicenceNo].filter(Boolean).join(' / ') || 'N/A'}</code></div>
                    </div>

                    <!-- Group 3: Financial Summary -->
                    <div class="info-group">
                        <h4>Contract Value & Billing</h4>
                        <div class="info-item"><span>WO Value:</span> <strong>₹ ${formatNum(meta.WOValue)}</strong></div>
                        <div class="info-item"><span>Work Completed:</span> <strong class="text-success">₹ ${formatNum(meta.ValueWorkCompleted)}</strong></div>
                        <div class="info-item"><span>Total Payable:</span> <strong>₹ ${formatNum(meta.TotalPayableAmount)}</strong></div>
                        <div class="info-item"><span>Retention Amount:</span> <span class="text-sm">₹ ${formatNum(meta.Retention5 + meta.Retention10 + meta.Retention15)}</span></div>
                    </div>

                    <!-- Group 4: Liability & Risk -->
                    <div class="info-group">
                        <h4>Liability & Risk Alerts</h4>
                        <div class="info-item"><span>Positive Stock Value:</span> <strong class="${meta.BalanceMaterialCost > 0 ? 'text-warning' : 'text-success'}">₹ ${formatNum(conData.Items.reduce((sum, item) => sum + positiveBalanceCost(item), 0))}</strong></div>
                        <div class="info-item"><span>Recovery Amount:</span> <strong class="text-danger">₹ ${formatNum(meta.RecoveryAmount)}</strong></div>
                        <div class="info-item"><span>Physical Balance:</span> <strong>${meta.PhysicalMaterialBalance || 'N/A'}</strong></div>
                        <div class="info-item"><span>Notices Sent:</span> <span class="text-sm">${[meta.Notice1SentDate ? '1st Notice' : '', meta.Notice2SentDate ? '2nd Notice' : ''].filter(Boolean).join(', ') || 'None'}</span></div>
                    </div>
                </div>
                ${meta.Remarks ? `
                <div class="info-card-remarks">
                    <strong>Remarks & Tracking:</strong> <span>${meta.Remarks}</span>
                </div>
                ` : ''}
                </div>
                </div>
                </div>
                </section>
            `;
            infoPanel.style.display = 'block';
        } else {
            infoPanel.style.display = 'none';
        }
    } else {
        infoPanel.style.display = 'none';
    }
    
    let filteredContractors = rawData.Contractors;
    if (selected) {
        filteredContractors = filteredContractors.filter(c => c === selectedContractorEntry(selected));
    }
    
    let totalIssueCost = 0;
    let totalBalCost = 0;
    
    const rows = [];
    filteredContractors.forEach(c => {
        c.Items.forEach(i => {
            if (search && !c.ContractorName.toLowerCase().includes(search) &&
                !i.ItemDescription.toLowerCase().includes(search) &&
                !i.ItemCode.toLowerCase().includes(search)) {
                return;
            }
            
            totalIssueCost += (i.NetIssue * i.DebitRate);
            totalBalCost += positiveBalanceCost(i);
            
            let statusBadge = '<span class="badge badge-success">Balanced</span>';
            if (i.BalanceQty > 0) statusBadge = '<span class="badge badge-warning">Stock Held</span>';
            else if (i.BalanceQty < 0) statusBadge = '<span class="badge badge-danger">Excess Erected</span>';
            
            rows.push({
                contractor: c.ContractorName,
                code: i.ItemCode || '-',
                desc: i.ItemDescription,
                uom: i.UOM || '-',
                rate: i.DebitRate,
                issued: i.IssuedQty,
                mrn: i.MRNQty,
                netIssue: i.NetIssue,
                consumption: i.Consumption,
                wip: i.WIP,
                theft: i.Theft,
                balanceQty: i.BalanceQty,
                balanceCost: i.BalanceCost,
                statusHtml: statusBadge
            });
        });
    });
    
    document.getElementById('cViewCount').textContent = rows.length;
    document.getElementById('cViewBalCost').textContent = formatCurrency(totalBalCost);

    // Render paginated page
    const tabKey = 'contractor';
    const limit = paginationLimit;
    const totalPages = Math.ceil(rows.length / limit) || 1;
    if (pageState[tabKey] > totalPages) pageState[tabKey] = totalPages;
    if (pageState[tabKey] < 1) pageState[tabKey] = 1;

    const startIdx = (pageState[tabKey] - 1) * limit;
    const endIdx = startIdx + limit;
    const pageRows = rows.slice(startIdx, endIdx);

    pageRows.forEach(r => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td class="hide-print"><strong>${r.contractor}</strong></td>
            <td><code>${r.code}</code></td>
            <td>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <span>${r.desc}</span>
                    <button class="btn btn-secondary btn-xs hide-print" onclick="jumpToItemBalance('${((r.code && r.code !== '-') ? r.code : r.desc).replace(/'/g, "\\'")}|${MasterAnalytics.normalizeUnit(r.uom)}')" title="Check all contractors holding this item">
                        ⚖️ Balance
                    </button>
                </div>
            </td>
            <td><span class="badge badge-info">${r.uom}</span></td>
            <td class="text-right">₹ ${formatNum(r.rate)}</td>
            <td class="text-right">${formatNum(r.issued)}</td>
            <td class="text-right">${formatNum(r.mrn)}</td>
            <td class="text-right font-bold">${formatNum(r.netIssue)}</td>
            <td class="text-right text-success">${formatNum(r.consumption)}</td>
            <td class="text-right text-info">${formatNum(r.wip)}</td>
            <td class="text-right text-danger">${formatNum(r.theft)}</td>
            <td class="text-right font-bold ${r.balanceQty > 0 ? 'text-warning' : (r.balanceQty < 0 ? 'text-danger' : '')}">${formatNum(r.balanceQty)}</td>
            <td class="text-right font-bold">${formatCurrency(r.balanceCost)}</td>
            <td class="text-center hide-print">${r.statusHtml}</td>
        `;
        tbody.appendChild(tr);
    });

    updatePaginationUI(tabKey, pageState[tabKey], totalPages);
}

// ============================================================================
// 2.5 ITEM BALANCE FINDER (किसके पास कितना माल बचा है)
// ============================================================================
let itemBalanceItemsList = [];
let currentItemBalKey = '';

function getItemBalanceData(itemKey) {
    if (!rawData || !rawData.Contractors || !itemKey) return null;
    
    let code = '', desc = '', uom = '', debitRate = 0;
    let totalIssued = 0, totalCons = 0, totalBal = 0, totalBalCost = 0, totalWip = 0, totalTheft = 0;
    let positiveBal = 0, positiveBalCost = 0, deficitQty = 0;
    const contractors = [];
    
    rawData.Contractors.forEach((c, entryIndex) => {
        const foundItems = c.Items.filter(i => materialKey(i) === itemKey);
        for (const foundItem of foundItems) {
            if (!desc) {
                desc = foundItem.ItemDescription || '';
                code = foundItem.ItemCode || '';
                uom = MasterAnalytics.normalizeUnit(foundItem.UOM);
                debitRate = foundItem.DebitRate || 0;
            }
            totalIssued += (foundItem.NetIssue || 0);
            totalCons += (foundItem.Consumption || 0);
            totalBal += (foundItem.BalanceQty || 0);
            totalBalCost += (foundItem.BalanceCost || 0);
            positiveBal += Math.max(0, Number(foundItem.BalanceQty) || 0);
            positiveBalCost += positiveBalanceCost(foundItem);
            deficitQty += Math.max(0, -(Number(foundItem.BalanceQty) || 0));
            totalWip += (foundItem.WIP || 0);
            totalTheft += (foundItem.Theft || 0);
            
            contractors.push({
                contractor: c.ContractorName,
                entryIndex,
                firm: c.Metadata ? (c.Metadata.FirmName || '') : '',
                activeStatus: c.Metadata ? (c.Metadata.ActiveStatus || '') : '',
                workingStatus: c.Metadata ? (c.Metadata.WorkingStatus || '') : '',
                woNo: c.Metadata ? (c.Metadata.WONo || '') : '',
                netIssue: foundItem.NetIssue || 0,
                consumption: foundItem.Consumption || 0,
                wip: foundItem.WIP || 0,
                theft: foundItem.Theft || 0,
                balanceQty: foundItem.BalanceQty || 0,
                balanceCost: foundItem.BalanceQty > 0 ? positiveBalanceCost(foundItem) : (foundItem.BalanceCost || 0),
                rate: foundItem.DebitRate || debitRate
            });
        }
    });
    
    return {
        key: itemKey,
        code,
        desc,
        uom,
        debitRate,
        totalIssued,
        totalCons,
        totalBal,
        totalBalCost,
        positiveBal,
        positiveBalCost,
        deficitQty,
        totalWip,
        totalTheft,
        contractors
    };
}

function populateItemBalanceDropdown(filterText = '') {
    if (!rawData || !rawData.Contractors) return;
    
    const matMap = new Map();
    rawData.Contractors.forEach(c => {
        c.Items.forEach(i => {
            const code = (i.ItemCode || '').trim();
            const desc = (i.ItemDescription || '').trim();
            if (!code && !desc) return;
            const key = materialKey(i);
            
            if (!matMap.has(key)) {
                matMap.set(key, {
                    key,
                    code,
                    desc,
                    uom: MasterAnalytics.normalizeUnit(i.UOM),
                    rate: i.DebitRate || 0,
                    totalIssued: 0,
                    totalCons: 0,
                    totalBal: 0,
                    totalBalCost: 0,
                    contractorsWithBal: 0,
                    contractorsTotal: 0
                });
            }
            const m = matMap.get(key);
            m.totalIssued += (i.NetIssue || 0);
            m.totalCons += (i.Consumption || 0);
            m.totalBal += Math.max(0, Number(i.BalanceQty) || 0);
            m.totalBalCost += positiveBalanceCost(i);
            m.contractorsTotal++;
            if (i.BalanceQty > 0) m.contractorsWithBal++;
        });
    });
    
    itemBalanceItemsList = Array.from(matMap.values()).sort((a, b) => {
        return b.totalBalCost - a.totalBalCost;
    });
    
    const select = document.getElementById('itemBalSelect');
    if (!select) return;
    
    const prevVal = select.value;
    select.innerHTML = '<option value="">-- Choose Material Item --</option>';
    
    const search = filterText.toLowerCase().trim();
    itemBalanceItemsList.forEach(m => {
        const matches = !search ||
            m.desc.toLowerCase().includes(search) ||
            m.code.toLowerCase().includes(search) ||
            m.key.toLowerCase().includes(search);
        if (!matches) return;
        
        const opt = document.createElement('option');
        opt.value = m.key;
        const codePrefix = m.code ? `[${m.code}] ` : '';
        const balPrefix = m.totalBal > 0 ? `⚡ [Bal: ${formatNum(m.totalBal)} ${m.uom}] ` : `[Nil Bal] `;
        opt.textContent = `${balPrefix}${codePrefix}${m.desc}`;
        select.appendChild(opt);
    });
    
    if (prevVal && select.querySelector(`option[value="${prevVal}"]`)) {
        select.value = prevVal;
    }
    
    // Quick Chips
    const chipsContainer = document.getElementById('itemBalQuickChips');
    if (chipsContainer) {
        chipsContainer.innerHTML = '<span style="font-size: 12px; color: var(--text-muted); font-weight: 600;">🔥 Quick Items:</span>';
        const topChips = itemBalanceItemsList.filter(m => m.totalBal > 0).slice(0, 7);
        topChips.forEach(m => {
            const btn = document.createElement('button');
            btn.className = 'item-bal-chip' + (m.key === select.value ? ' active' : '');
            btn.dataset.key = m.key;
            const shortName = m.desc.length > 22 ? m.desc.slice(0, 20) + '...' : m.desc;
            btn.innerHTML = `<span>${shortName}</span> <span class="chip-qty">${formatNum(m.totalBal)} ${m.uom}</span>`;
            btn.onclick = () => {
                selectItemBalanceKey(m.key);
            };
            chipsContainer.appendChild(btn);
        });
    }
    
    // Empty state top items
    const emptyTopContainer = document.getElementById('itemBalEmptyTopItems');
    if (emptyTopContainer) {
        emptyTopContainer.innerHTML = '';
        const topItems = itemBalanceItemsList.filter(m => m.totalBalCost > 0).slice(0, 8);
        topItems.forEach(m => {
            const card = document.createElement('div');
            card.className = 'item-bal-chip';
            card.style.padding = '8px 14px';
            card.style.fontSize = '13px';
            card.innerHTML = `<strong>${m.desc}</strong> — <span class="chip-qty">${formatNum(m.totalBal)} ${m.uom}</span> (${formatCurrency(m.totalBalCost)})`;
            card.onclick = () => {
                selectItemBalanceKey(m.key);
            };
            emptyTopContainer.appendChild(card);
        });
    }
}

function selectItemBalanceKey(key) {
    const select = document.getElementById('itemBalSelect');
    if (select) {
        if (!select.querySelector(`option[value="${key}"]`)) {
            const searchInput = document.getElementById('itemBalSearchInput');
            if (searchInput) searchInput.value = '';
            populateItemBalanceDropdown('');
        }
        select.value = key;
        renderItemBalanceView(key);
    }
}

function renderItemBalanceView(preferredKey) {
    if (!rawData) return;
    
    const select = document.getElementById('itemBalSelect');
    if (!select) return;
    
    if (preferredKey) {
        select.value = preferredKey;
        currentItemBalKey = preferredKey;
    } else if (select.value) {
        currentItemBalKey = select.value;
    }
    
    const itemKey = select.value;
    const emptyState = document.getElementById('itemBalEmptyState');
    const infoCard = document.getElementById('itemBalInfoCard');
    const kpiGrid = document.getElementById('itemBalKpis');
    const tableCard = document.getElementById('itemBalTableCard');
    
    if (!itemKey) {
        if (emptyState) emptyState.style.display = 'block';
        if (infoCard) infoCard.style.display = 'none';
        if (kpiGrid) kpiGrid.style.display = 'none';
        if (tableCard) tableCard.style.display = 'none';
        return;
    }
    
    const data = getItemBalanceData(itemKey);
    if (!data) return;
    
    if (emptyState) emptyState.style.display = 'none';
    if (infoCard) infoCard.style.display = 'block';
    if (kpiGrid) kpiGrid.style.display = 'grid';
    if (tableCard) tableCard.style.display = 'block';
    
    const holdingCount = data.contractors.filter(c => c.balanceQty > 0).length;
    const totalWithItem = data.contractors.length;
    
    infoCard.innerHTML = `
        <div class="info-card-header">
            <div class="info-card-title">
                <h2>📦 ${data.desc || 'Material Details'}</h2>
                <p class="subtitle">SAP Code: <strong style="color: #60a5fa;">${data.code || 'N/A'}</strong> | Unit: <span class="badge badge-info">${data.uom || '-'}</span> | Debit Rate: <strong style="color: #10b981;">₹ ${formatNum(data.debitRate)}</strong></p>
            </div>
            <div class="info-card-badges">
                <span class="badge ${holdingCount > 0 ? 'badge-warning' : 'badge-success'}">
                    👷 ${holdingCount} Contractors Holding Stock
                </span>
                <span class="badge badge-info">
                    📋 ${totalWithItem} Total Issued
                </span>
            </div>
        </div>
    `;
    
    const erectedPct = data.totalIssued > 0 ? ((data.totalCons / data.totalIssued) * 100).toFixed(1) : 0;
    
    animateKpiValue('ibKpiIssued', data.totalIssued, formatNum);
    const subIssued = document.getElementById('ibKpiIssuedSub');
    if (subIssued) subIssued.textContent = `${data.uom || ''} issued across ${totalWithItem} contractors`;
    
    animateKpiValue('ibKpiCons', data.totalCons, formatNum);
    const subCons = document.getElementById('ibKpiConsSub');
    if (subCons) subCons.textContent = `${erectedPct}% completed / installed`;
    
    animateKpiValue('ibKpiBal', data.positiveBal, formatNum);
    const subBal = document.getElementById('ibKpiBalSub');
    if (subBal) subBal.textContent = `${holdingCount} contractors holding ${data.uom || ''}${data.deficitQty ? `; deficit ${formatNum(data.deficitQty)} ${data.uom || ''} shown separately` : ''}`;
    
    animateKpiValue('ibKpiCost', data.positiveBalCost, formatCurrency);
    const subCost = document.getElementById('ibKpiCostSub');
    if (subCost) subCost.textContent = `Positive stock only; deficits do not reduce liability`;
    
    const onlyPositive = document.getElementById('itemBalOnlyPositive') ? document.getElementById('itemBalOnlyPositive').checked : true;
    const sortMode = document.getElementById('itemBalSort') ? document.getElementById('itemBalSort').value : 'bal-desc';
    const conFilter = document.getElementById('itemBalContractorFilter') ? document.getElementById('itemBalContractorFilter').value.toLowerCase().trim() : '';
    
    let filtered = data.contractors.filter(c => {
        if (onlyPositive && c.balanceQty <= 0) return false;
        if (conFilter && !c.contractor.toLowerCase().includes(conFilter) && !c.firm.toLowerCase().includes(conFilter)) return false;
        return true;
    });
    
    if (sortMode === 'bal-desc') filtered.sort((a, b) => b.balanceQty - a.balanceQty);
    else if (sortMode === 'cost-desc') filtered.sort((a, b) => b.balanceCost - a.balanceCost);
    else if (sortMode === 'name-asc') filtered.sort((a, b) => a.contractor.localeCompare(b.contractor));
    else if (sortMode === 'issue-desc') filtered.sort((a, b) => b.netIssue - a.netIssue);
    
    const liveBadge = document.getElementById('itemBalLiveBadge');
    if (liveBadge) {
        liveBadge.style.display = 'inline-flex';
        if (data.positiveBal > 0) {
            liveBadge.innerHTML = `⚡ Stock: <strong style="margin-left: 4px; color: var(--warning);">${formatNum(data.positiveBal)} ${data.uom || ''}</strong>`;
            liveBadge.title = `Positive stock value: ${formatCurrency(data.positiveBalCost)}; deficit: ${formatNum(data.deficitQty)} ${data.uom || ''}`;
        } else {
            liveBadge.innerHTML = `✓ Nil Bal (0 ${data.uom || ''})`;
            liveBadge.style.color = 'var(--success)';
        }
    }

    const tbody = document.querySelector('#itemBalTable tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    
    let sumFilteredBal = 0;
    let sumFilteredCost = 0;
    let sumFilteredIssued = 0;
    let sumFilteredCons = 0;
    let sumFilteredWip = 0;
    let sumFilteredTheft = 0;
    
    filtered.forEach((c, idx) => {
        sumFilteredBal += c.balanceQty;
        sumFilteredCost += c.balanceCost;
        sumFilteredIssued += c.netIssue;
        sumFilteredCons += c.consumption;
        sumFilteredWip += (c.wip || 0);
        sumFilteredTheft += (c.theft || 0);
        
        const pct = c.netIssue > 0 ? Math.min(100, Math.max(0, (c.consumption / c.netIssue) * 100)) : 0;
        
        let statusBadge = '';
        if (c.balanceQty > 0) {
            statusBadge = `<span class="badge badge-warning">⚠️ Holding Stock</span>`;
        } else if (c.balanceQty === 0) {
            statusBadge = `<span class="badge badge-success">✓ Fully Erected (Nil)</span>`;
        } else {
            statusBadge = `<span class="badge badge-danger">Excess Deficit</span>`;
        }
        
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong class="text-muted">${idx + 1}</strong></td>
            <td>
                <div>
                    <strong style="color: var(--text-primary); cursor: pointer;" onclick="jumpToContractor('', ${c.entryIndex})" title="Click to open full statement">
                        ${c.contractor}
                    </strong>
                    ${c.firm && c.firm !== c.contractor ? `<div style="font-size: 11px; color: var(--text-muted);">${c.firm}</div>` : ''}
                </div>
            </td>
            <td class="text-right">
                <span class="font-bold ${c.balanceQty > 0 ? 'text-warning' : (c.balanceQty < 0 ? 'text-danger' : 'text-success')}" style="font-size: 14px;">
                    ${formatNum(c.balanceQty)}
                </span>
                <span style="font-size: 11px; color: var(--text-muted); margin-left: 2px;">${data.uom || ''}</span>
            </td>
            <td class="text-right font-bold" style="color: ${c.balanceCost > 0 ? 'var(--text-primary)' : 'var(--text-muted)'};">
                ${formatCurrency(c.balanceCost)}
            </td>
            <td class="text-right">${formatNum(c.netIssue)}</td>
            <td class="text-right text-success">${formatNum(c.consumption)}</td>
            <td class="text-right text-info">${(c.wip || c.theft) ? `${formatNum(c.wip)} / ${formatNum(c.theft)}` : '-'}</td>
            <td class="text-center">
                <div style="font-size: 11px; font-weight: 600; color: var(--text-secondary);">${pct.toFixed(0)}%</div>
                <div class="progress-bar-container">
                    <div class="progress-bar-fill" style="width: ${pct}%;"></div>
                </div>
            </td>
            <td class="text-center">${statusBadge}</td>
            <td class="text-center hide-print">
                <button class="btn btn-secondary btn-xs" onclick="jumpToContractor('', ${c.entryIndex})" title="View Contractor Statement">
                    👁️ View Statement
                </button>
            </td>
        `;
        tbody.appendChild(tr);
    });
    
    document.getElementById('ibTableCount').textContent = filtered.length;
    document.getElementById('ibTableBalTotal').textContent = `${formatNum(sumFilteredBal)} ${data.uom || ''} (${formatCurrency(sumFilteredCost)})`;
    document.getElementById('itemBalTableTitle').textContent = `${data.desc} — Positive Stock: ${formatNum(data.positiveBal)} ${data.uom || ''}`;

    // Update tfoot totals
    const footBalQty = document.getElementById('ibFootBalQty');
    if (footBalQty) footBalQty.textContent = `${formatNum(sumFilteredBal)} ${data.uom || ''}`;
    const footBalCost = document.getElementById('ibFootBalCost');
    if (footBalCost) footBalCost.textContent = formatCurrency(sumFilteredCost);
    const footIssued = document.getElementById('ibFootIssued');
    if (footIssued) footIssued.textContent = formatNum(sumFilteredIssued);
    const footCons = document.getElementById('ibFootCons');
    if (footCons) footCons.textContent = formatNum(sumFilteredCons);
    const footWipTheft = document.getElementById('ibFootWipTheft');
    if (footWipTheft) footWipTheft.textContent = (sumFilteredWip || sumFilteredTheft) ? `${formatNum(sumFilteredWip)} / ${formatNum(sumFilteredTheft)}` : '-';
    const footErectedPct = document.getElementById('ibFootErectedPct');
    if (footErectedPct) footErectedPct.textContent = sumFilteredIssued > 0 ? `${((sumFilteredCons / sumFilteredIssued) * 100).toFixed(0)}%` : '0%';
    
    document.querySelectorAll('.item-bal-chip').forEach(chip => {
        if (chip.dataset.key === itemKey) chip.classList.add('active');
        else chip.classList.remove('active');
    });
}

function jumpToContractor(contractorName, entryIndex) {
    const sel = document.getElementById('contractorSelect');
    if (sel) {
        const entry = Number.isInteger(entryIndex) ? rawData.Contractors[entryIndex] : selectedContractorEntry(contractorName);
        sel.value = entry ? contractorEntryValue(entry) : '';
        localStorage.setItem('selectedContractor', sel.value);
    }
    const btn = document.querySelector('.tab-btn[data-tab="contractor"]');
    if (btn) btn.click();
}

function jumpToItemBalance(itemKey) {
    const btn = document.querySelector('.tab-btn[data-tab="item-balance"]');
    if (btn) {
        btn.click();
        setTimeout(() => {
            selectItemBalanceKey(itemKey);
        }, 50);
    }
}

// 3. MATERIAL RECONCILIATION VIEW
function renderMaterialView() {
    const tbody = document.querySelector('#materialTable tbody');
    tbody.innerHTML = '';
    
    if (!rawData) return;
    
    let totalNetIssue = 0;
    let totalCons = 0;
    let totalBal = 0;
    let totalBalCost = 0;
    
    const hasSelection = selectedMaterials.size > 0;
    
    const rows = [];
    rawData.Contractors.forEach(c => {
        c.Items.forEach(i => {
            const itemCode = (i.ItemCode || '').trim();
            const itemDesc = (i.ItemDescription || '').trim();
            
            // Multi-select filter: match selected items by code or description
            if (hasSelection) {
                const itemKey = materialKey(i);
                if (!selectedMaterials.has(itemKey)) return;
            }
            
            totalNetIssue += i.NetIssue;
            totalCons += i.Consumption;
            totalBal += i.BalanceQty;
            totalBalCost += positiveBalanceCost(i);
            
            rows.push({
                contractor: c.ContractorName,
                code: i.ItemCode || '-',
                desc: i.ItemDescription,
                uom: i.UOM || '-',
                rate: i.DebitRate,
                netIssue: i.NetIssue,
                consumption: i.Consumption,
                wip: i.WIP,
                theft: i.Theft,
                balanceQty: i.BalanceQty,
                balanceCost: i.BalanceCost
            });
        });
    });
    
    document.getElementById('mSumIssue').textContent = quantitySummary(rows, 'netIssue');
    document.getElementById('mSumCons').textContent = quantitySummary(rows, 'consumption');
    document.getElementById('mSumBal').textContent = quantitySummary(rows, 'balanceQty');
    document.getElementById('mSumCost').textContent = formatCurrency(totalBalCost);

    // Render paginated page
    const tabKey = 'material';
    const limit = paginationLimit;
    const totalPages = Math.ceil(rows.length / limit) || 1;
    if (pageState[tabKey] > totalPages) pageState[tabKey] = totalPages;
    if (pageState[tabKey] < 1) pageState[tabKey] = 1;

    const startIdx = (pageState[tabKey] - 1) * limit;
    const endIdx = startIdx + limit;
    const pageRows = rows.slice(startIdx, endIdx);

    pageRows.forEach(r => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${r.contractor}</strong></td>
            <td><code>${r.code}</code></td>
            <td>
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <span>${r.desc}</span>
                    <button class="btn btn-secondary btn-xs hide-print" onclick="jumpToItemBalance('${((r.code && r.code !== '-') ? r.code : r.desc).replace(/'/g, "\\'")}|${MasterAnalytics.normalizeUnit(r.uom)}')" title="Check all contractors holding this item">
                        ⚖️ Balance
                    </button>
                </div>
            </td>
            <td><span class="badge badge-info">${r.uom}</span></td>
            <td class="text-right">₹ ${formatNum(r.rate)}</td>
            <td class="text-right">${formatNum(r.netIssue)}</td>
            <td class="text-right text-success">${formatNum(r.consumption)}</td>
            <td class="text-right text-info">${formatNum(r.wip)}</td>
            <td class="text-right text-danger">${formatNum(r.theft)}</td>
            <td class="text-right font-bold ${r.balanceQty > 0 ? 'text-warning' : (r.balanceQty < 0 ? 'text-danger' : '')}">${formatNum(r.balanceQty)}</td>
            <td class="text-right font-bold">${formatCurrency(r.balanceCost)}</td>
        `;
        tbody.appendChild(tr);
    });

    updatePaginationUI(tabKey, pageState[tabKey], totalPages);
}

// 4. DEBIT RATE MASTER VIEW
function renderDebitView() {
    const search = document.getElementById('debitSearch').value.toLowerCase();
    const tbody = document.querySelector('#debitTable tbody');
    tbody.innerHTML = '';
    
    if (!rawData || !rawData.DebitRates) return;
    
    const rows = [];
    rawData.DebitRates.forEach(d => {
        if (search && !d.ItemCode.toLowerCase().includes(search) && !d.Description.toLowerCase().includes(search)) return;
        
        rows.push(d);
    });
    
    document.getElementById('debitCount').textContent = rows.length;

    // Render paginated page
    const tabKey = 'debit';
    const limit = paginationLimit;
    const totalPages = Math.ceil(rows.length / limit) || 1;
    if (pageState[tabKey] > totalPages) pageState[tabKey] = totalPages;
    if (pageState[tabKey] < 1) pageState[tabKey] = 1;

    const startIdx = (pageState[tabKey] - 1) * limit;
    const endIdx = startIdx + limit;
    const pageRows = rows.slice(startIdx, endIdx);

    pageRows.forEach(r => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><code>${r.ItemCode}</code></td>
            <td><strong>${r.Description}</strong></td>
            <td><span class="badge badge-info">${r.Unit}</span></td>
            <td class="text-right font-bold text-success">₹ ${formatNum(r.DebitRate)}</td>
        `;
        tbody.appendChild(tr);
    });

    updatePaginationUI(tabKey, pageState[tabKey], totalPages);
}

// 5. ALERTS & DISCREPANCY CENTER
function renderAlertsView() {
    const search = document.getElementById('alertSearch').value.toLowerCase();
    const alertType = document.getElementById('alertTypeSelect').value;
    const tbody = document.querySelector('#alertsTable tbody');
    tbody.innerHTML = '';
    
    if (!rawData) return;
    
    let totalRiskVal = 0;
    const rows = [];
    
    rawData.Contractors.forEach(c => {
        c.Items.forEach(i => {
            if (i.BalanceQty === 0) return; // skip balanced items
            
            if (alertType === 'holding' && i.BalanceQty <= 0) return;
            if (alertType === 'excess' && i.BalanceQty >= 0) return;
            
            if (search && !c.ContractorName.toLowerCase().includes(search) &&
                !i.ItemDescription.toLowerCase().includes(search)) return;
                
            totalRiskVal += Math.abs(i.BalanceCost);
            
            const isHolding = i.BalanceQty > 0;
            const badge = isHolding 
                ? '<span class="badge badge-warning">Unused Material Stock</span>' 
                : '<span class="badge badge-danger">Excess Consumption Deficit</span>';
                
            rows.push({
                contractor: c.ContractorName,
                code: i.ItemCode || '-',
                desc: i.ItemDescription,
                netIssue: i.NetIssue,
                consumption: i.Consumption,
                wip: i.WIP,
                theft: i.Theft,
                balanceQty: i.BalanceQty,
                uom: i.UOM,
                balanceCost: i.BalanceCost,
                badgeHtml: badge,
                isHolding: isHolding
            });
        });
    });
    
    document.getElementById('alertTotalCount').textContent = rows.length;
    document.getElementById('alertTotalCost').textContent = formatCurrency(totalRiskVal);

    // Render paginated page
    const tabKey = 'alerts';
    const limit = paginationLimit;
    const totalPages = Math.ceil(rows.length / limit) || 1;
    if (pageState[tabKey] > totalPages) pageState[tabKey] = totalPages;
    if (pageState[tabKey] < 1) pageState[tabKey] = 1;

    const startIdx = (pageState[tabKey] - 1) * limit;
    const endIdx = startIdx + limit;
    const pageRows = rows.slice(startIdx, endIdx);

    pageRows.forEach(r => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${r.contractor}</strong></td>
            <td><code>${r.code}</code></td>
            <td>${r.desc}</td>
            <td class="text-right">${formatNum(r.netIssue)}</td>
            <td class="text-right">${formatNum(r.consumption)}</td>
            <td class="text-right text-info">${formatNum(r.wip)}</td>
            <td class="text-right text-danger">${formatNum(r.theft)}</td>
            <td class="text-right font-bold ${r.isHolding ? 'text-warning' : 'text-danger'}">${formatNum(r.balanceQty)} ${r.uom}</td>
            <td class="text-right font-bold">${formatCurrency(r.balanceCost)}</td>
            <td class="text-center">${r.badgeHtml}</td>
        `;
        tbody.appendChild(tr);
    });

    updatePaginationUI(tabKey, pageState[tabKey], totalPages);
}

// Global Filters Event Handlers
function setupFilters() {
    document.getElementById('contractorSelect').addEventListener('change', (e) => {
        pageState.contractor = 1;
        localStorage.setItem('selectedContractor', e.target.value);
        renderContractorView();
    });
    document.getElementById('contractorSearch').addEventListener('input', () => {
        pageState.contractor = 1;
        renderContractorView();
    });
    
    // Material multi-select events are handled in setupMultiSelect()
    
    document.getElementById('debitSearch').addEventListener('input', () => {
        pageState.debit = 1;
        renderDebitView();
    });
    
    document.getElementById('alertSearch').addEventListener('input', () => {
        pageState.alerts = 1;
        renderAlertsView();
    });
    document.getElementById('alertTypeSelect').addEventListener('change', () => {
        pageState.alerts = 1;
        renderAlertsView();
    });

    // Item Balance Finder filter events
    const ibSelect = document.getElementById('itemBalSelect');
    if (ibSelect) {
        ibSelect.addEventListener('change', (e) => {
            renderItemBalanceView(e.target.value);
        });
    }
    const ibSearch = document.getElementById('itemBalSearchInput');
    if (ibSearch) {
        ibSearch.addEventListener('input', (e) => {
            populateItemBalanceDropdown(e.target.value);
        });
    }
    const ibOnlyPos = document.getElementById('itemBalOnlyPositive');
    if (ibOnlyPos) {
        ibOnlyPos.addEventListener('change', () => {
            renderItemBalanceView();
        });
    }
    const ibSort = document.getElementById('itemBalSort');
    if (ibSort) {
        ibSort.addEventListener('change', () => {
            renderItemBalanceView();
        });
    }
    const ibConFilter = document.getElementById('itemBalContractorFilter');
    if (ibConFilter) {
        ibConFilter.addEventListener('input', () => {
            renderItemBalanceView();
        });
    }

    // Initialize pagination handlers
    setupPaginationEvents('contractor', renderContractorView);
    setupPaginationEvents('material', renderMaterialView);
    setupPaginationEvents('debit', renderDebitView);
    setupPaginationEvents('alerts', renderAlertsView);
}

// Robust file download helper - works on both file:// and http://
function downloadFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }, 200);
}

// Export to CSV Function
function exportActiveViewCSV() { return exportActiveViewExcel('csv'); }

// Export to Excel (XLSX)
// Export Missing Rates (Debit Rate = 0)
function exportMissingRates() {
    if (!rawData || !rawData.Contractors) {
        alert("No data available to export.");
        return;
    }

    const missingItemsMap = new Map();

    rawData.Contractors.forEach(c => {
        c.Items.forEach(i => {
            if (i.DebitRate === 0) {
                // Use ItemCode as key if available, else ItemDescription
                const key = (i.ItemCode || '') + '_' + (i.ItemDescription || '').toLowerCase();
                if (!missingItemsMap.has(key)) {
                    missingItemsMap.set(key, {
                        'Item Code': i.ItemCode,
                        'Item Description': i.ItemDescription,
                        'UOM': i.UOM,
                        'Found In Contractor': c.ContractorName
                    });
                }
            }
        });
    });

    const missingItems = Array.from(missingItemsMap.values());

    if (missingItems.length === 0) {
        alert("Great! All items have a valid Debit Rate assigned.");
        return;
    }

    // Convert to CSV
    const headers = ['Item Code', 'Item Description', 'UOM', 'Found In Contractor'];
    let csvContent = headers.join(',') + '\n';

    missingItems.forEach(item => {
        const row = [
            sanitizeCsvValue(item['Item Code']),
            sanitizeCsvValue(item['Item Description']),
            sanitizeCsvValue(item['UOM']),
            sanitizeCsvValue(item['Found In Contractor'])
        ];
        csvContent += row.join(',') + '\n';
    });

    // Download CSV
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Missing_Debit_Rates_${new Date().toLocaleDateString('en-GB').replace(/\//g, '-')}.csv`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// Export to Excel
async function exportActiveViewExcel(format = 'xlsx') {
    let filename = '';
    let sheetName = 'Reconciliation';
    let dataToExport = [];
    
    if (!rawData) {
        alert('No data available. Please upload the Excel file first.');
        return;
    }

    if (currentTab === 'contractor') { 
        filename = 'Contractor_Material_Reconciliation.xlsx';
        const search = document.getElementById('contractorSearch') ? document.getElementById('contractorSearch').value.toLowerCase() : '';
        const selected = document.getElementById('contractorSelect') ? document.getElementById('contractorSelect').value : '';
        
        rawData.Contractors.forEach(c => {
            if (selected && c !== selectedContractorEntry(selected)) return;
            c.Items.forEach(i => {
                if (search && !c.ContractorName.toLowerCase().includes(search) && !i.ItemDescription.toLowerCase().includes(search) && !i.ItemCode.toLowerCase().includes(search)) return;
                dataToExport.push({
                    'Contractor': c.ContractorName,
                    'Item Code': i.ItemCode || '-',
                    'Material Description': i.ItemDescription,
                    'UOM': i.UOM || '-',
                    'Debit Rate': i.DebitRate,
                    'Issued Qty': i.IssuedQty,
                    'MRN Qty': i.MRNQty,
                    'Net Issue': i.NetIssue,
                    'Consumption (Erected)': i.Consumption,
                    'WIP': i.WIP,
                    'Theft': i.Theft,
                    'Balance Qty': i.BalanceQty,
                    'Balance Cost': i.BalanceCost
                });
            });
        });
    }
    else if (currentTab === 'item-balance') {
        const itemKey = document.getElementById('itemBalSelect') ? document.getElementById('itemBalSelect').value : '';
        const itemInfo = getItemBalanceData(itemKey);
        filename = (itemInfo && itemInfo.desc ? itemInfo.desc.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 30) : 'Item') + '_Contractor_Balances.xlsx';
        sheetName = 'Contractor Balances';
        
        if (itemInfo && itemInfo.contractors) {
            const onlyPos = document.getElementById('itemBalOnlyPositive') ? document.getElementById('itemBalOnlyPositive').checked : true;
            const conFilter = document.getElementById('itemBalContractorFilter') ? document.getElementById('itemBalContractorFilter').value.toLowerCase().trim() : '';
            
            itemInfo.contractors.forEach((c, idx) => {
                if (onlyPos && c.balanceQty <= 0) return;
                if (conFilter && !c.contractor.toLowerCase().includes(conFilter) && !c.firm.toLowerCase().includes(conFilter)) return;
                dataToExport.push({
                    '#': idx + 1,
                    'Contractor Name': c.contractor,
                    'Firm Name': c.firm || '-',
                    'Status': c.activeStatus || '-',
                    'Item Code': itemInfo.code || '-',
                    'Material Description': itemInfo.desc,
                    'UOM': itemInfo.uom || '-',
                    'Debit Rate': c.rate,
                    'Balance Stock (Qty)': c.balanceQty,
                    'Balance Cost (₹)': c.balanceCost,
                    'Net Issued': c.netIssue,
                    'Consumption (Erected)': c.consumption,
                    'WIP': c.wip,
                    'Theft': c.theft,
                    '% Erected': c.netIssue > 0 ? ((c.consumption / c.netIssue) * 100).toFixed(1) + '%' : '0%'
                });
            });
        }
    }
    else if (currentTab === 'material') { 
        filename = 'Material_wise_Reconciliation.xlsx';
        const hasSelection = typeof selectedMaterials !== 'undefined' && selectedMaterials.size > 0;
        
        rawData.Contractors.forEach(c => {
            c.Items.forEach(i => {
                const itemCode = (i.ItemCode || '').trim();
                const itemDesc = (i.ItemDescription || '').trim();
                if (hasSelection) {
                    const itemKey = materialKey(i);
                    if (!selectedMaterials.has(itemKey)) return;
                }
                dataToExport.push({
                    'Contractor Name': c.ContractorName,
                    'Item Code': i.ItemCode || '-',
                    'Material Description': i.ItemDescription,
                    'UOM': i.UOM || '-',
                    'Debit Rate': i.DebitRate,
                    'Net Issue Qty': i.NetIssue,
                    'Consumption': i.Consumption,
                    'WIP': i.WIP,
                    'Theft': i.Theft,
                    'Balance Stock': i.BalanceQty,
                    'Balance Cost': i.BalanceCost
                });
            });
        });
    }
    else if (currentTab === 'debit') { 
        filename = 'Master_Debit_Rates.xlsx';
        const search = document.getElementById('debitSearch') ? document.getElementById('debitSearch').value.toLowerCase() : '';
        rawData.DebitRates.forEach(d => {
            if (search && !d.ItemCode.toLowerCase().includes(search) && !d.Description.toLowerCase().includes(search)) return;
            dataToExport.push({
                'Item Code': d.ItemCode,
                'Material Description': d.Description,
                'UOM': d.Unit,
                'Debit Rate (₹)': d.DebitRate
            });
        });
    }
    else if (currentTab === 'alerts') { 
        filename = 'Material_Discrepancies_Alerts.xlsx';
        const search = document.getElementById('alertSearch') ? document.getElementById('alertSearch').value.toLowerCase() : '';
        const alertType = document.getElementById('alertTypeSelect') ? document.getElementById('alertTypeSelect').value : 'all';
        
        rawData.Contractors.forEach(c => {
            c.Items.forEach(i => {
                if (i.BalanceQty === 0) return;
                if (alertType === 'holding' && i.BalanceQty <= 0) return;
                if (alertType === 'excess' && i.BalanceQty >= 0) return;
                if (search && !c.ContractorName.toLowerCase().includes(search) && !i.ItemDescription.toLowerCase().includes(search)) return;
                
                dataToExport.push({
                    'Contractor Name': c.ContractorName,
                    'Item Code': i.ItemCode || '-',
                    'Material Description': i.ItemDescription,
                    'Net Issued': i.NetIssue,
                    'Erected': i.Consumption,
                    'WIP': i.WIP,
                    'Theft': i.Theft,
                    'Variance Qty': i.BalanceQty,
                    'UOM': i.UOM || '-',
                    'Financial Risk': i.BalanceCost,
                    'Alert Classification': i.BalanceQty > 0 ? 'Unused Stock Held' : 'Excess Consumption Deficit'
                });
            });
        });
    }
    else { alert('Please select a valid tab to export.'); return; }
    
    if (format === 'csv') {
        if (!dataToExport.length) { alert('No data to export with the current filters!'); return; }
        const keys = Object.keys(dataToExport[0]);
        const lines = [keys, ...dataToExport.map(row => keys.map(key => row[key]))];
        const csv = lines.map(row => row.map(sanitizeCsvValue).join(',')).join('\r\n');
        downloadFile(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }), filename.replace(/\.xlsx$/, '.csv'));
        return;
    }
    if (typeof ExcelJS === 'undefined') {
        alert('ExcelJS library not loaded! Internet connection check karo aur page refresh karo.');
        return;
    }
    
    if (dataToExport.length === 0) {
        alert('No data to export with the current filters!');
        return;
    }
    
    try {
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Material Reconciliation Portal';
        workbook.created = new Date();
        
        const ws = workbook.addWorksheet(sheetName, {
            pageSetup: { 
                paperSize: 9, // A4
                orientation: 'landscape', 
                fitToPage: true, 
                fitToWidth: 1, 
                fitToHeight: 0, // 0 = as many pages tall as needed
                margins: {
                    left: 0.25, right: 0.25,
                    top: 0.75, bottom: 0.75,
                    header: 0.3, footer: 0.3
                },
                printTitlesRow: '1:1' // Repeat header row on every printed page
            },
            views: [
                // Freeze the top row (headers)
                { state: 'frozen', xSplit: 0, ySplit: 1, topLeftCell: 'A2', activeCell: 'A2' }
            ]
        });
        
        // Setup columns dynamically
        const keys = Object.keys(dataToExport[0]);
        ws.columns = keys.map(k => {
            let width = Math.max(k.length + 5, 15);
            if (k.toLowerCase().includes('description')) width = 45;
            if (k.toLowerCase().includes('contractor')) width = 35;
            return { header: k, key: k, width: width };
        });
        
        // Add data rows
        ws.addRows(dataToExport);
        
        // Style Header Row (Row 1)
        const headerRow = ws.getRow(1);
        headerRow.eachCell((cell) => {
            cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; // White text
            cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FF1E3A8A' } // Dark blue header background (#1e3a8a)
            };
            cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' }
            };
        });
        headerRow.height = 30; // Slightly taller header
        
        // Style Data Rows
        ws.eachRow((row, rowNumber) => {
            if (rowNumber === 1) return; // Skip header
            
            row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
                // Add soft borders to all cells
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FFDDDDDD' } },
                    left: { style: 'thin', color: { argb: 'FFDDDDDD' } },
                    bottom: { style: 'thin', color: { argb: 'FFDDDDDD' } },
                    right: { style: 'thin', color: { argb: 'FFDDDDDD' } }
                };
                
                // Align numbers to right, text to left
                if (typeof cell.value === 'number') {
                    cell.alignment = { vertical: 'middle', horizontal: 'right' };
                    // Apply Number / Currency Formatting
                    const headerText = keys[colNumber - 1].toLowerCase();
                    if (headerText.includes('rate') || headerText.includes('cost') || headerText.includes('risk') || headerText.includes('₹')) {
                        cell.numFmt = '₹ #,##0.00';
                    } else if (headerText.includes('qty') || headerText.includes('issue') || headerText.includes('balance') || headerText.includes('erected')) {
                        cell.numFmt = '#,##0.00';
                    }
                } else {
                    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
                }
            });
        });
        
        // Write out file and trigger download
        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        downloadFile(blob, filename);
        
    } catch (err) {
        console.error('Excel export error:', err);
        alert('Excel export failed: ' + err.message);
    }
}

// Pagination setup helper
function setupPaginationEvents(tabKey, renderFunc) {
    const container = document.getElementById(`pagination-${tabKey}`);
    if (!container) return;

    const prevBtn = container.querySelector('.prev-btn');
    const nextBtn = container.querySelector('.next-btn');

    prevBtn.addEventListener('click', () => {
        if (pageState[tabKey] > 1) {
            pageState[tabKey]--;
            renderFunc();
        }
    });

    nextBtn.addEventListener('click', () => {
        pageState[tabKey]++;
        renderFunc();
    });
}

// Pagination UI update helper
function updatePaginationUI(tabKey, currentPage, totalPages) {
    const container = document.getElementById(`pagination-${tabKey}`);
    if (!container) return;

    const prevBtn = container.querySelector('.prev-btn');
    const nextBtn = container.querySelector('.next-btn');
    const info = container.querySelector('.page-info');

    info.textContent = `Page ${currentPage} of ${totalPages}`;
    prevBtn.disabled = (currentPage === 1);
    nextBtn.disabled = (currentPage === totalPages);
}

// --- EXCEL UPLOAD HANDLING ---
function showReconUploadBanner(title, detail, pct, state) {
    let box = document.getElementById('reconUploadStatusBanner');
    if (!box) {
        box = document.createElement('div');
        box.id = 'reconUploadStatusBanner';
        box.style.cssText = 'position:fixed;top:14px;right:16px;z-index:99999;width:min(380px,92vw);padding:12px 14px;border-radius:10px;background:#0f172a;color:#f8fafc;border:1px solid #334155;box-shadow:0 12px 28px rgba(0,0,0,0.35);font-family:inherit;';
        document.body.appendChild(box);
    }
    const barColor = state === 'error' ? '#ef4444' : (state === 'success' ? '#10b981' : '#3b82f6');
    const borderColor = state === 'error' ? '#ef4444' : (state === 'success' ? '#10b981' : '#3b82f6');
    box.style.borderColor = borderColor;
    box.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">' +
            '<strong style="font-size:0.86rem;">' + title + '</strong>' +
            '<div style="display:flex;align-items:center;gap:8px;">' +
                '<span style="font-size:0.78rem;font-weight:700;color:' + barColor + ';">' + Math.round(pct) + '%</span>' +
                (state === 'success' || state === 'error' ? '<button type="button" onclick="this.closest(\'#reconUploadStatusBanner\').remove()" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-size:0.9rem;padding:0 2px;">✕</button>' : '') +
            '</div>' +
        '</div>' +
        '<div style="font-size:0.75rem;color:#cbd5e1;margin-bottom:7px;">' + detail + '</div>' +
        '<div style="height:5px;background:#1e293b;border-radius:999px;overflow:hidden;">' +
            '<div style="height:100%;width:' + Math.max(0, Math.min(100, pct)) + '%;background:' + barColor + ';transition:width 0.2s ease;"></div>' +
        '</div>';
}

function handleExcelUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    // Reset file input IMMEDIATELY so same file can be re-uploaded
    const fileInput = event.target;
    
    // Show processing UI
    const btn = document.getElementById('uploadExcelBtn');
    const origBtnHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.title = 'Processing Excel...';
        btn.style.background = '#f59e0b';
        btn.style.borderColor = '#f59e0b';
    }
    showReconUploadBanner('⏳ Reading Excel File...', file.name, 10, 'working');

    const reader = new FileReader();
    reader.onload = function(e) {
        // Use setTimeout to allow the browser to render the "Processing..." state
        setTimeout(async () => {
            try {
                const data = new Uint8Array(e.target.result);
                const wb = XLSX.read(data, { type: 'array', cellFormula: false, cellHTML: false, cellStyles: false, cellNF: false });
                showReconUploadBanner('📊 Parsing Sheets...', `${wb.SheetNames.length} sheets found`, 20, 'working');
                
                const parsedData = {
                    ExtractedAt: new Date().toISOString(),
                    ContractorCount: 0,
                    DebitRates: [],
                    Contractors: []
                };
                
                // 1. Parse Debit Rates
                if (wb.Sheets['Debit Rate']) {
                    const drSheet = XLSX.utils.sheet_to_json(wb.Sheets['Debit Rate'], {header: 1});
                    let headerRow = 0;
                    let hmap = { code: 1, desc: 2, unit: 3, rate: 4 };
                    for (let r=0; r<5; r++) {
                        if (!drSheet[r]) continue;
                        const h = drSheet[r].map(x => String(x||'').toLowerCase().replace(/\s+/g, ' ').trim());
                        if (h.some(x => x && (x.includes('item code') || x.includes('description')))) {
                            headerRow = r;
                            const findC = (keys) => {
                                for (const k of keys) {
                                    let idx = h.findIndex(x => x && x.includes(k));
                                    if (idx !== -1) return idx;
                                }
                                return -1;
                            };
                            let iCode = findC(['item code']);
                            if(iCode !== -1) hmap.code = iCode;
                            let iDesc = findC(['description', 'material']);
                            if(iDesc !== -1) hmap.desc = iDesc;
                            let iUnit = findC(['unit', 'uom']);
                            if(iUnit !== -1) hmap.unit = iUnit;
                            let iRate = findC(['debit rate', 'rate']);
                            if(iRate !== -1) hmap.rate = iRate;
                            break;
                        }
                    }
                    for (let i = headerRow + 1; i < drSheet.length; i++) {
                        const row = drSheet[i];
                        if (row && row[hmap.code]) {
                            parsedData.DebitRates.push({
                                ItemCode: String(row[hmap.code]),
                                Description: row[hmap.desc] || '',
                                Unit: row[hmap.unit] || '',
                                DebitRate: parseFloat(row[hmap.rate]) || 0
                            });
                        }
                    }
                }
                
                // 2. Parse Contractors
                const excludeSheets = [
                    'debit rate', 'gadchiroli t-10__1458', 'non working 30.06.2026', 
                    'bill summary', 'sheet1', 'contractor bill details'
                ];
                
                const contractorSheets = wb.SheetNames.filter(s => {
                    const sLower = s.trim().toLowerCase();
                    // Skip if in exclude list OR if it's a blank/empty sheet name
                    return sLower && !excludeSheets.includes(sLower);
                });
                
                // --- Extract Master Firm Names and Details ---
                const masterFirmNames = [];
                const masterFirmDetails = {};
                if (wb.Sheets['Gadchiroli T-10__1458']) {
                    const gadSheet = XLSX.utils.sheet_to_json(wb.Sheets['Gadchiroli T-10__1458'], {header: 1});
                    let headerRow = 0;
                    let hmap = { name: -1, owner: 5, contact: 6, addr: 7, pan: 8, aadhar: 9, gst: 10, lic: 11, pf: 12, wo: 15, proj: 23, sup: 24 };
                    
                    for (let r=0; r<5; r++) {
                        if (!gadSheet[r]) continue;
                        const h = gadSheet[r].map(x => String(x||'').toLowerCase().replace(/\s+/g, ' ').trim());
                        const nameIdx = h.findIndex(x => x && typeof x === 'string' && (x.includes('name of firm') || x.includes('contractor name')));
                        
                        if (nameIdx !== -1) {
                            headerRow = r;
                            hmap.name = nameIdx;
                            const findC = (keys) => {
                                for (const k of keys) {
                                    let idx = h.findIndex(x => x && x.includes(k));
                                    if (idx !== -1) return idx;
                                }
                                return -1;
                            };
                            
                            let iOwner = findC(['owner']); if(iOwner!==-1) hmap.owner = iOwner;
                            let iCont = findC(['contact', 'mobile', 'phone']); if(iCont!==-1) hmap.contact = iCont;
                            let iAddr = findC(['address']); if(iAddr!==-1) hmap.addr = iAddr;
                            let iPan = findC(['pan']); if(iPan!==-1) hmap.pan = iPan;
                            let iAadhar = findC(['aadhar', 'adhar']); if(iAadhar!==-1) hmap.aadhar = iAadhar;
                            let iGst = findC(['gst']); if(iGst!==-1) hmap.gst = iGst;
                            let iLic = findC(['licence', 'license']); if(iLic!==-1) hmap.lic = iLic;
                            let iPf = findC(['pf reg']); if(iPf!==-1) hmap.pf = iPf;
                            let iWo = findC(['wo no', 'work order']); if(iWo!==-1) hmap.wo = iWo;
                            let iProj = findC(['project incharge', 'incharge']); if(iProj!==-1) hmap.proj = iProj;
                            let iSup = findC(['supervisor']); if(iSup!==-1) hmap.sup = iSup;
                            break;
                        }
                    }
                    
                    if (hmap.name !== -1) {
                        for (let i = headerRow + 1; i < gadSheet.length; i++) {
                            const row = gadSheet[i];
                            if (row && row[hmap.name]) {
                                const firmName = String(row[hmap.name]).trim();
                                masterFirmNames.push(firmName);
                                masterFirmDetails[firmName] = {
                                    OwnerName: String(row[hmap.owner] || ''),
                                    ContactNumbers: String(row[hmap.contact] || ''),
                                    Address: String(row[hmap.addr] || ''),
                                    PAN: String(row[hmap.pan] || ''),
                                    Aadhar: String(row[hmap.aadhar] || ''),
                                    GST: String(row[hmap.gst] || ''),
                                    LicenceNo: String(row[hmap.lic] || ''),
                                    PFRegNo: String(row[hmap.pf] || ''),
                                    WONo: String(row[hmap.wo] || ''),
                                    ProjectIncharge: String(row[hmap.proj] || ''),
                                    Supervisor: String(row[hmap.sup] || '')
                                };
                            }
                        }
                    }
                }
                
                function getOfficialName(rawName) {
                    if (!rawName) return rawName;
                    const sn = String(rawName).toLowerCase().replace(/[^a-z0-9]/g, '');
                    // 1. Exact match (ignoring case/spaces)
                    for (const m of masterFirmNames) {
                        if (m.toLowerCase().replace(/[^a-z0-9]/g, '') === sn) return m;
                    }
                    // 2. Partial match
                    for (const m of masterFirmNames) {
                        if (m.toLowerCase().replace(/[^a-z0-9]/g, '').includes(sn)) return m;
                    }
                    for (const m of masterFirmNames) {
                        if (sn.includes(m.toLowerCase().replace(/[^a-z0-9]/g, ''))) return m;
                    }
                    return rawName; // fallback
                }
                
                let missingColumnsContractors = [];
                
                const billDetails = {};
                if (wb.Sheets['Contractor bill Details']) {
                    const billSheet = XLSX.utils.sheet_to_json(wb.Sheets['Contractor bill Details'], {header: 1});
                    let headerRow = 1;
                    let hmap = { cname: 3, woval: 9, workcomp: 11, payable: 20, ret15: 13, ret10: 14, ret5: 15, remarks: 21 };
                    
                    for (let r=0; r<5; r++) {
                        if (!billSheet[r]) continue;
                        const h = billSheet[r].map(x => String(x||'').toLowerCase().replace(/\s+/g, ' ').trim());
                        const nameIdx = h.findIndex(x => x && typeof x === 'string' && (x.includes('name of contractor') || x.includes('contractor name')));
                        if (nameIdx !== -1) {
                            headerRow = r;
                            hmap.cname = nameIdx;
                            const findC = (keys) => {
                                for (const k of keys) {
                                    let idx = h.findIndex(x => x && x.includes(k));
                                    if (idx !== -1) return idx;
                                }
                                return -1;
                            };
                            let iWo = findC(['amount 100%', 'w.o.value', 'wo value', 'order value']); if(iWo!==-1) hmap.woval = iWo;
                            let iWc = findC(['amount 10%', 'value of work completed', 'work completed']); if(iWc!==-1) hmap.workcomp = iWc;
                            let iPay = findC(['payable amount', 'total payable']); if(iPay!==-1) hmap.payable = iPay;
                            let iR15 = findC(['retention 15%', 'retention 15']); if(iR15!==-1) hmap.ret15 = iR15;
                            let iR10 = findC(['retention 10%', 'retention 10']); if(iR10!==-1) hmap.ret10 = iR10;
                            let iR5 = findC(['retention 5%', 'retention 5']); if(iR5!==-1) hmap.ret5 = iR5;
                            let iRem = findC(['remark', 'remarks']); if(iRem!==-1) hmap.remarks = iRem;
                            break;
                        }
                    }
                    
                    for (let i = headerRow + 1; i < billSheet.length; i++) {
                        const row = billSheet[i];
                        if (row && row[hmap.cname]) {
                            const cNameRaw = String(row[hmap.cname]).trim();
                            const officialName = getOfficialName(cNameRaw);
                            billDetails[officialName] = {
                                WOValue: parseFloat(row[hmap.woval]) || 0,
                                ValueWorkCompleted: parseFloat(row[hmap.workcomp]) || 0,
                                TotalPayableAmount: parseFloat(row[hmap.payable]) || 0,
                                Retention15: parseFloat(row[hmap.ret15]) || 0,
                                Retention10: parseFloat(row[hmap.ret10]) || 0,
                                Retention5: parseFloat(row[hmap.ret5]) || 0,
                                Remarks: row[hmap.remarks] || ''
                            };
                        }
                    }
                }

                // Helper to safely parse numeric quantities from Excel cell (handles commas, numbers, whitespace)
                const parseQty = (val) => {
                    if (val === null || val === undefined || val === '') return 0;
                    if (typeof val === 'number') return isNaN(val) ? 0 : val;
                    const clean = String(val).replace(/,/g, '').trim();
                    const num = parseFloat(clean);
                    return isNaN(num) ? 0 : num;
                };

                const cleanHeaderStr = (val) => {
                    if (val === null || val === undefined) return '';
                    return String(val)
                        .replace(/[\r\n\t_]+/g, ' ')
                        .replace(/[^\w\s.%-]/g, ' ')
                        .replace(/\s+/g, ' ')
                        .trim()
                        .toLowerCase();
                };

                let parsedSheetIdx = 0;
                for (const cNameRaw of contractorSheets) {
                    parsedSheetIdx++;
                    if (parsedSheetIdx % 5 === 1 || parsedSheetIdx === contractorSheets.length) {
                        const pct = 20 + Math.round((parsedSheetIdx / Math.max(1, contractorSheets.length)) * 55);
                        showReconUploadBanner('📊 Parsing Contractors...', `${parsedSheetIdx} / ${contractorSheets.length}: ${cNameRaw}`, pct, 'working');
                        await new Promise(r => setTimeout(r, 0));
                    }
                    const officialName = getOfficialName(cNameRaw);
                    const cSheet = XLSX.utils.sheet_to_json(wb.Sheets[cNameRaw], {header: 1, defval: ""});
                    
                    // Dynamic Header & Column Detection for image headings:
                    // 1. ISSUED QTY
                    // 2. MRN QTY
                    // 3. NET ISSUED
                    // 4. TOTAL Consumptio (TOTAL Consumption)
                    // 5. WIP
                    // 6. Total Balance
                    // Plus core item identifiers: Item Code, Item Description, UOM
                    
                    let colMap = {
                        itemCode: -1,
                        itemDesc: -1,
                        uom: -1,
                        issue: -1,
                        mrn: -1,
                        netIssue: -1,
                        consumption: -1,
                        wip: -1,
                        theft: -1,
                        balance: -1
                    };
                    let startRow = 1;
                    let bestScore = -1;
                    let bestColMap = null;
                    let bestStartRow = 1;

                    // Matchers for each column given a normalized string
                    const matchers = {
                        issue: (h) => {
                            if (!h) return 0;
                            if (h === 'issued qty' || h === 'issue qty' || h === 'issued quantity' || h === 'qty issued' || h === 'quantity issued' || h === 'issued nos') return 10;
                            if (['net', 'amount', 'rate', 'cost', 'value', 'rs', 'inr'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('issued qty') || h.includes('issue qty')) return 9;
                            if (h.startsWith('issued') || h.startsWith('issue') || h === 'issued') return 6;
                            return 0;
                        },
                        mrn: (h) => {
                            if (!h) return 0;
                            if (h === 'mrn qty' || h === 'mrn quantity' || h === 'qty mrn' || h === 'mrn nos' || h === 'mrn') return 10;
                            if (['amount', 'rate', 'cost', 'value'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('mrn qty') || h.includes('mrn nos')) return 9;
                            if (h.includes('mrn') || h.includes('m r n')) return 7;
                            return 0;
                        },
                        netIssue: (h) => {
                            if (!h) return 0;
                            if (h === 'net issued' || h === 'net issue' || h === 'net issued qty' || h === 'net issue qty' || h === 'net qty issued' || h === 'net quantity') return 10;
                            if (['amount', 'rate', 'cost', 'value'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('net issued') || h.includes('net issue')) return 9;
                            if (h.includes('net') && (h.includes('issue') || h.includes('issued'))) return 7;
                            return 0;
                        },
                        consumption: (h) => {
                            if (!h) return 0;
                            // Exact matches including 'total consumptio' from image
                            if (h === 'total consumptio' || h === 'total consumption' || h === 'total consumtion' || h === 'total cosumption') return 10;
                            if (['amount', 'rate', 'cost', 'value', 'percent', '%'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('total consumptio') || h.includes('total consumption') || h.includes('total consumtion')) return 9;
                            if (h.includes('total') && (h.includes('consum') || h.includes('cosum') || h.includes('erect'))) return 8;
                            if (h === 'consumption' || h === 'consumtion' || h === 'consumed qty' || h === 'total erected' || h === 'erected qty') return 7;
                            if (h.includes('consumption') || h.includes('consumtion') || h.includes('erected')) return 5;
                            return 0;
                        },
                        wip: (h) => {
                            if (!h) return 0;
                            if (h === 'wip' || h === 'w i p' || h === 'wip qty' || h === 'work in progress') return 10;
                            if (['amount', 'rate', 'cost', 'value'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('wip') || h.includes('w i p') || h.includes('work in progress')) return 8;
                            return 0;
                        },
                        balance: (h) => {
                            if (!h) return 0;
                            // Exact matches including 'total balance' from image
                            if (h === 'total balance' || h === 'total bal' || h === 'total balance qty' || h === 'total bal qty') return 10;
                            if (['amount', 'rate', 'cost', 'value', 'debit'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('total balance') || h.includes('total bal')) return 9;
                            if (h === 'balance qty' || h === 'balance quantity' || h === 'balance stock' || h === 'balance material' || h === 'bal qty') return 8;
                            if (h.includes('balance') || h.includes('bal qty')) return 6;
                            return 0;
                        },
                        theft: (h) => {
                            if (!h) return 0;
                            if (h === 'theft' || h === 'thef' || h === 'stolen' || h === 'theft material') return 10;
                            if (['amount', 'rate', 'cost', 'value'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('theft') || h.includes('thef')) return 7;
                            return 0;
                        },
                        itemCode: (h) => {
                            if (!h) return 0;
                            if (h === 'item code' || h === 'itemcode' || h === 'material code' || h === 'mat code' || h === 'sap code' || h === 'mat no' || h === 'item no' || h === 'item no.') return 10;
                            if (['desc', 'description', 'name'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('item code') || h.includes('material code') || h.includes('sap code') || h.includes('mat code')) return 9;
                            if (h === 'code') return 6;
                            return 0;
                        },
                        itemDesc: (h) => {
                            if (!h) return 0;
                            if (h === 'item description' || h === 'material description' || h === 'description of material' || h === 'item desc' || h === 'material desc' || h === 'description' || h === 'material' || h === 'items' || h === 'particulars') return 10;
                            if (['code', 'rate', 'uom', 'unit', 'cost', 'amount', 'val'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('description') || h.includes('material desc') || h.includes('item desc')) return 8;
                            if (h.includes('material') || h.includes('item name')) return 6;
                            return 0;
                        },
                        uom: (h) => {
                            if (!h) return 0;
                            if (h === 'uom' || h === 'unit' || h === 'unit of measurement' || h === 'u o m' || h === 'u.o.m') return 10;
                            if (['rate', 'cost', 'price', 'amount'].some(ex => h.includes(ex))) return 0;
                            if (h.includes('uom') || h.includes('unit')) return 7;
                            return 0;
                        }
                    };

                    const maxHeaderRows = Math.min(cSheet.length, 40);

                    // Scan every potential header row (both single-row and 2-row merged headers)
                    for (let r = 0; r < maxHeaderRows; r++) {
                        const row1 = cSheet[r] || [];
                        const row2 = (r + 1 < maxHeaderRows) ? (cSheet[r + 1] || []) : [];
                        const maxCols = Math.max(row1.length, row2.length);
                        if (maxCols === 0) continue;

                        // Test A: Single row at r
                        // Test B: Multi-row combining r and r+1
                        const tests = [
                            {
                                headerArr: Array.from({length: maxCols}, (_, c) => cleanHeaderStr(row1[c])),
                                nextRow: r + 1
                            }
                        ];
                        if (row2.length > 0) {
                            tests.push({
                                headerArr: Array.from({length: maxCols}, (_, c) => cleanHeaderStr(row1[c] + ' ' + row2[c])),
                                nextRow: r + 2
                            });
                        }

                        for (const test of tests) {
                            const headers = test.headerArr;
                            const curColMap = {
                                itemCode: -1,
                                itemDesc: -1,
                                uom: -1,
                                issue: -1,
                                mrn: -1,
                                netIssue: -1,
                                consumption: -1,
                                wip: -1,
                                theft: -1,
                                balance: -1
                            };
                            let score = 0;

                            for (const key of Object.keys(matchers)) {
                                let bestMatchScore = 0;
                                let bestColIdx = -1;
                                for (let c = 0; c < headers.length; c++) {
                                    const mScore = matchers[key](headers[c]);
                                    if (mScore > bestMatchScore) {
                                        bestMatchScore = mScore;
                                        bestColIdx = c;
                                    }
                                }
                                if (bestMatchScore > 0) {
                                    curColMap[key] = bestColIdx;
                                    score += bestMatchScore;
                                }
                            }

                            // Extra weighting for key columns from the image
                            if (curColMap.issue !== -1) score += 5;
                            if (curColMap.mrn !== -1) score += 5;
                            if (curColMap.netIssue !== -1) score += 5;
                            if (curColMap.consumption !== -1) score += 5;
                            if (curColMap.wip !== -1) score += 5;
                            if (curColMap.balance !== -1) score += 5;

                            if (score > bestScore) {
                                bestScore = score;
                                bestColMap = curColMap;
                                bestStartRow = test.nextRow;
                            }
                        }
                    }

                    if (bestColMap && bestScore >= 15) {
                        colMap = bestColMap;
                        startRow = bestStartRow;
                    }

                    // Fallback heuristics for itemCode and itemDesc if not found by header
                    if (colMap.itemCode === -1 || colMap.itemDesc === -1) {
                        for (let r = startRow; r < Math.min(cSheet.length, startRow + 15); r++) {
                            const row = cSheet[r];
                            if (!row) continue;
                            for (let c = 0; c < row.length; c++) {
                                const valStr = String(row[c] || '').trim();
                                if (colMap.itemCode === -1 && /^\d{6,10}$/.test(valStr)) {
                                    colMap.itemCode = c;
                                }
                                if (colMap.itemDesc === -1 && valStr.length > 5 && /[a-zA-Z]/.test(valStr) && c !== colMap.itemCode) {
                                    colMap.itemDesc = c;
                                }
                            }
                            if (colMap.itemCode !== -1 && colMap.itemDesc !== -1) break;
                        }
                    }

                    const hasKeyColumns = colMap.itemCode !== -1 && colMap.consumption !== -1 && (colMap.netIssue !== -1 || colMap.issue !== -1);
                    if (!hasKeyColumns) {
                        missingColumnsContractors.push(officialName);
                    }

                    const contractor = {
                        ContractorName: officialName,
                        ItemCount: 0,
                        Items: [],
                        Metadata: {
                            FirmName: officialName,
                            ...(masterFirmDetails[officialName] || {}),
                            ...(billDetails[officialName] || {}),
                            ActiveStatus: (masterFirmDetails[officialName] || {}).ActiveStatus || 'Unknown'
                        }
                    };
                    
                    for (let i = startRow; i < cSheet.length; i++) {
                        const row = cSheet[i];
                        if (!row) continue;

                        const codeStr = String((colMap.itemCode !== -1 ? row[colMap.itemCode] : '') || '').trim();
                        const descStr = String((colMap.itemDesc !== -1 ? row[colMap.itemDesc] : '') || '').trim();

                        // Skip empty rows
                        if (!codeStr && !descStr) continue;

                        // Skip repeated headers or totals
                        const upperCode = codeStr.toUpperCase();
                        const upperDesc = descStr.toUpperCase();
                        if (upperCode === 'ITEM CODE' || upperCode === 'ITEM' || upperCode === 'CODE' || upperCode === 'SR. NO.' || upperCode === 'SR NO') continue;
                        if (upperDesc.startsWith('TOTAL') || upperDesc.startsWith('GRAND TOTAL') || upperDesc.startsWith('SUB TOTAL') || upperDesc === 'DESCRIPTION' || upperDesc === 'MATERIAL') continue;
                        if (upperCode.startsWith('TOTAL') || upperCode.startsWith('GRAND TOTAL')) continue;

                        // Extract data specifically from the matched columns (as in user's image)
                        const issuedQty  = colMap.issue !== -1 ? parseQty(row[colMap.issue]) : 0;
                        const mrnQty     = colMap.mrn !== -1 ? parseQty(row[colMap.mrn]) : 0;

                        // NetIssue: read from sheet column if found, else calculate issuedQty - mrnQty
                        let netIssueRaw  = colMap.netIssue !== -1 ? parseQty(row[colMap.netIssue]) : 0;
                        if (netIssueRaw === 0 && (colMap.netIssue === -1 || (issuedQty !== 0 || mrnQty !== 0))) {
                            if (colMap.netIssue === -1 || row[colMap.netIssue] === undefined || row[colMap.netIssue] === null || String(row[colMap.netIssue]).trim() === '') {
                                netIssueRaw = issuedQty - mrnQty;
                            }
                        }

                        const consumptionQty = colMap.consumption !== -1 ? parseQty(row[colMap.consumption]) : 0;
                        const wipQty         = colMap.wip !== -1 ? parseQty(row[colMap.wip]) : 0;
                        const theftQty       = colMap.theft !== -1 ? parseQty(row[colMap.theft]) : 0;

                        // BalanceQty: read from sheet column if found, else calculate formula
                        let balRaw = 0;
                        if (colMap.balance !== -1 && row[colMap.balance] !== undefined && row[colMap.balance] !== null && String(row[colMap.balance]).trim() !== '') {
                            balRaw = parseQty(row[colMap.balance]);
                        } else {
                            balRaw = netIssueRaw - consumptionQty - wipQty - theftQty;
                        }

                        const item = {
                            ItemCode:        codeStr,
                            ItemDescription: descStr,
                            UOM:             String((colMap.uom !== -1 ? row[colMap.uom] : '') || ''),
                            DebitRate:       0, // Will be set from Master list
                            IssuedQty:       issuedQty,
                            MRNQty:          mrnQty,
                            NetIssue:        netIssueRaw,
                            Consumption:     consumptionQty,
                            WIP:             wipQty,
                            Theft:           theftQty,
                            BalanceQty:      balRaw,
                            BalanceCost:     0 // computed below
                        };
                        
                        // ALWAYS use Master Debit Rate — match by ItemCode first, then Description
                        const masterMatch = parsedData.DebitRates.find(d => {
                            const mCode  = String(d.ItemCode    || '').trim().toLowerCase();
                            const iCode  = String(item.ItemCode || '').trim().toLowerCase();
                            // BUG FIX: field in DebitRates is 'Description', not 'ItemDescription'
                            const mDesc  = String(d.Description        || '').trim().toLowerCase();
                            const iDesc  = String(item.ItemDescription || '').trim().toLowerCase();
                            
                            return (iCode && mCode === iCode) || (iDesc && iDesc.length > 2 && mDesc === iDesc);
                        });
                        
                        if (masterMatch) {
                            item.DebitRate = masterMatch.DebitRate;
                        }
                        
                        item.BalanceCost = item.BalanceQty * item.DebitRate;
                        contractor.Items.push(item);
                    }
                    contractor.ItemCount = contractor.Items.length;
                    parsedData.Contractors.push(contractor);
                }
                
                parsedData.ContractorCount = parsedData.Contractors.length;
                if (!parsedData.ContractorCount || missingColumnsContractors.length) {
                    throw new Error('Import rejected: missing required material/issue/consumption columns in ' + (missingColumnsContractors.join(', ') || 'all sheets'));
                }
                // Persist the new upload before replacing the displayed dataset or sending it online.
                showReconUploadBanner('💾 Saving Local Backup...', `${parsedData.ContractorCount} contractors parsed`, 80, 'working');
                try {
                    await persistReconLocal(parsedData, true);
                } catch (storageErr) {
                    throw new Error('Local backup failed. Import was not sent to cloud: ' + storageErr.message);
                }
                rawData = parsedData;
                contractorProfileVisibility.clear();
                updateDataQuality();

                // Re-render UI immediately so user sees new data right away
                populateDropdowns();
                if (currentTab === 'overview') renderOverview();
                else if (currentTab === 'contractor') renderContractorView();
                else if (currentTab === 'material') renderMaterialView();
                else if (currentTab === 'debit') renderDebitView();
                else if (currentTab === 'alerts') renderAlertsView();
                else if (currentTab === 'reports') renderReportsView();

                if (window.BillingStorageTransport) {
                    window.BillingStorageTransport.archiveFile(file, 'reconciliation', 'main-reconciliation-state')
                        .then(sourceAsset => {
                            if (sourceAsset) {
                                parsedData.SourceAsset = sourceAsset;
                                persistReconLocal(parsedData, false).catch(() => {});
                            }
                        })
                        .catch(() => {});
                }

                // POST to cloud API (MongoDB)
                showReconUploadBanner('☁️ Syncing to Cloud (MongoDB)...', `Uploading ${parsedData.ContractorCount} contractors...`, 90, 'working');
                saveReconCloud(rawData)
                .then(result => {
                    console.log('Server save response:', result);
                    const totalItems = (parsedData.Contractors || []).reduce((s, c) => s + ((c.Items && c.Items.length) || 0), 0);
                    const nowStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
                    if (btn) {
                        btn.disabled = false;
                        btn.innerHTML = origBtnHtml;
                        btn.title = 'Upload reconciliation Excel (Last updated: ' + nowStr + ')';
                        btn.style.background = '#10b981';
                        btn.style.borderColor = '#10b981';
                        setTimeout(() => { btn.style.background = ''; btn.style.borderColor = ''; }, 3000);
                    }
                    showReconUploadBanner(
                        '✅ Master Reconciliation Updated!',
                        `${parsedData.ContractorCount} Contractors, ${totalItems.toLocaleString('en-IN')} items saved to Cloud (Rev ${result.rev} · ${nowStr})`,
                        100,
                        'success'
                    );
                    setTimeout(() => {
                        const b = document.getElementById('reconUploadStatusBanner');
                        if (b && b.style.borderColor === 'rgb(16, 185, 129)') b.remove();
                    }, 7000);
                })
                .catch(err => {
                    console.warn('Server save failed (offline):', err);
                    if (btn) { btn.disabled = false; btn.innerHTML = origBtnHtml; btn.style.background = '#ef4444'; btn.style.borderColor = '#ef4444'; }
                    showReconUploadBanner('❌ Cloud Save Failed', err.message || 'Upload again to retry', 100, 'error');
                    alert('Cloud save failed: ' + err.message + '\nImported data remains in this browser. No automatic retry or reload was performed.');
                });
                
                if (missingColumnsContractors.length > 0) {
                    alert('⚠️ Alert: In contractors ki sheet mein "Issue", "MRN", "Net Issue", "Consumption", ya "Balance" column nahi mila:\n\n' + missingColumnsContractors.join('\n'));
                }
                
            } catch (err) {
                console.error(err);
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = origBtnHtml;
                    btn.style.background = '#ef4444';
                    btn.style.borderColor = '#ef4444';
                }
                showReconUploadBanner('❌ Excel Import Failed', err.message || 'Invalid Excel format', 100, 'error');
                alert('Excel import failed: ' + err.message);
            }
            
            // Reset file input so same file can be re-selected
            fileInput.value = '';
        }, 50); // 50ms delay to let the UI paint
    };
    reader.readAsArrayBuffer(file);
}

// ======================================
// 6. REPORTS VIEW LOGIC
// ======================================
let currentReportType = 'mgmt';

function initReportsUI() {
    document.querySelectorAll('.report-nav-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            document.querySelectorAll('.report-nav-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.report-view').forEach(v => v.style.display = 'none');
            
            btn.classList.add('active');
            currentReportType = btn.getAttribute('data-report');
            document.getElementById('report-' + currentReportType).style.display = 'block';
            
            if (currentTab === 'reports') {
                renderReportsView();
            }
        });
    });
}

function renderReportsView() {
    if (!rawData) return;
    
    if (currentReportType === 'mgmt') {
        let totalWO = 0, totalWork = 0, totalRet = 0, overallRisk = 0;
        rawData.Contractors.forEach(c => {
            const m = c.Metadata;
            totalWO += (m.WOValue || 0);
            totalWork += (m.ValueWorkCompleted || 0);
            totalRet += ((m.Retention5||0) + (m.Retention10||0) + (m.Retention15||0));
            
            let balCost = 0;
            c.Items.forEach(i => balCost += positiveBalanceCost(i));
            if (balCost > 0) overallRisk += balCost;
        });
        
        document.getElementById('rMgmtWO').textContent = formatCurrency(totalWO);
        document.getElementById('rMgmtWork').textContent = formatCurrency(totalWork);
        document.getElementById('rMgmtRet').textContent = formatCurrency(totalRet);
        document.getElementById('rMgmtRisk').textContent = formatCurrency(overallRisk);
    } 
    else if (currentReportType === 'risk') {
        const tbody = document.querySelector('#reportRiskTable tbody');
        tbody.innerHTML = '';
        
        const riskData = rawData.Contractors.map(c => {
            let balCost = 0;
            c.Items.forEach(i => balCost += positiveBalanceCost(i));
            
            const retMoney = (c.Metadata.Retention5||0) + (c.Metadata.Retention10||0) + (c.Metadata.Retention15||0);
            const netBuffer = retMoney - balCost;
            return {
                name: c.ContractorName,
                status: c.Metadata.ActiveStatus || 'Unknown',
                balCost: balCost,
                recovery: netBuffer < 0 ? Math.abs(netBuffer) : 0
            };
        }).filter(d => d.recovery > 0 || d.balCost > 0).sort((a, b) => b.recovery - a.recovery);
        
        riskData.forEach(d => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong>${d.name}</strong></td>
                <td><span class="badge ${d.status.toLowerCase().includes('working') ? 'badge-success' : 'badge-danger'}">${d.status}</span></td>
                <td class="text-right text-warning">? ${formatNum(d.balCost)}</td>
                <td class="text-right font-bold text-danger">? ${formatNum(d.recovery)}</td>
            `;
            tbody.appendChild(tr);
        });
    }
    else if (currentReportType === 'idle') {
        const tbody = document.querySelector('#reportIdleTable tbody');
        tbody.innerHTML = '';
        
        const idleItems = [];
        rawData.Contractors.forEach(c => {
            c.Items.forEach(i => {
                if (i.IssuedQty > 0 && i.Consumption === 0 && i.BalanceCost > 0) {
                    idleItems.push({
                        cName: c.ContractorName,
                        code: i.ItemCode,
                        desc: i.ItemDescription,
                        issued: i.IssuedQty,
                        cons: i.Consumption,
                        cost: i.BalanceCost
                    });
                }
            });
        });
        
        idleItems.sort((a, b) => b.cost - a.cost).forEach(d => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong>${d.cName}</strong></td>
                <td><code>${d.code}</code></td>
                <td>${d.desc}</td>
                <td class="text-right">${d.issued}</td>
                <td class="text-right text-danger">${d.cons}</td>
                <td class="text-right font-bold text-warning">? ${formatNum(d.cost)}</td>
            `;
            tbody.appendChild(tr);
        });
    }
    else if (currentReportType === 'retention') {
        const tbody = document.querySelector('#reportRetentionTable tbody');
        tbody.innerHTML = '';
        
        const retData = rawData.Contractors.map(c => {
            let balCost = 0;
            c.Items.forEach(i => balCost += positiveBalanceCost(i));
            const retMoney = (c.Metadata.Retention5||0) + (c.Metadata.Retention10||0) + (c.Metadata.Retention15||0);
            const netBuffer = retMoney - balCost;
            
            return {
                name: c.ContractorName,
                ret: retMoney,
                cost: balCost,
                buffer: netBuffer
            };
        }).sort((a, b) => a.buffer - b.buffer);
        
        retData.forEach(d => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong>${d.name}</strong></td>
                <td class="text-right text-success">? ${formatNum(d.ret)}</td>
                <td class="text-right text-warning">? ${formatNum(d.cost)}</td>
                <td class="text-right font-bold ${d.buffer < 0 ? 'text-danger' : 'text-success'}">? ${formatNum(d.buffer)}</td>
                <td class="text-center">
                    <span class="badge ${d.buffer < 0 ? 'badge-danger' : 'badge-success'}">
                        ${d.buffer < 0 ? '?? UNSAFE' : '? SAFE'}
                    </span>
                </td>
            `;
            tbody.appendChild(tr);
        });
    }
}

function exportReportCSV(type) {
    alert('This feature uses the standard ExcelJS export in a full implementation. For now, data is shown on screen!');
}

document.addEventListener('DOMContentLoaded', () => {
    initReportsUI();
});




// --- MODAL AND PRINT LOGIC ---

let currentModalContractor = "";
let currentModalEntry = null;

function openContractorModal(contractorName, entryIndex) {
    currentModalContractor = contractorName;
    const modal = document.getElementById("contractorModal");
    const title = document.getElementById("modalContractorName");
    const tbody = document.getElementById("modalTableBody");
    
    // Find the contractor data
    const contractor = Number.isInteger(entryIndex) ? rawData.Contractors[entryIndex] : rawData.Contractors.find(c => c.ContractorName === contractorName);
    currentModalEntry = contractor;
    if (!contractor) return;

    title.textContent = "Balance Material: " + contractorName;
    tbody.innerHTML = "";
    
    // Filter items with positive balance cost or quantity
    const items = (contractor.Items || []).filter(item => item.BalanceQty > 0 || item.BalanceCost > 0);
    
    if (items.length === 0) {
        tbody.innerHTML = "<tr><td colspan=\"7\" style=\"text-align: center;\">No balance materials found.</td></tr>";
    } else {
        items.forEach(item => {
            const tr = document.createElement("tr");
            tr.innerHTML = `
                <td>${item.ItemCode || ""}</td>
                <td style="text-align: left;">${item.ItemDescription || ""}</td>
                <td>${item.UOM || ""}</td>
                <td>${(item.NetIssue || 0).toFixed(2)}</td>
                <td>${(item.Consumption || 0).toFixed(2)}</td>
                <td style="font-weight: bold; color: #3b82f6;">${(item.BalanceQty || 0).toFixed(2)}</td>
                <td style="font-weight: bold;">${formatCurrency(item.BalanceCost)}</td>
            `;
            tbody.appendChild(tr);
        });
    }
    
    modal.style.display = "block";
}

function closeContractorModal() {
    document.getElementById("contractorModal").style.display = "none";
}

// Close modal when clicking on X
document.querySelector(".close-btn").addEventListener("click", closeContractorModal);

// Close modal when clicking outside of it
window.addEventListener("click", (event) => {
    const modal = document.getElementById("contractorModal");
    if (event.target == modal) {
        closeContractorModal();
    }
});

function downloadModalCSV() {
    if (!currentModalContractor) return;
    const contractor = currentModalEntry || rawData.Contractors.find(c => c.ContractorName === currentModalContractor);
    if (!contractor) return;
    
    const items = (contractor.Items || []).filter(item => item.BalanceQty > 0 || item.BalanceCost > 0);
    
    let csvContent = "data:text/csv;charset=utf-8,";
    csvContent += "Item Code,Description,UOM,Net Issue,Consumption,Balance Qty,Balance Cost\n";
    
    items.forEach(item => {
        let desc = (item.ItemDescription || "").replace(/"/g, '""');
        let row = [
            sanitizeCsvValue(item.ItemCode),
            sanitizeCsvValue(desc),
            sanitizeCsvValue(item.UOM),
            Number(item.NetIssue) || 0,
            Number(item.Consumption) || 0,
            Number(item.BalanceQty) || 0,
            Number(item.BalanceCost) || 0
        ].join(",");
        csvContent += row + "\n";
    });
    
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", "Balance_Material_" + currentModalContractor.replace(/\s+/g, "_") + ".csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

function printModal() {
    const printWindow = window.open("", "_blank");
    const title = document.getElementById("modalContractorName").textContent;
    const tableHtml = document.getElementById("modalTableContainer").innerHTML;
    
    printWindow.document.write(`
        <html>
        <head>
            <title>Print - ${title}</title>
            <style>
                body { font-family: Arial, sans-serif; padding: 20px; }
                h2 { text-align: center; }
                table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                th, td { border: 1px solid #ddd; padding: 8px; text-align: right; }
                th { background-color: #f2f2f2; text-align: center; }
                td:nth-child(2) { text-align: left; }
                @media print {
                    @page { margin: 0.5cm; }
                }
            </style>
        </head>
        <body>
            <h2>${title}</h2>
            ${tableHtml}
        </body>
        </html>
    `);
    
    printWindow.document.close();
    printWindow.focus();
    setTimeout(() => {
        printWindow.print();
        printWindow.close();
    }, 500);
}
