/**
 * @file Core Application
 * @description Main Vue 3 application definition. Combines all modules into a single Vue app.
 * This is the entry point that wires together data, computed, watchers, methods (from modules), and lifecycle hooks.
 *
 * Load order (in index.html):
 * 1. Vue 3 (CDN)
 * 2. ExcelJS (CDN)
 * 3. Data modules (js/data/*.js) - define global default* constants
 * 4. Feature modules (js/*.js) - define window.*Module objects
 * 5. THIS FILE (js/core/app.js) - creates and mounts Vue app
 *
 * @module App
 * @version 2.0.0
 */

(function() {
    'use strict';

    // Merge all modules into a single methods object
    const allMethods = Object.assign(
        {},
        window.UtilsModule || {},
        window.HistoryModule || {},
        window.SyncModule || {},
        window.BillingModule || {},
        window.MappingModule || {},
        window.ContractorMappingModule || {},
        window.ViewsModule || {},
        window.RecoFilterModule || {},
        window.RecoUnitModule || {},
        window.ExportModule || {},
        window.StockImporterModule || {},
        window.OldRecoImporterModule || {},
        window.PoleScheduleModule || {},
        window.SapWorkOrdersModule || {},
        window.DailyProgressModule || {}
    );

    allMethods.updateAlvFiller = function() {
        const wrap = document.querySelector('.ps-table-scroll');
        const table = wrap && wrap.querySelector('table');
        if (!wrap || !table || this.currentView !== 'poleSchedule' || this.poleScheduleSubTab === 'abstract') {
            if (this.alvFillerHeight) this.alvFillerHeight = 0;
            return;
        }
        const cur = this.alvFillerHeight || 0;
        const natural = table.offsetHeight - cur;
        const gap = Math.round(wrap.clientHeight - natural);
        if (gap <= 0) {
            if (cur !== 0) this.alvFillerHeight = 0;
            return;
        }
        const next = Math.max(gap, 0);
        if (next !== cur) this.alvFillerHeight = next;
    };

    allMethods.applyTheme = function() {
        const mode = (this.themeMode === 'soft' || this.themeMode === 'dark') ? this.themeMode : 'light';
        const dark = mode === 'dark';
        this.isDarkMode = dark;
        const html = document.documentElement;
        const body = document.body;
        html.dataset.theme = mode;
        html.classList.toggle('soft', mode === 'soft');
        html.classList.toggle('dark', dark);
        html.classList.toggle('dark-mode', dark);
        html.classList.toggle('light', mode === 'light');
        if (body) {
            body.dataset.theme = mode;
            body.classList.toggle('dark', dark);
            body.classList.toggle('dark-mode', dark);
            body.classList.toggle('soft', mode === 'soft');
            body.classList.toggle('light', mode === 'light');
        }
    };

    // ⚡ Heavy master data lazy-load: 8.1MB SAP stock + 2.2MB old-reco boot ke BAAD idle-time par.
    // Sirf ek hi baar chalega (guard). Custom (user-uploaded) data window.__customSapStock /
    // window.__customOldReco me capture hota hai aur defaults ke aane par wapas restore ho jata hai.
    allMethods.lazyLoadHeavyData = function() {
        if (window.__heavyDataLoaded) return Promise.resolve();
        if (window.__heavyDataLoading && window.__heavyDataPromise) return window.__heavyDataPromise;
        window.__heavyDataLoading = true;
        // fetch (http/https) fast hai; file:// direct open par fetch block hota hai — wahan
        // <script> injection fallback chalega (script tag file:// me allowed hai).
        const loadScript = (url) => fetch(url)
            .then(r => { if (!r.ok) throw new Error(url + ' → HTTP ' + r.status); return r.text(); })
            .then(code => { try { (new Function(code))(); } catch (e) { console.warn('[LazyLoad] eval error ' + url, e); } })
            .catch(() => new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = url;
                s.onload = resolve;
                s.onerror = () => reject(new Error('script load failed: ' + url));
                document.head.appendChild(s);
            }));
        window.__heavyDataPromise = Promise.all([
            loadScript('js/data/contractor-sap-issues.js?v=' + Date.now())
                .catch(e => { console.warn('[LazyLoad] SAP stock:', e.message); return null; }),
            loadScript('js/data/contractor-old-reconciliation.js?v=20261109_v2200')
                .catch(e => { console.warn('[LazyLoad] old reco:', e.message); return null; })
        ]).then(() => {
            window.__heavyDataLoaded = true;
            window.__heavyDataLoading = false;
            // Defaults aane ke baad bhi custom data hi rahe (agar boot par chuka tha aur naya ho)
            if (!window.DefaultContractorSapStock && window.ContractorSapStock) {
                window.DefaultContractorSapStock = window.ContractorSapStock;
            }
            if (window.__customSapStock) {
                window.ContractorSapStock = window.__customSapStock;
                if (!window.DefaultContractorSapStock) window.DefaultContractorSapStock = { byContractorNorm: {} };
            }
            if (!window.DefaultContractorOldReco && window.ContractorOldReco) {
                window.DefaultContractorOldReco = window.ContractorOldReco;
            }
            if (window.__customOldReco) {
                window.ContractorOldReco = window.__customOldReco;
                if (!window.DefaultContractorOldReco) window.DefaultContractorOldReco = { byContractorNorm: {} };
            }
            this._dpStockMemo = null;
            try { this.recoRevision = (this.recoRevision || 0) + 1; } catch (e) {}
            try {
                if (typeof this.syncDailyProgressContractorsList === 'function') {
                    this.syncDailyProgressContractorsList();
                }
            } catch (e) {}
        });
        return window.__heavyDataPromise;
    };

    allMethods.toggleTheme = function() {
        const order = ['light', 'dark', 'soft'];
        const cur = this.themeMode || 'light';
        this.themeMode = order[(order.indexOf(cur) + 1) % order.length];
        try {
            localStorage.setItem('billing_theme_mode', this.themeMode);
            localStorage.setItem('billing_theme', this.themeMode === 'dark' ? 'dark' : 'light');
        } catch(e) {}
        this.applyTheme();
        const label = this.themeMode === 'dark' ? 'Dark Theme 🌙' : (this.themeMode === 'soft' ? 'Soft Comfort Mode 🍵' : 'SAP Light Theme ☀️');
        if (typeof this.showToast === 'function') this.showToast(label, '🎨');
    };

        // 🛡️ Error Recovery Method
    allMethods.recoverSection = function(sectionName) {
        console.log('[Recover Section Triggered]:', sectionName);
        if (this.sectionErrors) {
            this.sectionErrors[sectionName] = null;
        }
        if (sectionName === 'reconciliation') {
            this.recoRevision = (this.recoRevision || 0) + 1;
            this.recoSearchQuery = '';
            this.activeRecoCell = null;
        }
        this.$forceUpdate();
        if (typeof this.showToast === 'function') {
            this.showToast((sectionName ? sectionName.toUpperCase() : 'Section') + ' recovered', '✅');
        }
    };

    Object.assign(allMethods, window.AuthModule || {});
    allMethods.startTaskProgress = function(title, detail, percent) {
        this.taskProgress = {
            active: true,
            title: String(title || 'Processing...'),
            detail: String(detail || ''),
            percent: Math.min(100, Math.max(0, Number(percent) || 0))
        };
    };
    allMethods.updateTaskProgress = function(percent, detail) {
        if (!this.taskProgress || !this.taskProgress.active) return;
        this.taskProgress = {
            ...this.taskProgress,
            percent: Math.min(100, Math.max(0, Number(percent) || 0)),
            ...(detail !== undefined ? { detail: String(detail) } : {})
        };
    };
    allMethods.finishTaskProgress = function() {
        this.taskProgress = { active: false, title: '', detail: '', percent: 0 };
    };

    const app = Vue.createApp({
        // Keep second-by-second countdown dependencies out of the large workspace render.
        components: {
            'session-countdown': {
                props: ['session', 'format'],
                template: `<span
                      class="logout-timer-chip"
                      :class="{ 'warning': session.inactivitySecondsLeft <= 60 && session.inactivitySecondsLeft > 20, 'danger': session.inactivitySecondsLeft <= 20 }"
                      :title="'Inactivity Logout Timer: ' + format(session.inactivitySecondsLeft) + ' remaining. ' + session.authIdleMinutes + ' minutes without activity, your work will be saved and the session signed out. Activity resets this timer.'">
                    <span class="timer-icon">{{ session.inactivitySecondsLeft <= 20 ? '🚨' : (session.inactivitySecondsLeft <= 60 ? '⚠️' : '⏱️') }}</span>
                    <span class="timer-label">Logout in</span>
                    <span class="timer-value">{{ format(session.inactivitySecondsLeft) }}</span>
                </span>`
            }
        },
        data() {
            return {
                isPortalUnlocked: false,
                authReady: false,
                authBusy: false,
                taskProgress: { active: false, title: '', detail: '', percent: 0 },
                localSaveFailed: false,
                workspaceReady: false,
                workspaceLoading: false,
                resetBusy: false,
                passwordResetMessage: '',
                sessionExpiresAt: 0,
                adminExpiresAt: 0,
                authIdleMinutes: 5,
                portalPasswordInput: '',
                portalPasswordError: '',
                showPortalPasswordText: false,
                isAdminElevated: false,
                adminElevatedSecondsLeft: 300,
                inactivitySecondsLeft: 300,
                isAdminUnlocked: false,
                showAdminModal: false,
                showAdminPasswordText: false,
                adminPasswordInput: '',
                adminPasswordError: '',
                adminPendingCallback: null,
                isDarkMode: (function() {
                    try { return (localStorage.getItem('billing_theme') || 'dark') !== 'light'; }
                    catch(e) { return true; }
                })(),
                selectedDashboardBillIds: [],
                themeMode: (function() {
                    try {
                        var m = localStorage.getItem('billing_theme_mode');
                        if (m === 'dark' || m === 'soft' || m === 'light') return m;
                        return (localStorage.getItem('billing_theme') === 'light') ? 'light' : 'dark';
                    } catch(e) { return 'dark'; }
                })(),
                isFinalized: false,
                sidebarCollapsed: false,
                // 🛡️ Section-level Error Isolation: agar kisi tab me error ho to sirf wahi isolate ho
                sectionErrors: {
                    reconciliation: null,
                    detail: null,
                    abstract: null,
                    mapping: null,
                    invoice: null
                },
                currentView: (function() {
                    try {
                        if (typeof window !== 'undefined' && window.location) {
                            const params = new URLSearchParams(window.location.search);
                            const qv = params.get('tab') || params.get('view');
                            if (qv === 'dailyProgress') return 'dailyProgress';
                            if (qv === 'dashboard' || qv === 'summary' || qv === 'home') return 'dashboard';
                            if (qv === 'invoice' || qv === 'taxInvoice') return 'invoice';
                            if (qv === 'detail' || qv === 'activity') return 'detail';
                            if (qv === 'poleSchedule' || qv === 'pole' || qv === 'schedule') return 'poleSchedule';
                            if (qv === 'reconciliation' || qv === 'reco') return 'reconciliation';
                            if (qv === 'masterrecon' || qv === 'master') return 'masterrecon';
                        }
                        const v = localStorage.getItem('billing_current_view');
                        return (v === 'mapping' ? 'poleSchedule' : (v || 'invoice'));
                    } catch(e) { return 'invoice'; }
                })(),
                selectedPoleScheduleKey: (function() { try { return localStorage.getItem('billing_selected_pole_schedule_key') || '907'; } catch(e) { return '907'; } })(),
                poleScheduleSubTab: (function() {
                    try {
                        if (typeof window !== 'undefined' && window.location) {
                            const p = new URLSearchParams(window.location.search);
                            if (p.get('sub') === 'abstract') return 'abstract';
                        }
                        const sub = localStorage.getItem('billing_pole_schedule_subtab');
                        if (sub === 'abstract' || sub === 'schedule') return sub;
                    } catch(e) {}
                    return 'schedule';
                })(),
                poleScheduleLocations: {},
                poleScheduleQuantities: {},
                poleScheduleTransferWarnings: {},
                poleScheduleLinkEditorIndex: -1,
                mappingCloudStatus: 'idle',
                mappingCloudError: '',
                poleScheduleSearchQuery: '',
                poleScheduleFilterQty: 'ALL',
                poleScheduleFilterSap: 'ALL',
                poleScheduleFilterUnit: 'ALL',
                poleScheduleColumnFilters: {},
                poleScheduleActiveFilterCol: null,
                poleScheduleSortCol: null,
                poleScheduleSortDir: 'asc',
                poleScheduleColSearch: '',
                showPsAddMaterialModal: false,
                showPsExtraItemSuggest: false,
                psExtraItemSuggestions: [],
                psNewMaterial: {
                    no: '',
                    desc: '',
                    unit: 'No.',
                    rate: 0,
                    rowType: 'material',
                    codeSearch: '',
                    sapCode: '',
                    sapDescription: '',
                    sapUom: 'No',
                    insertAfterIdx: -1
                },
                poleSchedules: (function() {
                    let base = (typeof defaultPoleSchedules !== 'undefined') ? JSON.parse(JSON.stringify(defaultPoleSchedules)) : {};
                    try {
                        const raw = localStorage.getItem('lk_billing_pole_schedules_v1');
                        if (raw) {
                            const parsed = JSON.parse(raw);
                            if (parsed && typeof parsed === 'object') {
                                Object.keys(parsed).forEach(k => {
                                    if (base[k] && parsed[k] && Array.isArray(parsed[k].materials)) {
                                        base[k] = parsed[k];
                                    } else if (parsed[k]) {
                                        base[k] = parsed[k];
                                    }
                                });
                            }
                        }
                    } catch(e) {}
                    if (typeof defaultPoleSchedules !== 'undefined') {
                        Object.keys(defaultPoleSchedules).forEach(k => {
                            if (!base[k] || !Array.isArray(base[k].materials) || base[k].materials.length === 0) {
                                base[k] = JSON.parse(JSON.stringify(defaultPoleSchedules[k]));
                            }
                        });
                    }
                    return base;
                })(),
                selectedActivityKey: (function() {
                    // 🔄 Refresh par wahi activity wapas jis par user tha
                    try {
                        const saved = localStorage.getItem('billing_selected_activity_key');
                        if (saved) return saved;
                    } catch(e) {}
                    return '1220';
                })(),
                searchQuery: '',
                selectedLocationIdx: 'ALL',
                // ↩️ Reverse entry (reconciliation → activity) — default OFF = purana system jaisa hai wesa
                // (choice localStorage me yaad rehti hai; Mongo sync me nahi jati — sirf UI mode hai)
                reverseEntry: false,
                // ↩️ Reverse view ka "➕ Item ▾" dropdown + inline entry (reconciliation material)
                showReverseAddMenu: false,
                reverseAddSearch: '',
                reverseAddSelCode: '',
                reverseAddExtraMode: false, // true = item activity me nahi hai → Extra Item banega
                reverseAddAct: '',
                reverseAddQty: 1,
                reverseAddLoc: 0,
                mappingActivityFilter: 'ALL',
                mappingSearchQuery: '',
                // 📚 SAP Material Master editor (cloud copy)
                showSapMasterModal: false,
                sapMasterSearch: '',
                showSapItemManagerModal: false,
                activeSapManagerItem: null,
                activeSapManagerOrigIndex: -1,
                activeSapManagerContextType: null,
                activeSapManagerContextKey: null,
                sapManagerSearchQuery: '',
                sapManagerSuggestions: [],
                mappingRoundMode: (function() { try { return localStorage.getItem('lk_billing_mapping_round_mode') || 'none'; } catch(e) { return 'none'; } })(),
                // 🔒 Mapping locks — edit ke liye unlock karna hoga (sap mapping default unlocked hai taaki mapping asani se ho sake)
                mappingLocks: (function() {
                    try {
                        const s = JSON.parse(localStorage.getItem('lk_billing_mapping_locks_v1') || 'null');
                        if (s && typeof s === 'object') return { rate: s.rate !== false, sap: s.sap === true, qty: s.qty !== false };
                    } catch(e) {}
                    return { rate: true, sap: false, qty: true };
                })(),
                reconFilterZeroOnly: true,
                reconFilterOnlyIssued: false,
                // ☁️ Mongo sync status (kam space kharch ho isliye debounce + change-check ke sath)
                syncStatus: 'local',
                lastSyncAt: '',
                lastSentHash: '',
                // Optimistic concurrency — cloudRev = GET/POST se mila latest rev;
                // cloudConflict = stale tab ne push kiya jo reject hua, Refresh zaroori
                cloudRev: 0,
                cloudProvider: '',
                cloudConflict: false,
                cloudConflictDismissed: false,
                sapMaterialsMaster: typeof defaultSapMaterialsMaster !== 'undefined' ? defaultSapMaterialsMaster : [],
                pctStage1: 85,
                pctStage2: 10,
                pctStage3: 5,
                showAddMaterialModal: false,
                showActivityExcelPreviewModal: false,
                showContractorModal: false,
                contractorModalMode: 'list', // 'list' or 'form'
                contractorSearchQuery: '',
                contractorDropdownOpen: false,
                reconContractorDropdownOpen: false,
                contractorDropdownSearch: '',
                showNutBoltModal: false,
                showConcretingModal: false,
                selectedAugerSize: 22,
                poleScheduleAutoConcreting: true,
                psAutoPole: true,
                psAutoStay: true,
                psAutoMuffing: true,
                psMuffingSize: 'auto',
                poleScheduleConcretingSettings: {},
                alvFillerHeight: 0,
                stayConcretingUnitVol: 0.125,
                nutBoltData: [
                    { size: '16×200', unit: 'nos', weight: 0.380, qty: '' },
                    { size: '16×150', unit: 'nos', weight: 0.299, qty: '' },
                    { size: '16×100', unit: 'nos', weight: 0.220, qty: '' },
                    { size: '16×75', unit: 'nos', weight: 0.180, qty: '' },
                    { size: '16×65', unit: 'nos', weight: 0.164, qty: '' },
                    { size: '16×50', unit: 'nos', weight: 0.140, qty: '' },
                    { size: '16×35', unit: 'nos', weight: 0.119, qty: '' },
                    { size: '12×225', unit: 'nos', weight: 0.225, qty: '' },
                    { size: '12×190', unit: 'nos', weight: 0.170, qty: '' },
                    { size: '12×175', unit: 'nos', weight: 0.203, qty: '' },
                    { size: '12×150', unit: 'nos', weight: 0.173, qty: '' },
                    { size: '12×140', unit: 'nos', weight: 0.173, qty: '' },
                    { size: '12×125', unit: 'nos', weight: 0.148, qty: '' },
                    { size: '12×100', unit: 'nos', weight: 0.120, qty: '' },
                    { size: '12×65', unit: 'nos', weight: 0.085, qty: '' },
                    { size: '12×35', unit: 'nos', weight: 0.049, qty: '' },
                    { size: '8×50', unit: 'nos', weight: 0.060, qty: '' },
                    { size: '6×75', unit: 'nos', weight: 0.022, qty: '' },
                    { size: '6×50', unit: 'nos', weight: 0.014, qty: '' }
                ],
                concretePoleData: [
                    { poleMtr: 8.0, h: 1.33, poles: '' },
                    { poleMtr: 9.0, h: 1.50, poles: '' },
                    { poleMtr: 10.0, h: 1.67, poles: '' },
                    { poleMtr: 11.0, h: 1.83, poles: '' },
                    { poleMtr: 13.0, h: 2.17, poles: '' }
                ],
                concreteMuffingData: [
                    { desc: 'HT G.I.Stay Wire 7/3.15mm (10SWG)', unit: 'Kg.', vol: 8, qty: '' },
                    { desc: 'LT G.I.Stay Wire 7/3.15mm (10SWG)', unit: 'Kg.', vol: 7, qty: '' },
                    { desc: 'Muffing 450×450 DP And DTC', unit: 'CMT', vol: 0.091, qty: '' },
                    { desc: 'Muffing 300×300 Pole', unit: 'CMT', vol: 0.027, qty: '' },
                    { desc: 'Muffing 400×400 Pole', unit: 'CMT', vol: 0.048, qty: '' },
                    { desc: 'Stay Concreting', unit: 'CMT', vol: 0.125, qty: '' },
                    { desc: 'G.I.Wire 8 SWG / 6 SWG for Pole Earthing', unit: 'Kg.', vol: 1.35, qty: '' },
                    { desc: 'G.I.Wire 8 SWG / 6 SWG for DTC Earthing', unit: 'Kg.', vol: 6.75, qty: '' },
                    { desc: 'Tree Cutting', unit: 'km', vol: 0.02, qty: '' },
                    { desc: 'Barbed Wire', unit: 'Kg.', vol: 3.5, qty: '' },
                    { desc: 'Guarding HT', unit: 'Kg./mtr', vol: 0.099, qty: '' },
                    { desc: 'Guarding LT', unit: 'Kg./mtr', vol: 0.099, qty: '' },
                    { desc: 'Jumpering', unit: 'Rmt', vol: 4.5, qty: '' }
                ],
                editingContractorId: null,
                stockUploading: false,
                hasCustomStock: false,
                stockAsOnDate: '',
                customStockMeta: null,
                oldRecoUploading: false,
                showOldRecoModal: false,
                oldRecoModalSearch: '',
                showRecoColumnModal: false,
                newRecoColumnInput: '',
                hasCustomOldReco: false,
                recoRevision: 0,
                recoSearchQuery: '',
                recoColumnFilters: {},
                recoColumnSort: null,
                recoFilterActiveKey: '',
                recoFilterLabel: '',
                recoFilterNumeric: false,
                recoFilterPosition: {},
                recoFilterSearch: '',
                recoFilterDraft: { values: [], text: '', operator: '', number: '' },
                activeRecoCell: null,
                activeRecoCellFormula: '',
                focusedRecoInput: null,
                sapWoSearchQuery: '',
                sapWoEditingKey: null,
                sapWoEditForm: { docHeader: '', contractorName: '', vendorCode: '' },
                showAddSapWoModal: false,
                newSapWoForm: { docHeader: '', contractorName: '', vendorCode: '' },
                customSapWorkOrders: {},
                customOldRecoEdits: {},
                // Daily Progress Integration State
                dailyProgressTab: 'entry',
                dailyProgressLocked: true,
                dailyProgressServerState: null,
                dailyProgressLinks: [],
                dailyProgressPublicLink: '',
                dailyProgressDriveReady: false,
                dailyProgressAccessMessage: '',
                dailyProgressAudit: [],
                dailyProgressWorkerPanel: false,
                dailyProgressWorkers: [],
                dailyProgressLocationId: '',
                dailyProgressLocations: (typeof window !== 'undefined' && window.DefaultFeeders && window.DefaultFeeders.list ? [...window.DefaultFeeders.list] : []),
                dailyProgressNewLocation: '',
                dpDivisionFilter: 'ALL',
                dpSubDivisionFilter: 'ALL',
                dpSubstationFilter: 'ALL',
                dpFeederSearch: '',
                dpLocationDropdownOpen: false,
                dpLocationSearchQuery: '',
                dpShowCustomLocation: false,
                dailyProgressUserSearch: '',
                dailyProgressWorkerExpanded: {},
                dailyProgressWorkerContractors: [],
                dailyProgressWorkerSearch: '',
                dailyProgressWorkerForm: { name: '', username: '', password: '', contractorIds: [], reset: false },
                dailyProgressEntryHistory: [],
                dailyProgressVisibleLimit: 500,
                dailyProgressDate: '',
                dailyProgressHistoryFrom: '',
                dailyProgressHistoryTo: '',
                dailyProgressHistorySearch: '',
                dailyProgressHistorySelectedKeys: [],
                dailyProgressExportEditMode: false,
                dailyProgressExportDirtyDates: [],
                dailyProgressExportSaveError: '',
                dailyProgressNewItemForm: { code: '', name: '', unit: 'No' },
                dailyProgressContractorId: 'mangesh-sonwane',
                dailyProgressData: null,
                dailyProgressQuantities: {},
                dailyProgressManpower: { leader: 0, skilled: 0, unskilled: 0, tractor: 0, augur: 0, room: 0 },
                dailyProgressWorkItems: {},
                dailyProgressCustomWorkCatalog: [],
                dailyProgressWorkSearch: '',
                dailyProgressConcreteModal: false,
                dailyProgressConcreteConfig: null,
                dailyProgressRemarks: '',
                dailyProgressVersion: 0,
                dailyProgressEnteredFilterMode: 'today',
                dailyProgressEnteredCustomFrom: '',
                dailyProgressEnteredCustomTo: '',
                dailyProgressSearch: '',
                dailyProgressFilter: 'issued',
                dailyProgressDirty: false,
                dailyProgressBusy: false,
                dailyProgressLoading: false,
                dailyProgressLoadError: '',
                dailyProgressStockReady: false,
                dailyProgressModal: '',
                dailyProgressContractorDropdownOpen: false,
                dailyProgressContractorSearch: '',
                dailyProgressShareSearch: '',
                dailyProgressShareSelectedContractor: null,
                dailyProgressExportFrom: (function() {
                    const now = new Date();
                    const y = now.getFullYear();
                    const m = String(now.getMonth() + 1).padStart(2, '0');
                    return `${y}-${m}-01`;
                })(),
                dailyProgressExportTo: (function() {
                    const now = new Date();
                    const y = now.getFullYear();
                    const m = String(now.getMonth() + 1).padStart(2, '0');
                    const lastDay = new Date(y, now.getMonth() + 1, 0).getDate();
                    return `${y}-${m}-${String(lastDay).padStart(2, '0')}`;
                })(),
                dailyProgressExportPreset: 'current_month',
                dailyProgressExportFilter: 'active',
                dailyProgressExportRequireFresh: true,
                dailyProgressExportSearch: '',
                dailyProgressNewIssue: { date: '', itemId: '15', quantity: '', reference: '' },
                dailyProgressNewContractor: { name: '', project: 'Gadchiroli (T-10)', feeder: 'ANGARA', engineer: 'AMIT GOMASE' },
                contractorsList: JSON.parse(JSON.stringify(defaultContractorsList)),
                selectedContractorId: 'ranjeet_singh_lodhi',
                contractorMappingState: null,
                contractorForm: {
                    name: '',
                    pan: '',
                    gstin: '',
                    bankAccountName: '',
                    bankAccountNo: '',
                    bankIfsc: '',
                    bankName: '',
                    workOrderNo: '',
                    workOrderDate: '',
                    divisionName: '',
                    subDivName: '',
                    feederName: ''
                },
                toasts: [],
                companiesList: JSON.parse(JSON.stringify(defaultCompaniesList)),
                selectedCompanyId: 'ashoka_buildcon',
                projectMeta: {
                    projectName: 'RDSS T-10 GADCHIROLI',
                    contractorName: 'M/s Ranjeet Singh',
                    billNo: 'RSL/RA/02',
                    billDate: '2026-01-23',
                    contractValue: 48550000,
                    aaacDivisor: 3150
                },
                locations: [
                    { name: 'Location 1' }
                ],
                activityLocations: {},
                activities: (function() {
                    try {
                        const raw = localStorage.getItem('lk_billing_app_state_v10');
                        if (raw) {
                            const parsed = JSON.parse(raw);
                            if (parsed && parsed.activities && typeof parsed.activities === 'object' && Object.keys(parsed.activities).length > 0) {
                                if (typeof defaultActivities !== 'undefined') {
                                    Object.keys(defaultActivities).forEach(k => {
                                        const defLen = (defaultActivities[k] && defaultActivities[k].materials) ? defaultActivities[k].materials.length : 0;
                                        if (parsed.activities[k] && parsed.activities[k].materials && parsed.activities[k].materials.length > defLen) {
                                            parsed.activities[k] = JSON.parse(JSON.stringify(defaultActivities[k]));
                                        }
                                    });
                                }
                                if (typeof defaultActivities !== 'undefined' && parsed.activities['922'] && (!parsed.activities['922'].materials || parsed.activities['922'].materials.length !== (defaultActivities['922'] && defaultActivities['922'].materials ? defaultActivities['922'].materials.length : 18))) {
                                    parsed.activities['922'] = JSON.parse(JSON.stringify(defaultActivities['922']));
                                }
                                return parsed.activities;
                            }
                        }
                    } catch(e) {}
                    return typeof defaultActivities !== 'undefined' ? JSON.parse(JSON.stringify(defaultActivities)) : {};
                })(),
                masterAbstractList: typeof defaultMasterAbstract !== 'undefined' ? JSON.parse(JSON.stringify(defaultMasterAbstract)) : [],
                activityQuantities: {},
                invoiceData: typeof defaultInvoiceData !== 'undefined' ? JSON.parse(JSON.stringify(defaultInvoiceData)) : {},
                editingInvoiceRow: null, // jis invoice row me user type kar raha hai — sync isko skip karega
                editingSapKey: null, // mapping me jis SAP input par focus hai — sirf uska datalist render hoga (perf)
                quickSelectedActivityKey: '',
                selectedColumnLocIdx: null,
                showRightSidebar: true,
                historyStack: [],
                historyIndex: -1,
                isPerformingHistoryAction: false,
                newMaterial: {
                    no: '',
                    desc: '',
                    unit: 'No',
                    rate: 0,
                    codeSearch: '',
                    sapCode: ''
                },
                showExtraItemSuggest: false,
                showGDriveModal: false,
                showScriptCodeBox: false,
                gdriveWebhookUrl: (function() {
                    try {
                        const local = localStorage.getItem('billing_gdrive_webhook_url');
                        if (local && local.includes('/exec')) return local;
                    } catch(e) {}
                    return 'https://script.google.com/macros/s/AKfycbw495PuqtHzuCATbRHI3dgofeWKaMVyYrUhc0twCdf0EbaPwSlpA81i0ExHdny6MZQ/exec';
                })(),
                activeBillId: (function() {
                    try {
                        const id = localStorage.getItem('lk_billing_active_bill_id');
                        if (!id || id === 'main-billing-state' || id === 'latest') return '';
                        return id;
                    } catch(e) { return ''; }
                })(),
                savedBillsList: [],
                isLoadingBills: false,
                showSavedBillsModal: false,
                savedBillsModalTab: 'drive', // 'drive' | 'database' (Defaults to Google Drive!)
                gdriveFilesList: [],
                isLoadingDriveFiles: false,
                gdriveFilesError: '',
                gdriveRootFolderUrl: '',
                isParsingBillFile: false,
                openingDriveFileId: null,
                savedBillsSearchQuery: '',
                showNewBillModal: false,
                newBillForm: {
                    billNo: '',
                    raNo: '',
                    billDate: '',
                    projectName: '',
                    selectedContractorId: 'ranjeet_singh_lodhi',
                    selectedCompanyId: 'ashoka_buildcon',
                    mode: 'copy_master'
                }
            };
        },

        computed: {
            cloudProviderName() {
                return ({ firebase: 'Firebase Firestore', mongodb: 'MongoDB', 'visual-fixture': 'Local visual preview' })[this.cloudProvider] || 'Cloud service';
            },
            isAllDashboardBillsSelected() {
                const list = (this.savedBillsList && this.savedBillsList.length ? this.savedBillsList.slice(0, 8) : []);
                if (list.length === 0) return false;
                const sel = this.selectedDashboardBillIds || [];
                return list.every(b => sel.includes(b.dataId));
            },
            appsScriptRawCode() { return window.APPS_SCRIPT_SOURCE_CODE || ""; },
            currentPoleSchedule() {
                return typeof this.getCurrentPoleSchedule === 'function' ? this.getCurrentPoleSchedule() : { title: 'Pole Schedule', materials: [] };
            },
            currentPoleScheduleMaterials() {
                return typeof this.getFilteredPoleScheduleMaterials === 'function' ? this.getFilteredPoleScheduleMaterials() : [];
            },
            currentPoleScheduleRateLinks() {
                const schedule = this.getCurrentPoleSchedule();
                return (schedule.materials || []).map(item => this.getPoleScheduleRateLink(item, this.selectedPoleScheduleKey));
            },
            poleScheduleTotals() {
                return typeof this.getPoleScheduleTotals === 'function' ? this.getPoleScheduleTotals() : { totalQty: 0, totalAmt100: 0, totalAmtStage1: 0 };
            },
            filteredPoleScheduleTotals() {
                return typeof this.getFilteredPoleScheduleTotals === 'function' ? this.getFilteredPoleScheduleTotals() : { totalQty: 0, totalAmt100: 0, totalAmtStage1: 0, count: 0 };
            },
            isPoleScheduleFilterActive() {
                return (this.poleScheduleFilterQty && this.poleScheduleFilterQty !== 'ALL') ||
                       (this.poleScheduleFilterSap && this.poleScheduleFilterSap !== 'ALL') ||
                       (this.poleScheduleFilterUnit && this.poleScheduleFilterUnit !== 'ALL') ||
                       (this.poleScheduleSearchQuery && this.poleScheduleSearchQuery.trim() !== '') ||
                       (this.poleScheduleColumnFilters && Object.keys(this.poleScheduleColumnFilters).some(k => this.poleScheduleColumnFilters[k])) ||
                       (this.poleScheduleSortCol !== null);
            },
            hasDriveConnected() {
                const raw = (this.gdriveWebhookUrl || '').trim()
                    || localStorage.getItem('billing_gdrive_webhook_url')
                    || (this.projectMeta && this.projectMeta.gdriveWebhookUrl)
                    || '';
                const u = raw.replace(/^["']|["']$/g, '');
                return !!(u && (u.startsWith('https://script.google.com/') || u.startsWith('script.google.com/')) && u.includes('/exec'));
            },
            effectiveBillNo() {
                return (this.invoiceData && this.invoiceData.invoiceNo) || (this.projectMeta && this.projectMeta.billNo) || '';
            },
            effectiveRaNo() {
                if (this.projectMeta && this.projectMeta.raNo) {
                    return String(this.projectMeta.raNo).trim();
                }
                const b = (this.invoiceData && this.invoiceData.invoiceNo) || (this.projectMeta && this.projectMeta.billNo) || '';
                const m = b.match(/(?:RA|BILL)[\s\/\-_]*(\d+[A-Za-z0-9\-_]*)/i);
                if (m && m[1]) return m[1];
                if (/^\d+$/.test(b.trim())) return b.trim();
                return '';
            },
            filteredSavedBills() {
                const list = this.savedBillsList || [];
                const q = (this.savedBillsSearchQuery || '').trim().toLowerCase();
                if (!q) return list;
                return list.filter(b => {
                    const no = String(b.billNo || '').toLowerCase();
                    const c = String(b.contractorName || '').toLowerCase();
                    const p = String(b.projectName || '').toLowerCase();
                    const d = String(b.billDate || '').toLowerCase();
                    return no.includes(q) || c.includes(q) || p.includes(q) || d.includes(q);
                });
            },
            filteredGdriveFiles() {
                const list = this.gdriveFilesList || [];
                const q = (this.savedBillsSearchQuery || '').trim().toLowerCase();
                if (!q) return list;
                return list.filter(f => {
                    const n = String(f.name || '').toLowerCase();
                    const c = String(f.contractor || '').toLowerCase();
                    return n.includes(q) || c.includes(q);
                });
            },
            totalMappedItemsCount() {
                let total = 0;
                if (this.activities) {
                    Object.values(this.activities).forEach(act => {
                        if (act.materials) total += act.materials.length;
                    });
                }
                return total;
            },
            filteredMappingMasterList() {
                let list = [];
                Object.keys(this.activities).forEach(actKey => {
                    if (this.mappingActivityFilter !== 'ALL' && this.mappingActivityFilter !== actKey) return;
                    const act = this.activities[actKey];
                    if (act && act.materials) {
                        act.materials.forEach(m => {
                            // Ensure sapItems array exists on each material (hamesha kam se kam 1 item render ho taaki mapping input dikhe)
                            if (!m.sapItems || m.sapItems.length === 0) {
                                m.sapItems = [{
                                    code: m.itemCode || '',
                                    desc: m.sapDescription || '',
                                    uom: m.sapUom || m.unit || 'No',
                                    qty: 1,
                                    docHeader: m.docHeader || '0031006347'
                                }];
                            } else {
                                m.sapItems.forEach(s => {
                                    if (s.isManual) {
                                        if (s.manualQty === undefined || s.manualQty === null || s.manualQty === '') {
                                            s.manualQty = (s.qty !== undefined && s.qty !== null && s.qty !== '') ? s.qty : 1;
                                        } else {
                                            const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(s.manualQty) : s.manualQty;
                                            const n = Number(evalVal);
                                            s.manualQty = isNaN(n) ? 0 : n;
                                        }
                                    } else {
                                        if (s.qty === undefined || s.qty === null || s.qty === '') s.qty = 1;
                                        else {
                                            const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(s.qty) : s.qty;
                                            const n = Number(evalVal);
                                            s.qty = isNaN(n) ? 1 : n;
                                        }
                                    }
                                });
                            }
                            list.push({
                                actKey: actKey,
                                actTitle: act.title,
                                item: m
                            });
                        });
                    }
                });
                // ⚡ Include Pole Schedule materials in Material Mapping list
                if (this.poleSchedules) {
                    const psKeys = Object.keys(this.poleSchedules);
                    psKeys.forEach(psKey => {
                        const filterKey = 'PS_' + psKey;
                        if (this.mappingActivityFilter !== 'ALL' && this.mappingActivityFilter !== filterKey) return;
                        const sched = this.poleSchedules[psKey];
                        if (sched && Array.isArray(sched.materials)) {
                            sched.materials.forEach((m, mIdx) => {
                                if (m.isSection || m.isSpan) return;
                                if (typeof this.isPoleScheduleConcreteBreakdownItem === 'function' && this.isPoleScheduleConcreteBreakdownItem(m)) return;
                                if (!m.sapItems || m.sapItems.length === 0) {
                                    m.sapItems = [{
                                        code: m.itemCode || '',
                                        desc: m.sapDescription || m.desc || '',
                                        uom: m.sapUom || m.unit || 'No',
                                        qty: 1,
                                        docHeader: m.docHeader || '0031006347'
                                    }];
                                }
                                list.push({
                                    actKey: 'PS ' + psKey,
                                    actTitle: sched.title || ('Pole Schedule ' + psKey),
                                    item: m,
                                    isPoleSchedule: true,
                                    poleScheduleKey: psKey,
                                    origIndex: mIdx
                                });
                            });
                        }
                    });
                }

                if (!this.mappingSearchQuery) return list;
                const q = this.mappingSearchQuery.toLowerCase();
                return list.filter(r => {
                    const m = r.item;
                    const descMatch = m.desc && m.desc.toLowerCase().includes(q);
                    const actMatch = r.actKey && r.actKey.toLowerCase().includes(q);
                    const codeMatch = m.itemCode && String(m.itemCode).toLowerCase().includes(q);
                    const sapDescMatch = m.sapDescription && String(m.sapDescription).toLowerCase().includes(q);
                    const sapMatch = (m.sapItems || []).some(s =>
                        (s.code && s.code.toLowerCase().includes(q)) ||
                        (s.desc && s.desc.toLowerCase().includes(q)) ||
                        (s.docHeader && s.docHeader.toLowerCase().includes(q))
                    );
                    return descMatch || actMatch || codeMatch || sapDescMatch || sapMatch;
                });
            },
            // 📚 SAP Master editor ka filtered list — same object references (edit direct master par)
            filteredSapMasterList() {
                const list = Array.isArray(this.sapMaterialsMaster) ? this.sapMaterialsMaster : [];
                const q = String(this.sapMasterSearch || '').trim().toLowerCase();
                if (!q) return list;
                return list.filter(s =>
                    (s.code && String(s.code).toLowerCase().includes(q)) ||
                    (s.desc && String(s.desc).toLowerCase().includes(q)) ||
                    (s.uom && String(s.uom).toLowerCase().includes(q))
                );
            },
            pivotReconciliationData() {
                const _rev = this.recoRevision;
                const _asOn = this.stockAsOnDate;
                const sapMap = {}; // mapping by sap code
                const allActivityKeys = new Set();
                
                if (this.sapMaterialsMaster) {
                    this.sapMaterialsMaster.forEach(sap => {
                        sapMap[sap.code] = {
                            code: sap.code,
                            desc: sap.desc,
                            uom: sap.uom,
                            totalQty: 0,
                            sapIssuedQty: 0,
                            sapGrossIssue: 0,
                            sapMrnReturn: 0,
                            sapNetIssue: 0,
                            activities: {}
                        };
                    });
                }

                // ⚡ Auto-sync SAP Stock Issues for active contractor / work order
                const sharedIssueStock = typeof this.getReconciliationIssueStock === 'function';
                const contractorSap = sharedIssueStock ? this.getReconciliationIssueStock() : (typeof this.getContractorSapIssues === 'function' ? this.getContractorSapIssues() : null);
                const sapIssuesMap = (contractorSap && contractorSap.materials) || {};

                // Pre-populate / inject all issued materials from SAP stock for this contractor
                Object.keys(sapIssuesMap).forEach(matCode => {
                    const sItem = sapIssuesMap[matCode];
                    const numQty = Number(sItem.issuedQty || sItem.netIssue || 0);
                    const grossQty = Number(sItem.grossIssue !== undefined ? sItem.grossIssue : numQty);
                    const mrnQty = Number(sItem.mrnReturn !== undefined ? sItem.mrnReturn : 0);
                    const netQty = Number(sItem.netIssue !== undefined ? sItem.netIssue : numQty);
                    if (!sapMap[matCode]) {
                        sapMap[matCode] = {
                            code: matCode,
                            desc: sItem.desc || matCode,
                            uom: sItem.uom || 'No',
                            totalQty: 0,
                            sapIssuedQty: numQty,
                            sapGrossIssue: grossQty,
                            sapMrnReturn: mrnQty,
                            sapNetIssue: netQty,
                            activities: {}
                        };
                    } else {
                        if (sItem.uom) sapMap[matCode].uom = sItem.uom;
                        sapMap[matCode].sapIssuedQty = numQty;
                        sapMap[matCode].sapGrossIssue = grossQty;
                        sapMap[matCode].sapMrnReturn = mrnQty;
                        sapMap[matCode].sapNetIssue = netQty;
                    }
                });

                // 📋 Auto-sync Contractor Old Reconciliation (Purana Reco baseline / custom upload)
                const contractorOldReco = !sharedIssueStock && typeof this.getContractorOldReco === 'function' ? this.getContractorOldReco() : null;
                const oldRecoMats = (contractorOldReco && contractorOldReco.materials) || {};

                Object.keys(oldRecoMats).forEach(matCode => {
                    const oItem = oldRecoMats[matCode];
                    const oNet = _asOn ? 0 : Number(oItem.netIssue !== undefined ? oItem.netIssue : (oItem.issuedQty || 0));
                    const oGross = _asOn ? 0 : Number(oItem.grossIssue !== undefined ? oItem.grossIssue : oNet);
                    const oMrn = _asOn ? 0 : Number(oItem.mrnReturn !== undefined ? oItem.mrnReturn : 0);

                    if (!sapMap[matCode]) {
                        sapMap[matCode] = {
                            code: matCode,
                            desc: oItem.desc || oItem.description || matCode,
                            uom: oItem.uom || oItem.unit || 'No',
                            totalQty: 0,
                            sapIssuedQty: oNet,
                            sapGrossIssue: oGross,
                            sapMrnReturn: oMrn,
                            sapNetIssue: oNet,
                            activities: {}
                        };
                    } else if (!sapIssuesMap[matCode]) {
                        if (oItem.uom || oItem.unit) sapMap[matCode].uom = oItem.uom || oItem.unit;
                        // Sirf tabhi issue update karo jab SAP stock dump me ye code na ho
                        if (this.hasCustomOldReco || oNet > 0 || oGross > 0 || oMrn > 0) {
                            sapMap[matCode].sapGrossIssue = oGross;
                            sapMap[matCode].sapMrnReturn = oMrn;
                            sapMap[matCode].sapNetIssue = oNet;
                            sapMap[matCode].sapIssuedQty = oNet;
                        }
                    }
                });

                // ⚡ Process all activities including Pole Schedules
                const candidateActKeys = new Set([
                    ...Object.keys(this.activities || {}),
                    ...Object.keys(this.poleSchedules || {}),
                    ...Object.keys(this.poleScheduleQuantities || {})
                ]);
                const hasScheduleQty = key => Object.values(this.poleScheduleQuantities && this.poleScheduleQuantities[key] || {}).some(row =>
                    Object.values(row || {}).some(raw => { const n = Number(typeof this.evalGridFormula === 'function' ? this.evalGridFormula(String(raw)) : raw); return !isNaN(n) && n !== 0; }));

                candidateActKeys.forEach(actKey => {
                    // 🛡️ Departmental Bill is strictly unlinked from Contractor Reconciliation:
                    // "isko kisi se bhi link nahi karna hai bas item issue ke acording mapping check karna hai"
                    if (/^dept_/i.test(String(actKey)) || this.poleSchedules?.[actKey]?.isDepartmental) return;
                    const columnKey = typeof this.getPoleScheduleActivityKey === 'function' ? this.getPoleScheduleActivityKey(actKey) : actKey;
                    // Alias schedules are reconciled directly below. Do not add
                    // their combined activity quantities a second time.
                    if (!hasScheduleQty(actKey) && [...candidateActKeys].some(other => other !== actKey && other.toLowerCase() === actKey.toLowerCase() && hasScheduleQty(other))) return;

                    // Check if this activity has Pole Schedule entries
                    const qMatrix = this.poleScheduleQuantities && this.poleScheduleQuantities[actKey];
                    let hasPsQty = false;
                    if (qMatrix) {
                        for (const lIdx in qMatrix) {
                            const row = qMatrix[lIdx];
                            if (row) {
                                for (const mIdx in row) {
                                    const raw = row[mIdx];
                                    if (raw !== '' && raw !== null && raw !== undefined) {
                                        const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
                                        if (!isNaN(n) && n !== 0) { hasPsQty = true; break; }
                                    }
                                }
                            }
                            if (hasPsQty) break;
                        }
                    }

                    if (hasPsQty) {
                        // Direct Pole Schedule Reconciliation processing
                        const sched = (this.poleSchedules && this.poleSchedules[actKey] && Array.isArray(this.poleSchedules[actKey].materials) && this.poleSchedules[actKey].materials.length > 0)
                            ? this.poleSchedules[actKey]
                            : ((typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[actKey]) ? defaultPoleSchedules[actKey] : null);
                        if (sched && Array.isArray(sched.materials)) {
                            sched.materials.forEach((m, mIdx) => {
                                if (m.isSection || m.isSpan) return;
                                let itemTotalQty = 0;
                                if (typeof this.isPoleScheduleConcreteBreakdownItem === 'function' && this.isPoleScheduleConcreteBreakdownItem(m)) return;
                                for (const lIdx in qMatrix) {
                                    const raw = qMatrix[lIdx] && qMatrix[lIdx][mIdx];
                                    if (raw !== '' && raw !== null && raw !== undefined) {
                                        const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
                                        if (!isNaN(n)) itemTotalQty += n;
                                    }
                                }

                                if (itemTotalQty === 0) return;

                                // Read SAP items safely without mutating material state in computed getter
                                let sItems = (m.sapItems && m.sapItems.length > 0) ? m.sapItems : [];
                                const defSched = (typeof defaultPoleSchedules !== 'undefined') ? defaultPoleSchedules[actKey] : null;
                                const normPsDesc = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
                                const mDescNorm = normPsDesc(m.desc);
                                const defMats = (defSched && Array.isArray(defSched.materials)) ? defSched.materials : [];
                                const byIdx = defMats[mIdx];
                                const defMat = (byIdx && (!mDescNorm || normPsDesc(byIdx.desc) === mDescNorm))
                                    ? byIdx
                                    : (mDescNorm ? defMats.find(dm => dm && !dm.isSection && normPsDesc(dm.desc) === mDescNorm) : null);
                                const mItemCode = m.itemCode || (defMat && defMat.itemCode);
                                const mSapDesc = m.sapDescription || (defMat && defMat.sapDescription) || m.desc || mItemCode;
                                const mSapUom = m.sapUom || (defMat && defMat.sapUom) || m.unit || 'No';

                                if (sItems.length === 0 && defMat && defMat.sapItems && defMat.sapItems.length > 0) {
                                    sItems = defMat.sapItems;
                                } else if (sItems.length === 0 && mItemCode && mItemCode !== 'N/A' && mItemCode !== '—') {
                                    sItems = [{
                                        code: mItemCode,
                                        desc: mSapDesc,
                                        uom: mSapUom,
                                        qty: 1
                                    }];
                                }
                                // Generated concrete totals without a SAP code use
                                // their linked activity's concrete component once.
                                if (!m.itemCode && !sItems.some(s => s && s.code) && typeof this.isPoleScheduleConcreteItem === 'function' && this.isPoleScheduleConcreteItem(m) && typeof this.getPoleScheduleActivityLink === 'function') {
                                    const targetNo = this.getPoleScheduleActivityLink(m, actKey);
                                    const target = (typeof this.getPoleScheduleActivityMaterials === 'function' ? this.getPoleScheduleActivityMaterials(actKey) : []).find(row => String(row.no) === targetNo);
                                    if (target) sItems = target.sapItems && target.sapItems.length ? target.sapItems : (target.itemCode ? [{ code: target.itemCode, desc: target.sapDescription || target.desc, uom: target.sapUom || target.unit, qty: 1 }] : []);
                                }

                                sItems.forEach(s => {
                                    if (!s.code || s.code === 'N/A' || s.code === '—') return;
                                    allActivityKeys.add(columnKey);

                                    if (!sapMap[s.code]) {
                                        const sStockItem = sapIssuesMap[s.code] || {};
                                        const numQty = Number(sStockItem.issuedQty || sStockItem.netIssue || 0);
                                        sapMap[s.code] = {
                                            code: s.code,
                                            desc: s.desc || m.sapDescription || m.desc || s.code,
                                            uom: s.uom || m.sapUom || m.unit || 'No',
                                            totalQty: 0,
                                            sapIssuedQty: numQty,
                                            sapGrossIssue: Number(sStockItem.grossIssue !== undefined ? sStockItem.grossIssue : numQty),
                                            sapMrnReturn: Number(sStockItem.mrnReturn || 0),
                                            sapNetIssue: Number(sStockItem.netIssue !== undefined ? sStockItem.netIssue : numQty),
                                            activities: {}
                                        };
                                    }

                                    let finalQty = 0;
                                    if (s.isManual) {
                                        const mRaw = (s.manualQty !== undefined && s.manualQty !== null && s.manualQty !== '') ? s.manualQty : ((s.qty !== undefined && s.qty !== null && s.qty !== '') ? s.qty : 1);
                                        const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(mRaw) : mRaw;
                                        const mq = Number(evalVal);
                                        finalQty = isNaN(mq) ? 0 : mq;
                                    } else {
                                        const qRaw = (s.qty !== undefined && s.qty !== null && s.qty !== '') ? s.qty : 1;
                                        const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(qRaw) : qRaw;
                                        let _mq = Number(evalVal);
                                        const mappingSheetQty = (isNaN(_mq) || _mq <= 0) ? 1 : _mq;
                                        const _bw = (typeof this.nutBoltWeightForCode === 'function') ? this.nutBoltWeightForCode(s.code) : 0;
                                        const _conv = (_bw > 0 && typeof this.nutBoltTargetUnitKg === 'function' && this.nutBoltTargetUnitKg(m)) ? _bw : 0;
                                        finalQty = _conv ? (itemTotalQty * mappingSheetQty / _conv) : (itemTotalQty * mappingSheetQty);

                                        // ⚡ PAIR UNIT CONVERSION: If item is in Pair and SAP UOM is NO / NOS, 1 Pair = 2 Nos
                                        const sapUomUpper = String((sapMap[s.code] && sapMap[s.code].uom) || s.uom || m.sapUom || '').toUpperCase();
                                        const isPairSource = /\b(pair|pairs|pr|prs)\b/i.test(String(m.unit || '')) ||
                                                             /\b(pair|pairs|pr|prs)\b/i.test(String(m.desc || ''));
                                        const isPairTarget = /\b(pair|pairs|pr|prs)\b/i.test(sapUomUpper);
                                        if (isPairSource && !isPairTarget) {
                                            finalQty = finalQty * 2;
                                        }
                                        if (typeof this.getRecoUnitDivisor === 'function') finalQty /= this.getRecoUnitDivisor(m, s, sapMap[s.code].uom);
                                    }
                                    const targetSapUom = sapMap[s.code].uom;
                                    const isKmTarget = typeof this.isRecoKmUnit === 'function' && this.isRecoKmUnit(targetSapUom);
                                    const itemRoundMode = (s.roundMode && s.roundMode !== 'default') ? s.roundMode : (this.mappingRoundMode || 'none');
                                    if (!isKmTarget && itemRoundMode && itemRoundMode !== 'none' && typeof this.applyRoundValue === 'function') {
                                        finalQty = this.applyRoundValue(finalQty, itemRoundMode);
                                    }

                                    finalQty = typeof this.roundRecoQuantity === 'function' ? this.roundRecoQuantity(finalQty, targetSapUom) : Math.round(finalQty * 100) / 100;
                                    sapMap[s.code].totalQty += finalQty;

                                    if (!sapMap[s.code].activities[columnKey]) {
                                        sapMap[s.code].activities[columnKey] = 0;
                                    }
                                    sapMap[s.code].activities[columnKey] += finalQty;
                                });
                            });
                        }
                    } else {
                        // Standard Activity Billing path
                        const act = this.activities && this.activities[columnKey];
                        if (act && act.materials) {
                            act.materials.forEach((m, mIdx) => {
                                let activitySheetQty = 0;
                                const qMatrix = (this.activityQuantities && this.activityQuantities[actKey]) || [];
                                const numLocs = (typeof this.getActLocations === 'function' && this.getActLocations(actKey).length) || 1;
                                for (let locIdx = 0; locIdx < numLocs; locIdx++) {
                                    const val = (qMatrix[locIdx] && qMatrix[locIdx][mIdx] !== undefined && qMatrix[locIdx][mIdx] !== '')
                                        ? parseFloat(qMatrix[locIdx][mIdx])
                                        : 0;
                                    activitySheetQty += val;
                                }


                                let actSapItems = (m.sapItems && m.sapItems.length > 0) ? m.sapItems : [];
                                if (actSapItems.length === 0 && m.itemCode && m.itemCode !== 'N/A' && m.itemCode !== '—') {
                                    actSapItems = [{
                                        code: m.itemCode,
                                        desc: m.sapDescription || m.desc || m.itemCode,
                                        uom: m.sapUom || m.unit || 'No',
                                        qty: 1
                                    }];
                                }

                                if (actSapItems.length > 0) {
                                    actSapItems.forEach(s => {
                                        if (!s.code) return;
                                        allActivityKeys.add(columnKey);

                                        if (!sapMap[s.code]) {
                                            const sStockItem = sapIssuesMap[s.code] || {};
                                            const numQty = Number(sStockItem.issuedQty || sStockItem.netIssue || 0);
                                            sapMap[s.code] = {
                                                code: s.code,
                                                desc: s.desc || m.sapDescription || m.desc || s.code,
                                                uom: s.uom || m.sapUom || m.unit || 'No',
                                                totalQty: 0,
                                                sapIssuedQty: numQty,
                                                sapGrossIssue: Number(sStockItem.grossIssue !== undefined ? sStockItem.grossIssue : numQty),
                                                sapMrnReturn: Number(sStockItem.mrnReturn || 0),
                                                sapNetIssue: Number(sStockItem.netIssue !== undefined ? sStockItem.netIssue : numQty),
                                                activities: {}
                                            };
                                        }

                                        let finalQty = 0;
                                        if (s.isManual) {
                                            const mRaw = (s.manualQty !== undefined && s.manualQty !== null && s.manualQty !== '') ? s.manualQty : ((s.qty !== undefined && s.qty !== null && s.qty !== '') ? s.qty : 1);
                                            const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(mRaw) : mRaw;
                                            const mq = Number(evalVal);
                                            finalQty = isNaN(mq) ? 0 : mq;
                                        } else {
                                            const qRaw = (s.qty !== undefined && s.qty !== null && s.qty !== '') ? s.qty : 1;
                                            const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(qRaw) : qRaw;
                                            let _mq = Number(evalVal);
                                            const mappingSheetQty = (isNaN(_mq) || _mq <= 0) ? 1 : _mq;
                                            const _bw = (typeof this.nutBoltWeightForCode === 'function') ? this.nutBoltWeightForCode(s.code) : 0;
                                            const _conv = (_bw > 0 && typeof this.nutBoltTargetUnitKg === 'function' && this.nutBoltTargetUnitKg(m)) ? _bw : 0;
                                            finalQty = _conv ? (activitySheetQty * mappingSheetQty / _conv) : (activitySheetQty * mappingSheetQty);

                                            // ⚡ PAIR UNIT CONVERSION: If item is in Pair and SAP UOM is NO / NOS, 1 Pair = 2 Nos
                                            const sapUomUpper = String((sapMap[s.code] && sapMap[s.code].uom) || s.uom || m.sapUom || '').toUpperCase();
                                            const isPairSource = /\b(pair|pairs|pr|prs)\b/i.test(String(m.unit || '')) ||
                                                                 /\b(pair|pairs|pr|prs)\b/i.test(String(m.desc || ''));
                                            const isPairTarget = /\b(pair|pairs|pr|prs)\b/i.test(sapUomUpper);
                                            if (isPairSource && !isPairTarget) {
                                                finalQty = finalQty * 2;
                                            }
                                            if (typeof this.getRecoUnitDivisor === 'function') finalQty /= this.getRecoUnitDivisor(m, s, sapMap[s.code].uom);
                                        }
                                        const targetSapUom = sapMap[s.code].uom;
                                        const isKmTarget = typeof this.isRecoKmUnit === 'function' && this.isRecoKmUnit(targetSapUom);
                                        const itemRoundMode = (s.roundMode && s.roundMode !== 'default') ? s.roundMode : (this.mappingRoundMode || 'none');
                                        if (!isKmTarget && itemRoundMode && itemRoundMode !== 'none' && typeof this.applyRoundValue === 'function') {
                                            finalQty = this.applyRoundValue(finalQty, itemRoundMode);
                                        }

                                        finalQty = typeof this.roundRecoQuantity === 'function' ? this.roundRecoQuantity(finalQty, targetSapUom) : Math.round(finalQty * 100) / 100;
                                        sapMap[s.code].totalQty += finalQty;

                                        if (!sapMap[s.code].activities[columnKey]) {
                                            sapMap[s.code].activities[columnKey] = 0;
                                        }
                                        sapMap[s.code].activities[columnKey] += finalQty;
                                    });
                                }
                            });
                        }
                    }
                });

                const columns = Array.from(allActivityKeys).sort((a, b) => parseInt(a) - parseInt(b));
                const hasCustomEdits = (this.customOldRecoEdits && Object.keys(this.customOldRecoEdits).length > 0);
                const rows = Object.values(sapMap)
                    .map(row => {
                        if (typeof this.roundRecoQuantity === 'function') {
                            row.totalQty = this.roundRecoQuantity(row.totalQty, row.uom);
                            Object.keys(row.activities).forEach(key => { row.activities[key] = this.roundRecoQuantity(row.activities[key], row.uom); });
                        }
                        return row;
                    })
                    .filter(row => 
                        row.totalQty !== 0 || 
                        Object.keys(row.activities).length > 0 || 
                        (row.sapIssuedQty && row.sapIssuedQty !== 0) || 
                        (row.sapGrossIssue && row.sapGrossIssue !== 0) ||
                        (row.sapNetIssue && row.sapNetIssue !== 0) ||
                        ((typeof this.getPrevReconQty === 'function') && this.getPrevReconQty(row.code) > 0) ||
                        (hasCustomEdits && (typeof this.hasAnyRecoQty === 'function') && this.hasAnyRecoQty(row.code))
                    )
                    .sort((a, b) => a.code.localeCompare(b.code));
                
                return { columns, rows };
            },
            // ↩️ Invoice par jo activity add hain, wahi (actKey seedha ya desc se match)
            reverseInvoiceActKeys() {
                const out = [];
                const items = (this.invoiceData && this.invoiceData.items) || [];
                const actKeys = Object.keys(this.activities || {});
                items.forEach(it => {
                    if (it.actKey && this.activities[it.actKey] && out.indexOf(it.actKey) === -1) {
                        out.push(it.actKey);
                    } else if (it.desc) {
                        // Sakht match: "Activity 907 : ...", "907: ..." ya "907 ..." se shuru ho tabhi
                        const k = actKeys.find(k => it.desc.startsWith('Activity ' + k) || it.desc.startsWith(k + ':') || it.desc.startsWith(k + ' '));
                        if (k && out.indexOf(k) === -1) out.push(k);
                    }
                });
                return out;
            },
            // ↩️ Reverse columns: invoice wali activity × uski locations (907 me 2 location to 907 do baar)
            // 📍 Location scope ka samman — sirf wahi location jo is activity me dikhti hai
            reconColumns() {
                return (this.pivotReconciliationData && this.pivotReconciliationData.columns) || [];
            },
            reverseReconColumns() {
                if (!this.reverseEntry) return [];
                const out = [];
                this.reverseInvoiceActKeys.forEach(actKey => {
                    this.getActLocations(actKey).forEach((loc, locIdx) => {
                        out.push({ key: actKey + '__' + locIdx, actKey, locIdx });
                    });
                });
                return out;
            },
            reconColCount() {
                try {
                    if (this.reverseEntry) return (this.reverseReconColumns && this.reverseReconColumns.length) || 0;
                    return (this.pivotReconciliationData && this.pivotReconciliationData.columns && this.pivotReconciliationData.columns.length) || 0;
                } catch(e) {
                    return 0;
                }
            },
            // Detail view: chuni activity me dikhne wali locations (global idx ke sath)
            visibleDetailLocs() {
                return this.getActLocations(this.selectedActivityKey).map((loc, idx) => ({ loc, idx }));
            },
            // ↩️ Reverse rows: invoice wali activity me jude (add kiye) material hi — poora master nahi
            reverseShownCodes() {
                const set = [];
                const self = this;
                this.reverseInvoiceActKeys.forEach(actKey => {
                    const act = self.activities[actKey];
                    if (act && act.materials) act.materials.forEach((m, mIdx) => {
                        if (!m.sapItems || !m.sapItems.length) {
                            if (typeof self.ensureMaterialSap === 'function') self.ensureMaterialSap(m, mIdx);
                        }
                        if (m.sapItems) m.sapItems.forEach(s => {
                            if (s.code && set.indexOf(s.code) === -1) set.push(s.code);
                        });
                    });
                });
                const sapStock = this.currentContractorSap;
                if (sapStock && sapStock.materials) {
                    Object.keys(sapStock.materials).forEach(code => {
                        if (set.indexOf(code) === -1) set.push(code);
                    });
                }
                const oldReco = (typeof this.getContractorOldReco === 'function') ? this.getContractorOldReco() : null;
                if (oldReco && oldReco.materials) {
                    Object.keys(oldReco.materials).forEach(code => {
                        if (set.indexOf(code) === -1) set.push(code);
                    });
                }
                return set;
            },
            
            currentContractorSap() {
                const _rev = this.recoRevision;
                const _cust = this.hasCustomStock;
                const _meta = this.customStockMeta;
                const _asOn = this.stockAsOnDate;
                return (typeof this.getContractorSapIssues === 'function') ? this.getContractorSapIssues() : null;
            },
            currentContractorSapInfo() {
                const s = this.currentContractorSap;
                if (!s) return '';
                if (s.docHeader) return (s.contractorName || 'Contractor') + ' (WO: ' + s.docHeader + ')';
                if (s.contractorName) return s.contractorName;
                return 'SAP Stock Synced';
            },
            currentContractorSapCount() {
                const s = this.currentContractorSap;
                return s && s.materials ? Object.keys(s.materials).length : 0;
            },
            todayDateStr() {
                const d = new Date();
                const yr = d.getFullYear();
                const mo = String(d.getMonth() + 1).padStart(2, '0');
                const da = String(d.getDate()).padStart(2, '0');
                return `${yr}-${mo}-${da}`;
            },
            stockUpdatedDate() {
                const _rev = this.recoRevision;
                const _cust = this.hasCustomStock;
                const s = window.ContractorSapStock;
                if (!s || !s.meta) return '';
                const raw = s.meta.uploadedAt || s.meta.generatedAt || s.meta.stockDate;
                if (!raw) return '';
                try {
                    const d = new Date(raw);
                    if (!isNaN(d.getTime())) {
                        const day = String(d.getDate()).padStart(2, '0');
                        const mon = String(d.getMonth() + 1).padStart(2, '0');
                        const yr = d.getFullYear();
                        return `${day}-${mon}-${yr}`;
                    }
                } catch(e) {}
                return String(raw).slice(0, 10);
            },

            // Daily Progress Computed Properties
            dailyProgressSeedItems() {
                const base = (window.DailyProgressSeed && window.DailyProgressSeed.items) || [];
                const custom = (this.dailyProgressData && Array.isArray(this.dailyProgressData.customItems)) ? this.dailyProgressData.customItems : [];
                const combined = [...base, ...custom].map(item => ({ ...item }));
                // Also include any issued SAP material codes for the active contractor that aren't in the static seed
                const cid = this.dailyProgressContractorId;
                const sapRoot = (typeof window !== 'undefined' && (window.ContractorSapStock || window.__customSapStock || window.DefaultContractorSapStock)) || null;
                if (cid && sapRoot && sapRoot.byContractorNorm) {
                    const _rev = this.recoRevision;
                    const team = this.dailyProgressActiveContractor;
                    const normFn = s => String(s || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
                    const candidateKeys = new Set([normFn(cid), normFn(team && team.name)].filter(Boolean));
                    const knownCodes = new Set(combined.map(it => String(it.code || '').trim()).filter(Boolean));
                    let nextRow = combined.reduce((m, it) => Math.max(m, Number(it.row) || 0), 415);
                    for (const [k, block] of Object.entries(sapRoot.byContractorNorm)) {
                        if (!block || !block.materials) continue;
                        if (!candidateKeys.has(normFn(k)) && !candidateKeys.has(normFn(block.contractorName))) continue;
                        for (const [code, mat] of Object.entries(block.materials)) {
                            const cleanCode = String(code || (mat && mat.code) || '').trim();
                            if (!cleanCode) continue;
                            if (knownCodes.has(cleanCode)) {
                                // Keep stable entry IDs while matching the stock description.
                                for (const item of combined) {
                                    if (String(item.code || '').trim() === cleanCode && mat?.desc) item.name = mat.desc;
                                }
                                continue;
                            }
                            if (Number((mat && (mat.netIssue !== undefined ? mat.netIssue : mat.issuedQty)) || 0) <= 0) continue;
                            knownCodes.add(cleanCode);
                            nextRow++;
                            combined.push({
                                id: 'sap_' + cleanCode,
                                row: nextRow,
                                code: cleanCode,
                                name: (mat && mat.desc) || ('SAP ' + cleanCode),
                                unit: (mat && mat.uom) || 'NO',
                                custom: true
                            });
                        }
                    }
                }
                return typeof this.getDailyProgressExportMaterials === 'function'
                    ? this.getDailyProgressExportMaterials(combined, this.dailyProgressDate) : combined;
            },
            dailyProgressActiveContractor() {
                const list = this.dailyProgressContractors || [];
                const cid = this.dailyProgressContractorId;
                if (!list.length) return null;
                if (!cid) return list[0] || null;
                const normFn = str => String(str || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
                const targetNorm = normFn(cid);
                return list.find(c => c.id === cid || normFn(c.id) === targetNorm || normFn(c.name) === targetNorm) || list[0] || null;
            },
            dailyProgressContractors() {
                const sapStock = (typeof window !== 'undefined' && (window.ContractorSapStock || window.__customSapStock || window.DefaultContractorSapStock)) || null;
                if (sapStock && sapStock.byContractorNorm && Object.keys(sapStock.byContractorNorm).length > 0) {
                    const defMap = new Map();
                    if (Array.isArray(this.contractorsList)) {
                        this.contractorsList.forEach(c => {
                            const n = String(c.id || c.name || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
                            if (n && !defMap.has(n)) defMap.set(n, c);
                        });
                    }
                    const seenNorms = new Set();
                    const list = [];
                    const normFn = str => String(str || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
                    for (const [key, b] of Object.entries(sapStock.byContractorNorm)) {
                        if (!b || !b.contractorName) continue;
                        const name = String(b.contractorName).trim();
                        const norm = normFn(name);
                        if (!norm || seenNorms.has(norm)) continue;
                        seenNorms.add(norm);
                        const def = defMap.get(norm) || defMap.get(normFn(key));
                        const id = (def && def.id) || key;
                        list.push({
                            id,
                            name,
                            project: (this.projectMeta && this.projectMeta.zone) || 'Gadchiroli (T-10)',
                            feeder: (def && (def.feederName || def.feeder)) || 'ANGARA',
                            engineer: (def && def.engineer) || 'SUPERVISOR',
                            workOrderNo: (def && def.workOrderNo) || b.docHeader || '',
                            workOrders: (b.allWorkOrders || []).join(', ')
                        });
                    }
                    // Keep any contractor that has existing reports saved
                    const reports = (this.dailyProgressData && this.dailyProgressData.reports) || [];
                    const reportNorms = new Set(reports.map(r => normFn(r.contractorId)));
                    (this.dailyProgressData?.contractors || []).forEach(c => {
                        const norm = normFn(c.id || c.name);
                        if (norm && reportNorms.has(norm) && !seenNorms.has(norm)) {
                            seenNorms.add(norm);
                            list.push(c);
                        }
                    });
                    if (list.length > 0) {
                        return list.sort((a, b) => a.name.localeCompare(b.name));
                    }
                }
                return (this.dailyProgressData && this.dailyProgressData.contractors) || [];
            },
            dailyProgressFilteredContractors() {
                const list = this.dailyProgressContractors || [];
                const q = String(this.dailyProgressContractorSearch || '').trim().toLowerCase();
                if (!q) return list;
                return list.filter(c => {
                    return (c.name && c.name.toLowerCase().includes(q)) ||
                           (c.firmName && c.firmName.toLowerCase().includes(q)) ||
                           (c.id && c.id.toLowerCase().includes(q)) ||
                           (c.feeder && c.feeder.toLowerCase().includes(q)) ||
                           (c.project && c.project.toLowerCase().includes(q));
                });
            },
            dailyProgressShareFilteredContractors() {
                const list = this.dailyProgressContractors || [];
                const q = String(this.dailyProgressShareSearch || '').trim().toLowerCase();
                if (!q) return list;
                return list.filter(c => {
                    return (c.name && c.name.toLowerCase().includes(q)) ||
                           (c.id && c.id.toLowerCase().includes(q)) ||
                           (c.feeder && c.feeder.toLowerCase().includes(q)) ||
                           (c.project && c.project.toLowerCase().includes(q));
                });
            },
            dailyProgressWorkerFilteredContractors() {
                const q = String(this.dailyProgressWorkerSearch || '').trim().toLowerCase();
                const list = this.dailyProgressWorkerContractors.length ? this.dailyProgressWorkerContractors : this.dailyProgressContractors;
                return list.filter(c => !q || (c.name + ' ' + c.id).toLowerCase().includes(q));
            },
            dailyProgressVisibleWorkers() {
                return this.filterDailyProgressWorkers(this.dailyProgressWorkers, this.dailyProgressUserSearch);
            },
            dailyProgressCurrentShareUrl() {
                const c = this.dailyProgressShareSelectedContractor || this.dailyProgressActiveContractor || {};
                const cid = c.id || '';
                return this.getDailyProgressContractorShareUrl(cid);
            },
            dailyProgressWhatsappShareUrl() {
                const c = this.dailyProgressShareSelectedContractor || this.dailyProgressActiveContractor || {};
                const text = `*Daily Progress Entry Link*\nContractor: ${c.name || ''}\nOpens today\'s work date (IST)\nLink: ${this.dailyProgressCurrentShareUrl}`;
                return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
            },
            dailyProgressReports() {
                const data = this.dailyProgressData;
                const cid = this.dailyProgressContractorId;
                if (!data || !data.reports) return [];
                const normFn = str => String(str || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
                const targetNorm = normFn(cid);
                return data.reports.filter(r => {
                    const matchesC = r.contractorId === cid || normFn(r.contractorId) === targetNorm;
                    if (!matchesC) return false;
                    if (this.dailyProgressLocationId) {
                        return this.dailyProgressLocationKey(r.locationId) === this.dailyProgressLocationKey(this.dailyProgressLocationId);
                    }
                    return true;
                });
            },
            dailyProgressHistoryRows() {
                const data = this.dailyProgressData;
                if (!data || !Array.isArray(data.reports) || !data.reports.length) return [];
                const fromDate = String(this.dailyProgressHistoryFrom || '').trim();
                const toDate = String(this.dailyProgressHistoryTo || '').trim();
                const search = String(this.dailyProgressHistorySearch || '').trim().toLowerCase();
                const normFn = str => String(str || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
                const contractorById = new Map();
                const contractorByNorm = new Map();
                (this.dailyProgressContractors || []).forEach(c => {
                    if (!c || !c.id) return;
                    contractorById.set(c.id, c);
                    contractorByNorm.set(normFn(c.id), c);
                });
                const locationById = new Map();
                ((typeof window !== 'undefined' && window.DefaultFeeders && window.DefaultFeeders.list) || []).forEach(l => {
                    if (l && l.id) locationById.set(l.id, l);
                });
                (this.dailyProgressLocations || []).forEach(l => {
                    if (l && l.id) locationById.set(l.id, l);
                });

                const rows = [];
                for (const r of data.reports) {
                    if (!r || r.deleted) continue;
                    if (fromDate && String(r.date || '') < fromDate) continue;
                    if (toDate && String(r.date || '') > toDate) continue;
                    const qtyValues = r.quantities ? Object.values(r.quantities) : [];
                    const itemCount = qtyValues.filter(v => Number(v) > 0).length;
                    const mp = r.manpower || {};
                    const manpowerTotal = (Number(mp.leader) || 0) + (Number(mp.skilled) || 0) + (Number(mp.unskilled) || 0);
                    const hasRemarks = !!(r.remarks && String(r.remarks).trim());
                    const hasSavedBy = !!(r.savedBy && (typeof r.savedBy === 'string' ? r.savedBy.trim() : (r.savedBy.name || r.savedBy.username)));
                    if (!itemCount && !manpowerTotal && !hasRemarks && !hasSavedBy) continue;

                    const contractor = contractorById.get(r.contractorId) || contractorByNorm.get(normFn(r.contractorId));
                    const contractorName = (contractor && contractor.name) || r.contractorName || r.contractorId || '—';
                    const locKey = typeof this.dailyProgressLocationKey === 'function' ? this.dailyProgressLocationKey(r.locationId) : (r.locationId === 'legacy' ? '' : String(r.locationId || ''));
                    const loc = locKey ? locationById.get(locKey) : null;
                    const feederName = (loc && loc.name) || (r.locationName && r.locationName !== 'Legacy / Unassigned' ? r.locationName : '') || (contractor && contractor.feeder) || 'Legacy / Unassigned';
                    const savedByObj = (r.savedBy && typeof r.savedBy === 'object') ? r.savedBy : null;
                    const userName = savedByObj ? (savedByObj.name || savedByObj.username || 'Direct Entry') : (typeof r.savedBy === 'string' && r.savedBy.trim() ? r.savedBy.trim() : 'Direct / Admin');
                    const userContact = savedByObj ? ([savedByObj.mobile, savedByObj.email].filter(Boolean).join(' • ') || savedByObj.username || '') : '';

                    if (search) {
                        const haystack = (userName + ' ' + userContact + ' ' + feederName + ' ' + contractorName + ' ' + (r.remarks || '')).toLowerCase();
                        if (!haystack.includes(search)) continue;
                    }

                    rows.push({
                        key: (r.contractorId || '') + '|' + (r.date || '') + '|' + (locKey || 'legacy') + '|' + (r.savedAt || ''),
                        report: r,
                        contractorId: r.contractorId || '',
                        locationId: locKey,
                        userName,
                        userContact,
                        feederName,
                        contractorName,
                        date: r.date || '',
                        savedAt: r.savedAt || r.updatedAt || '',
                        itemCount,
                        manpowerTotal,
                        remarks: r.remarks || ''
                    });
                }

                return rows.sort((a, b) => {
                    const cmpDate = String(b.date).localeCompare(String(a.date));
                    if (cmpDate !== 0) return cmpDate;
                    const cmpSaved = String(b.savedAt).localeCompare(String(a.savedAt));
                    if (cmpSaved !== 0) return cmpSaved;
                    return a.contractorName.localeCompare(b.contractorName);
                });
            },
            dailyProgressEnteredEffectiveFrom() {
                const mode = this.dailyProgressEnteredFilterMode || 'today';
                if (mode === 'today') return this.dailyProgressDate || '';
                if (mode === 'this_month') {
                    const dt = this.dailyProgressDate || new Date().toISOString().slice(0, 10);
                    return dt.slice(0, 7) + '-01';
                }
                if (mode === 'custom') return this.dailyProgressEnteredCustomFrom || '';
                return ''; // total (all time)
            },
            dailyProgressEnteredEffectiveTo() {
                const mode = this.dailyProgressEnteredFilterMode || 'today';
                if (mode === 'today') return this.dailyProgressDate || '';
                if (mode === 'this_month') {
                    const dt = this.dailyProgressDate || new Date().toISOString().slice(0, 10);
                    const year = parseInt(dt.slice(0, 4), 10);
                    const month = parseInt(dt.slice(5, 7), 10);
                    const lastDay = new Date(year, month, 0).getDate();
                    return dt.slice(0, 7) + '-' + String(lastDay).padStart(2, '0');
                }
                if (mode === 'custom') return this.dailyProgressEnteredCustomTo || '';
                return ''; // total (all time)
            },
            dailyProgressEnteredContractors() {
                const data = this.dailyProgressData;
                if (!data || !Array.isArray(data.reports) || !data.reports.length) return [];
                const from = this.dailyProgressEnteredEffectiveFrom;
                const to = this.dailyProgressEnteredEffectiveTo;
                const cMap = new Map();
                (this.dailyProgressContractors || []).forEach(c => cMap.set(c.id, c));

                const grouped = new Map();
                for (const r of data.reports) {
                    if (!r.contractorId || !r.date) continue;
                    if (from && r.date < from) continue;
                    if (to && r.date > to) continue;
                    const hasQty = r.quantities && Object.values(r.quantities).some(v => Number(v) > 0);
                    const hasManpower = r.manpower && Object.values(r.manpower).some(v => Number(v) > 0);
                    const hasRemarks = !!(r.remarks && r.remarks.trim());
                    if (!hasQty && !hasManpower && !hasRemarks) continue;

                    if (!grouped.has(r.contractorId)) {
                        grouped.set(r.contractorId, {
                            contractorId: r.contractorId,
                            contractor: cMap.get(r.contractorId) || { id: r.contractorId, name: r.contractorId },
                            count: 0,
                            latestDate: r.date,
                            reports: []
                        });
                    }
                    const entry = grouped.get(r.contractorId);
                    entry.count++;
                    if (r.date > entry.latestDate) entry.latestDate = r.date;
                    entry.reports.push(r);
                }
                return Array.from(grouped.values()).sort((a, b) => b.latestDate.localeCompare(a.latestDate));
            },
            dailyProgressIssues() {
                const data = this.dailyProgressData;
                const cid = this.dailyProgressContractorId;
                if (!data || !data.issues) return [];
                return data.issues.filter(i => i.contractorId === cid);
            },
            dpAvailableSubDivisions() {
                const div = this.dpDivisionFilter || 'ALL';
                if (typeof window !== 'undefined' && window.DefaultFeeders) {
                    return window.DefaultFeeders.getSubDivisions(div === 'ALL' ? '' : div);
                }
                const set = new Set();
                (this.dailyProgressLocations || []).forEach(l => {
                    if ((div === 'ALL' || l.division === div) && l.subDivision) set.add(l.subDivision);
                });
                return Array.from(set).sort();
            },
            dpAvailableSubstations() {
                const div = this.dpDivisionFilter || 'ALL';
                const sub = this.dpSubDivisionFilter || 'ALL';
                if (typeof window !== 'undefined' && window.DefaultFeeders) {
                    return window.DefaultFeeders.getSubstations(div === 'ALL' ? '' : div, sub === 'ALL' ? '' : sub);
                }
                const set = new Set();
                (this.dailyProgressLocations || []).forEach(l => {
                    if ((div === 'ALL' || l.division === div) && (sub === 'ALL' || l.subDivision === sub) && l.substation) {
                        set.add(l.substation);
                    }
                });
                return Array.from(set).sort();
            },
            filteredDailyProgressLocations() {
                const defaults = (typeof window !== 'undefined' && window.DefaultFeeders && window.DefaultFeeders.list) || [];
                const current = Array.isArray(this.dailyProgressLocations) ? this.dailyProgressLocations : [];
                const map = new Map();
                defaults.forEach(def => map.set(def.id, { ...def }));
                current.forEach(loc => {
                    if (loc && loc.id) {
                        map.set(loc.id, map.has(loc.id) ? { ...map.get(loc.id), ...loc } : loc);
                    }
                });
                const list = Array.from(map.values());

                let div = this.dpDivisionFilter || 'ALL';
                let sub = this.dpSubDivisionFilter || 'ALL';
                let sst = this.dpSubstationFilter || 'ALL';
                const q = String(this.dpFeederSearch || '').trim().toLowerCase();

                if (div !== 'ALL' && sub !== 'ALL') {
                    const validSubs = typeof window !== 'undefined' && window.DefaultFeeders ? window.DefaultFeeders.getSubDivisions(div) : [];
                    if (validSubs.length && !validSubs.includes(sub)) sub = 'ALL';
                }
                if (sst !== 'ALL') {
                    const validSsts = typeof window !== 'undefined' && window.DefaultFeeders ? window.DefaultFeeders.getSubstations(div === 'ALL' ? '' : div, sub === 'ALL' ? '' : sub) : [];
                    if (validSsts.length && !validSsts.includes(sst)) sst = 'ALL';
                }

                let filtered = list.filter(loc => {
                    if (div !== 'ALL' && loc.division && loc.division !== div) return false;
                    if (sub !== 'ALL' && loc.subDivision && loc.subDivision !== sub) return false;
                    if (sst !== 'ALL' && loc.substation && loc.substation !== sst) return false;
                    if (q) {
                        const text = (loc.name + ' ' + (loc.division || '') + ' ' + (loc.subDivision || '') + ' ' + (loc.substation || '') + ' ' + (loc.feeder || '')).toLowerCase();
                        if (!text.includes(q)) return false;
                    }
                    return true;
                });

                if (!filtered.length && !q) {
                    filtered = list.filter(loc => div === 'ALL' || !loc.division || loc.division === div);
                    if (!filtered.length) filtered = list;
                }

                return filtered;
            },
            dpSearchFilteredLocations() {
                const q = String(this.dpLocationSearchQuery || '').trim().toLowerCase();
                if (!q) return this.filteredDailyProgressLocations;
                return this.filteredDailyProgressLocations.filter(loc => {
                    const text = (loc.name + ' ' + (loc.division || '') + ' ' + (loc.subDivision || '') + ' ' + (loc.substation || '') + ' ' + (loc.feeder || '')).toLowerCase();
                    return text.includes(q);
                });
            },
            dailyProgressActiveLocationObj() {
                const id = this.dailyProgressLocationId;
                if (!id || id === 'legacy') return null;
                const found = (this.dailyProgressLocations || []).find(l => l.id === id);
                if (found) return found;
                if (typeof window !== 'undefined' && window.DefaultFeeders) {
                    return window.DefaultFeeders.get(id);
                }
                return null;
            },
            dailyProgressVisibleItems() {
                const items = this.dailyProgressSeedItems;
                const q = String(this.dailyProgressSearch || '').trim().toLowerCase();
                const filter = this.dailyProgressFilter || 'issued';
                const enteredMap = this.dailyProgressQuantities || {};

                return items.filter(it => {
                    if (q) {
                        const matchName = String(it.name || '').toLowerCase().includes(q);
                        const matchCode = String(it.code || '').toLowerCase().includes(q);
                        if (!matchName && !matchCode) return false;
                    }
                    if (filter === 'entered') {
                        return this.getDailyProgressEntryQty(it) > 0;
                    }
                    if (filter === 'issued') {
                        const stock = typeof this.getDailyProgressItemStock === 'function' ? this.getDailyProgressItemStock(it) : null;
                        return (stock && stock.totalIssued > 0) || this.getDailyProgressEntryQty(it) > 0;
                    }
                    if (filter === 'overconsumed') {
                        const stock = typeof this.getDailyProgressItemStock === 'function' ? this.getDailyProgressItemStock(it) : null;
                        return stock && stock.balance < 0;
                    }
                    return true;
                });
            },
            dailyProgressIssuedCount() {
                const items = this.dailyProgressSeedItems;
                if (!items || !items.length) return 0;
                let count = 0;
                for (let i = 0; i < items.length; i++) {
                    const stock = typeof this.getDailyProgressItemStock === 'function' ? this.getDailyProgressItemStock(items[i]) : null;
                    if (stock && stock.totalIssued > 0) count++;
                }
                return count;
            },
            dailyProgressSelectedCount() {
                const qMap = this.dailyProgressQuantities || {};
                return Object.values(qMap).filter(n => Number(n) > 0).length;
            },
            dailyProgressTotalManpower() {
                const m = this.dailyProgressManpower || {};
                return (Number(m.leader) || 0) + (Number(m.skilled) || 0) + (Number(m.unskilled) || 0);
            },
            dailyProgressActiveStockItems() {
                const items = this.dailyProgressSeedItems;
                const q = String(this.dailyProgressSearch || '').trim().toLowerCase();
                return items.filter(it => {
                    const stock = typeof this.getDailyProgressItemStock === 'function' ? this.getDailyProgressItemStock(it) : null;
                    const isActive = stock && (stock.totalIssued > 0 || stock.totalConsumed > 0);
                    if (!isActive) return false;
                    if (q) {
                        return String(it.name || '').toLowerCase().includes(q) || String(it.code || '').toLowerCase().includes(q);
                    }
                    return true;
                });
            },

            visibleOldRecoColumns() {
                try {
                    const _rev = this.recoRevision;
                    let cols = null;
                    if (typeof this.getVisibleOldRecoColumns === 'function') {
                        cols = this.getVisibleOldRecoColumns();
                    } else {
                        const reco = (typeof this.getContractorOldReco === 'function') ? this.getContractorOldReco() : null;
                        if (reco && Array.isArray(reco.columnsConfig)) {
                            cols = reco.columnsConfig.filter(c => c && c.visible !== false);
                        }
                    }
                    if (Array.isArray(cols) && cols.length > 0) return cols;
                    return [{ name: 'PURANA RECO', visible: true, isCalc: true }];
                } catch(e) {
                    console.warn('[reco] visibleOldRecoColumns error:', e);
                    return [{ name: 'PURANA RECO', visible: true, isCalc: true }];
                }
            },
            allOldRecoColumns() {
                try {
                    const _rev = this.recoRevision;
                    let cols = null;
                    if (typeof this.getAllOldRecoColumns === 'function') {
                        cols = this.getAllOldRecoColumns();
                    } else {
                        const reco = (typeof this.getContractorOldReco === 'function') ? this.getContractorOldReco() : null;
                        if (reco && Array.isArray(reco.columnsConfig)) {
                            cols = reco.columnsConfig;
                        }
                    }
                    if (Array.isArray(cols) && cols.length > 0) return cols;
                    return [{ name: 'PURANA RECO', visible: true, isCalc: true }];
                } catch(e) {
                    console.warn('[reco] allOldRecoColumns error:', e);
                    return [{ name: 'PURANA RECO', visible: true, isCalc: true }];
                }
            },
            currentContractorOldReco() {
                const _rev = this.recoRevision;
                return (typeof this.getContractorOldReco === 'function') ? this.getContractorOldReco() : null;
            },
            currentContractorOldRecoInfo() {
                const r = this.currentContractorOldReco;
                if (!r) return '';
                return r.contractorName || 'Old Reco Synced';
            },
            currentContractorOldRecoCount() {
                const r = this.currentContractorOldReco;
                return r && r.materials ? Object.keys(r.materials).length : 0;
            },
            currentContractorOldRecoConsumedCount() {
                const r = this.currentContractorOldReco;
                if (!r || !r.materials) return 0;
                return Object.values(r.materials).filter(m => (Number(m.prevConsumption) || 0) > 0).length;
            },
            filteredOldRecoModalItems() {
                const rows = this.reconRows || [];
                const q = (this.oldRecoModalSearch || '').trim().toLowerCase();
                let list = [];
                if (rows.length > 0) {
                    list = rows.map(r => ({
                        code: r.code,
                        desc: r.desc,
                        uom: r.uom,
                        netIssue: r.sapNetIssue !== undefined ? r.sapNetIssue : (r.sapIssuedQty || 0)
                    }));
                } else {
                    const oldR = this.currentContractorOldReco;
                    if (oldR && oldR.materials) {
                        list = Object.values(oldR.materials).map(m => ({
                            code: m.code,
                            desc: m.desc,
                            uom: m.uom,
                            netIssue: m.netIssue || 0
                        }));
                    }
                }
                if (!q) return list;
                return list.filter(it => 
                    (it.code && it.code.toLowerCase().includes(q)) || 
                    (it.desc && it.desc.toLowerCase().includes(q))
                );
            },

            // 🏷️ Set of all mapped SAP codes across all activities & pole schedules
            allMappedSapCodesSet() {
                const set = new Set();
                if (this.activities) {
                    Object.values(this.activities).forEach(act => {
                        if (act && Array.isArray(act.materials)) {
                            act.materials.forEach(m => {
                                if (Array.isArray(m.sapItems)) {
                                    m.sapItems.forEach(s => {
                                        const c = String((s && s.code) || '').trim();
                                        if (c && c !== 'N/A' && c !== 'NA') set.add(c);
                                    });
                                }
                            });
                        }
                    });
                }
                if (this.poleSchedules) {
                    Object.entries(this.poleSchedules).forEach(([psKey, sched]) => {
                        // 🛡️ Departmental Bill is strictly unlinked from contractor contract mappings:
                        // "isko kisi se bhi link nahi karna hai bas item issue ke acording mapping check karna hai"
                        if (sched && sched.isDepartmental) return;
                        if (String(psKey).startsWith('dept_')) return;
                        if (sched && Array.isArray(sched.materials)) {
                            sched.materials.forEach(m => {
                                if (Array.isArray(m.sapItems)) {
                                    m.sapItems.forEach(s => {
                                        const c = String((s && s.code) || '').trim();
                                        if (c && c !== 'N/A' && c !== 'NA') set.add(c);
                                    });
                                } else if (m.itemCode) {
                                    const c = String(m.itemCode).trim();
                                    if (c && c !== 'N/A' && c !== 'NA') set.add(c);
                                }
                            });
                        }
                    });
                }
                return set;
            },

            // 📋 Flat list of all activity materials for quick searching & fuzzy mismatch detection
            allActivityMaterialsFlat() {
                const list = [];
                if (!this.activities) return list;
                const stopWords = new Set(['and', 'with', 'for', 'the', 'nos', 'mtr', 'mtrs', 'set', 'sets', 'type', 'grade', 'long', 'size', 'allied', 'material', 'activity', 'sqmm', 'mm', 'sq']);
                Object.entries(this.activities).forEach(([actKey, act]) => {
                    if (act && Array.isArray(act.materials)) {
                        act.materials.forEach((m, mIdx) => {
                            const codes = [];
                            if (Array.isArray(m.sapItems)) {
                                m.sapItems.forEach(s => {
                                    const c = String((s && s.code) || '').trim();
                                    if (c && c !== 'N/A' && c !== 'NA') codes.push(c);
                                });
                            }
                            const words = String(m.desc || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !stopWords.has(w));
                            list.push({
                                actKey,
                                actTitle: act.title || '',
                                matIdx: mIdx,
                                matNo: m.no,
                                desc: m.desc || '',
                                unit: m.unit || '',
                                mappedCodes: codes,
                                words: words
                            });
                        });
                    }
                });
                return list;
            },

            // 🚨 List of all materials issued in SAP stock for the selected contractor that are UNMAPPED or MISMATCHED
            unmappedContractorIssuedItems() {
                const contractorSap = this.currentContractorSap;
                if (!contractorSap || !contractorSap.materials) return [];
                const mappedSet = this.allMappedSapCodesSet;
                const allMats = this.allActivityMaterialsFlat;
                const stopWords = new Set(['and', 'with', 'for', 'the', 'nos', 'mtr', 'mtrs', 'set', 'sets', 'type', 'grade', 'long', 'size', 'allied', 'material', 'activity', 'sqmm', 'mm', 'sq']);
                const unmapped = [];

                // ⚡ Inverted index of words -> materials for O(1) matching instead of 150,000 loop comparisons
                const wordIndex = new Map();
                for (let i = 0; i < allMats.length; i++) {
                    const m = allMats[i];
                    if (!m.words) continue;
                    for (let j = 0; j < m.words.length; j++) {
                        const w = m.words[j];
                        let list = wordIndex.get(w);
                        if (!list) {
                            list = [];
                            wordIndex.set(w, list);
                        }
                        list.push(m);
                    }
                }

                const entries = Object.entries(contractorSap.materials);
                for (let i = 0; i < entries.length; i++) {
                    const code = entries[i][0];
                    const item = entries[i][1];
                    const gross = Number(item.grossIssue !== undefined ? item.grossIssue : (item.issuedQty || 0));
                    const net = Number(item.netIssue !== undefined ? item.netIssue : (item.issuedQty || 0));
                    const isIssued = gross > 0 || net !== 0;

                    if (!isIssued) continue;
                    if (mappedSet && mappedSet.has(code)) continue;

                    const itemWords = String(item.desc || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !stopWords.has(w));
                    let potentialMatch = null;
                    let bestScore = 1;

                    if (itemWords.length > 0) {
                        const matCounts = new Map();
                        for (let j = 0; j < itemWords.length; j++) {
                            const w = itemWords[j];
                            const matchedMats = wordIndex.get(w);
                            if (matchedMats) {
                                for (let k = 0; k < matchedMats.length; k++) {
                                    const m = matchedMats[k];
                                    matCounts.set(m, (matCounts.get(m) || 0) + 1);
                                }
                            }
                        }
                        for (const [m, common] of matCounts.entries()) {
                            if (common >= 2 && common > bestScore) {
                                bestScore = common;
                                potentialMatch = {
                                    actKey: m.actKey,
                                    actTitle: m.actTitle,
                                    matNo: m.matNo,
                                    matIdx: m.matIdx,
                                    desc: m.desc,
                                    currentCodes: m.mappedCodes.join(', ')
                                };
                            }
                        }
                    }

                    const searchWords = itemWords.filter(w => w.length >= 4).slice(0, 2);
                    const searchKey = searchWords.join(' ') || item.desc || code;

                    unmapped.push({
                        code: code,
                        desc: item.desc || code,
                        uom: item.uom || 'No',
                        grossIssue: gross,
                        mrnReturn: Number(item.mrnReturn || 0),
                        netIssue: net,
                        potentialMatch: potentialMatch,
                        searchKey: searchKey
                    });
                }

                return unmapped.sort((a, b) => Math.abs(b.netIssue) - Math.abs(a.netIssue));
            },

            unmappedContractorIssuedRowsSet() {
                const contractorSap = this.currentContractorSap;
                if (!contractorSap || !contractorSap.materials) return new Set();
                const mappedSet = this.allMappedSapCodesSet;
                const set = new Set();
                const entries = Object.entries(contractorSap.materials);
                for (let i = 0; i < entries.length; i++) {
                    const code = entries[i][0];
                    const item = entries[i][1];
                    const gross = Number(item.grossIssue !== undefined ? item.grossIssue : (item.issuedQty || 0));
                    const net = Number(item.netIssue !== undefined ? item.netIssue : (item.issuedQty || 0));
                    if ((gross > 0 || net !== 0) && mappedSet && !mappedSet.has(code)) {
                        set.add(code);
                    }
                }
                return set;
            },

            reconColumnsTotals() {
                const _rev = this.recoRevision;
                const totals = {};
                const cols = (typeof this.getVisibleOldRecoColumns === 'function') 
                    ? this.getVisibleOldRecoColumns() 
                    : (Array.isArray(this.visibleOldRecoColumns) ? this.visibleOldRecoColumns : []);
                for (let j = 0; j < cols.length; j++) {
                    totals[cols[j].name] = 0;
                }

                const rows = this.reconRows || [];
                for (let i = 0; i < rows.length; i++) {
                    const r = rows[i];
                    for (let j = 0; j < cols.length; j++) {
                        const cName = cols[j].name;
                        const v = (r._colVals && r._colVals[cName] !== undefined && r._colVals[cName] !== '') ? r._colVals[cName] : 0;
                        totals[cName] += Number(v) || 0;
                    }
                }

                const keys = Object.keys(totals);
                for (let j = 0; j < keys.length; j++) {
                    totals[keys[j]] = Math.round(totals[keys[j]] * 100) / 100;
                }
                return totals;
            },
            
            reconTotals() {
                const rows = this.reconRows || [];
                let grossIssue = 0;
                let mrnReturn = 0;
                let netIssue = 0;
                let prevReconTotal = 0;
                let thisBillTotal = 0;
                let cumulativeReconTotal = 0;
                let balanceTotal = 0;
                const actTotals = {};
                (this.pivotReconciliationData.columns || []).forEach(col => { actTotals[col] = 0; });
                const revTotals = {};
                if (this.reverseEntry && this.reverseReconColumns) {
                    this.reverseReconColumns.forEach(rc => { revTotals[rc.key] = 0; });
                }

                for (let i = 0; i < rows.length; i++) {
                    const r = rows[i];
                    const gross = Number(r.sapGrossIssue !== undefined ? r.sapGrossIssue : (r.sapIssuedQty > 0 ? r.sapIssuedQty : 0));
                    const mrn = Number(r.sapMrnReturn || 0);
                    const net = Number(r.sapNetIssue !== undefined ? r.sapNetIssue : (r.sapIssuedQty || 0));
                    const thisB = Number(r.totalQty) || 0;
                    const bal = (r._bal !== undefined) ? r._bal : (net - thisB);

                    grossIssue += gross;
                    mrnReturn += mrn;
                    netIssue += net;
                    thisBillTotal += thisB;
                    balanceTotal += bal;

                    if (r.activities) {
                        const aKeys = Object.keys(r.activities);
                        for (let j = 0; j < aKeys.length; j++) {
                            const k = aKeys[j];
                            actTotals[k] = (actTotals[k] || 0) + (Number(r.activities[k]) || 0);
                        }
                    }
                    if (this.reverseEntry && this.reverseReconColumns) {
                        for (let j = 0; j < this.reverseReconColumns.length; j++) {
                            const rc = this.reverseReconColumns[j];
                            const val = Number(this.reconCellLoc(r.code, rc)) || 0;
                            revTotals[rc.key] = (revTotals[rc.key] || 0) + val;
                        }
                    }
                }

                return {
                    grossIssue: Math.round(grossIssue * 1000000) / 1000000,
                    mrnReturn: Math.round(mrnReturn * 1000000) / 1000000,
                    netIssue: Math.round(netIssue * 1000000) / 1000000,
                    prevRecon: Math.round(prevReconTotal * 1000000) / 1000000,
                    thisBill: Math.round(thisBillTotal * 1000000) / 1000000,
                    cumulativeRecon: Math.round(cumulativeReconTotal * 1000000) / 1000000,
                    balance: Math.round(balanceTotal * 1000000) / 1000000,
                    activities: actTotals,
                    reverseTotals: revTotals
                };
            },
            recoHeaderColumns() { return this.getRecoFilterColumns(); },
            recoFilterOptions() {
                return this.getRecoFilterSearchOptions();
            },
            reconRows() {
                return this.applyRecoColumnFilters(this.recoBaseRows || []);
            },
            recoBaseRows() {
                const _rev = this.recoRevision;
                const rows = (this.pivotReconciliationData && this.pivotReconciliationData.rows) ? this.pivotReconciliationData.rows : [];
                const unmappedSet = this.unmappedContractorIssuedRowsSet;
                const q = (this.recoSearchQuery || '').trim().toLowerCase();

                let filtered = rows.map((row, index) => ({ ...row, _recoSrNo: index + 1 }));

                if (this.reconFilterOnlyIssued) {
                    filtered = filtered.filter(r => {
                        const net = Number(r.sapNetIssue !== undefined ? r.sapNetIssue : (r.sapIssuedQty || 0));
                        const gross = Number(r.sapGrossIssue !== undefined ? r.sapGrossIssue : 0);
                        const issued = Number(r.sapIssuedQty || 0);
                        return (net > 0 || gross > 0 || issued > 0);
                    });
                } else if (this.reconFilterZeroOnly) {
                    filtered = filtered.filter(r => (
                        r.totalQty !== 0 || 
                        (r.sapIssuedQty && r.sapIssuedQty !== 0) || 
                        (r.sapGrossIssue && r.sapGrossIssue !== 0) ||
                        (r.sapNetIssue && r.sapNetIssue !== 0) ||
                        ((typeof this.getPrevReconQty === 'function') && this.getPrevReconQty(r.code) > 0)
                    ));
                }

                if (q) {
                    filtered = filtered.filter(r => 
                        (r.code && r.code.toLowerCase().includes(q)) || 
                        (r.desc && r.desc.toLowerCase().includes(q))
                    );
                }

                return filtered.map(r => {
                    const thisB = Number(r.totalQty) || 0;
                    const net = Number(r.sapNetIssue !== undefined ? r.sapNetIssue : (r.sapIssuedQty || 0));
                    return {
                        ...r,
                        _cum: thisB,
                        _bal: typeof this.roundRecoQuantity === 'function' ? this.roundRecoQuantity(net - thisB, r.uom) : Math.round((net - thisB) * 100) / 100,
                        _isUnmapped: unmappedSet ? unmappedSet.has(r.code) : false
                    };
                });
            },
            reconIssuedCount() {
                try {
                    const rows = (this.pivotReconciliationData && this.pivotReconciliationData.rows) ? this.pivotReconciliationData.rows : [];
                    return rows.filter(r => {
                        const net = Number(r.sapNetIssue !== undefined ? r.sapNetIssue : (r.sapIssuedQty || 0));
                        const gross = Number(r.sapGrossIssue !== undefined ? r.sapGrossIssue : 0);
                        const issued = Number(r.sapIssuedQty || 0);
                        return (net > 0 || gross > 0 || issued > 0);
                    }).length;
                } catch (e) {
                    return 0;
                }
            },
            reconNonZeroCount() {
                try {
                    const rows = (this.pivotReconciliationData && this.pivotReconciliationData.rows) ? this.pivotReconciliationData.rows : [];
                    return rows.filter(r => (
                        r.totalQty !== 0 || 
                        (r.sapIssuedQty && r.sapIssuedQty !== 0) || 
                        ((typeof this.getPrevReconQty === 'function') && this.getPrevReconQty(r.code) > 0)
                    )).length;
                } catch(e) {
                    return 0;
                }
            },
            // ↩️ "➕ Item ▾" dropdown: reconciliation wale SAP material (code + desc), search ke sath
            reverseSapMenuList() {
                try {
                    const rows = (this.pivotReconciliationData && this.pivotReconciliationData.rows) ? this.pivotReconciliationData.rows : [];
                    return rows
                        .map(r => ({ code: r.code, desc: r.desc, uom: r.uom, total: Math.round((Number(r.totalQty) || 0) * 100) / 100, acts: this.reverseActsForCode(r.code) }))
                        .sort((a, b) => String(a.code).localeCompare(String(b.code)));
                } catch(e) {
                    return [];
                }
            },
            // Dropdown se chuna SAP code: uski row, invoice activities, location
            reverseSelCodeDesc() {
                if (!this.reverseAddSelCode) return '';
                const r = this.pivotReconciliationData.rows.find(x => x.code === this.reverseAddSelCode);
                return r ? String(r.desc || '').substring(0, 50) : '';
            },
            reverseSelCodeActs() {
                if (!this.reverseAddSelCode) return [];
                // Extra mode: koi bhi invoice activity chun sakte ho (wahan Extra Item banega)
                if (this.reverseAddExtraMode) return this.reverseInvoiceActKeys.slice();
                return this.reverseActsForCode(this.reverseAddSelCode);
            },
            reverseSelCodeLocs() {
                if (!this.reverseAddAct) return [];
                const locs = this.getActLocations(this.reverseAddAct);
                return locs.length ? locs.map((_, i) => i) : [];
            },
            canUndo() {
                return this.historyIndex > 0;
            },
            canRedo() {
                return this.historyIndex < this.historyStack.length - 1;
            },
            filteredSapWorkOrders() {
                const query = (this.sapWoSearchQuery || '').toLowerCase().trim();
                const master = (window.MasterSapCodeMapping && window.MasterSapCodeMapping.byDocHeader) ? window.MasterSapCodeMapping.byDocHeader : {};
                const customs = this.customSapWorkOrders || {};

                const map = {};
                for (const [dh, item] of Object.entries(master)) {
                    map[dh] = {
                        docHeader: String(dh).trim(),
                        contractorName: item.contractorName || '',
                        vendorCode: item.vendorCode || '',
                        groupKey: item.groupKey || '',
                        isCustom: false
                    };
                }
                for (const [dh, item] of Object.entries(customs)) {
                    if (item && item.deleted) {
                        delete map[dh];
                        continue;
                    }
                    map[dh] = {
                        docHeader: String(dh).trim(),
                        contractorName: item.contractorName || '',
                        vendorCode: item.vendorCode || '',
                        groupKey: item.groupKey || (window.StockImporterModule ? window.StockImporterModule.normContractorName(item.contractorName) : ''),
                        isCustom: true
                    };
                }

                let list = Object.values(map);
                if (query) {
                    list = list.filter(it =>
                        (it.docHeader && it.docHeader.toLowerCase().includes(query)) ||
                        (it.contractorName && it.contractorName.toLowerCase().includes(query)) ||
                        (it.vendorCode && it.vendorCode.toLowerCase().includes(query)) ||
                        (it.groupKey && it.groupKey.toLowerCase().includes(query))
                    );
                }
                return list.sort((a, b) => a.docHeader.localeCompare(b.docHeader, undefined, { numeric: true }));
            },
            currentActivity() {
                return this.activities[this.selectedActivityKey] || { title: 'Activity', materials: [] };
            },
            filteredMaterials() {
                if (!this.currentActivity || !this.currentActivity.materials) return [];
                return this.currentActivity.materials.map((m, idx) => ({ ...m, origIndex: idx }))
                    .filter(m => {
                        if (this.searchQuery) {
                            const q = this.searchQuery.toLowerCase().trim();
                            if (!q) return true;
                            let hay = String(m.desc || '') + '|' + String(m.no || '') + '|' + String(m.itemCode || '');
                            if (Array.isArray(m.sapItems)) {
                                m.sapItems.forEach(s => { hay += '|' + String(s.code || '') + '|' + String(s.desc || ''); });
                            }
                            return hay.toLowerCase().includes(q);
                        }
                        return true;
                    });
            },
            regularMaterials() {
                return this.filteredMaterials.filter(m => !m.isExtra);
            },
            extraMaterials() {
                return this.filteredMaterials.filter(m => m.isExtra);
            },
            activeTotals() {
                let amt100 = 0;
                if (this.currentActivity && this.currentActivity.materials) {
                    for (let i = 0; i < this.currentActivity.materials.length; i++) {
                        amt100 += this.calculateItemAmount(i, 1);
                    }
                }
                return {
                    amt100: amt100,
                    amtStage1: amt100 * (this.pctStage1 / 100),
                    amtStage2: amt100 * (this.pctStage2 / 100),
                    amtStage3: amt100 * (this.pctStage3 / 100)
                };
            },
            abstractTotals() {
                let amt100 = 0;
                this.masterAbstractList.forEach(item => {
                    amt100 += (Number(item.qty) || 0) * (Number(item.rate) || 0);
                });
                return {
                    amt100: amt100,
                    amtStage1: amt100 * (this.pctStage1 / 100),
                    amtStage2: amt100 * (this.pctStage2 / 100),
                    amtStage3: amt100 * (this.pctStage3 / 100)
                };
            },
            calculatedInvoiceBasic() {
                let sum = 0;
                this.invoiceData.items.forEach(it => {
                    sum += Number(it.amount) || 0;
                });
                return sum;
            },
            calculatedInvoiceCgst() {
                return Math.round(this.calculatedInvoiceBasic * 0.09 * 100) / 100;
            },
            calculatedInvoiceSgst() {
                return Math.round(this.calculatedInvoiceBasic * 0.09 * 100) / 100;
            },
            calculatedInvoiceIgst() {
                return Math.round(this.calculatedInvoiceBasic * 0.18 * 100) / 100;
            },
            calculatedInvoiceGst() {
                if (this.invoiceData.gstType === 'NONE') return 0; // GSTIN nahi → GST zero
                if (this.invoiceData.gstType === 'CGST_SGST') {
                    return Math.round((this.calculatedInvoiceCgst + this.calculatedInvoiceSgst) * 100) / 100;
                }
                return this.calculatedInvoiceIgst;
            },
            calculatedInvoiceGrandTotal() {
                return Math.round((this.calculatedInvoiceBasic + this.calculatedInvoiceGst) * 100) / 100;
            },
            overallProgressPct() {
                const contractValue = Number(this.projectMeta.contractValue) || 0;
                const billed = this.calculatedInvoiceGrandTotal;
                return contractValue > 0 ? Math.min(100, Math.round((billed / contractValue) * 1000) / 10) : 0;
            },
            overallProgressOffset() {
                const circumference = 175.93;
                return circumference - (circumference * this.overallProgressPct / 100);
            },
            gstStatusBadge() {
                const contractorGstin = (this.invoiceData.contractorGstin || '').trim().toUpperCase();
                const clientGstin = (this.invoiceData.clientGstin || '').trim().toUpperCase();
                if (this.invoiceData.gstType === 'NONE' || !contractorGstin) {
                    return {
                        type: 'none',
                        text: `⚪ No GSTIN — GST 0% (sirf Basic Amount)`
                    };
                }
                const contractorState = contractorGstin.substring(0, 2) || '08';
                const clientState = clientGstin.substring(0, 2);

                if (this.invoiceData.gstType === 'IGST') {
                    if (contractorState && clientState && contractorState !== clientState) {
                        return {
                            type: 'igst',
                            text: `🔵 Inter-State (Contractor: State ${contractorState} ➔ Client: State ${clientState}) ➔ Auto IGST (18%) Applied`
                        };
                    }
                    return {
                        type: 'igst',
                        text: `🔵 Inter-State ➔ Auto IGST (18%) Applied`
                    };
                } else {
                    if (contractorState && clientState && contractorState === clientState) {
                        return {
                            type: 'cgst_sgst',
                            text: `🟢 Intra-State (Same State: ${clientState}) ➔ Auto CGST 9% + SGST 9% Applied`
                        };
                    }
                    return {
                        type: 'cgst_sgst',
                        text: `🟢 Intra-State (State 27 MH) ➔ Auto CGST 9% + SGST 9% Applied`
                    };
                }
            },
            filteredContractorsList() {
                const raw = String(this.contractorSearchQuery || '').trim().toLowerCase();
                if (!raw) return this.contractorsList;
                const q = raw.replace(/^m\/s\.?\s*/i, '').trim();
                if (!q) return this.contractorsList;
                const tokens = q.split(/\s+/).filter(Boolean);
                const matches = (this.contractorsList || []).filter(f => {
                    const hay = [f.name, f.pan, f.gstin, f.workOrderNo, f.workOrderDate, f.divisionName, f.bankName, f.bankIfsc, f.bankAccountNo, f.projectName]
                        .map(v => String(v || '').toLowerCase().replace(/^m\/s\.?\s*/i, ''))
                        .join(' ');
                    return hay.includes(q) || tokens.every(t => hay.includes(t));
                });
                return matches.sort((a, b) => {
                    const an = String(a.name || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').trim();
                    const bn = String(b.name || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').trim();
                    const score = n => n.startsWith(q) ? 0 : (n.includes(q) ? 1 : (tokens.every(t => n.includes(t)) ? 2 : 3));
                    return score(an) - score(bn);
                });
            },
            sortedFilteredContractors() {
                let list = this.contractorsList || [];
                const rawQ = String(this.contractorDropdownSearch || '').trim().toLowerCase();
                const cleanQ = rawQ.replace(/^m\/s\.?\s*/i, '').trim();

                if (rawQ) {
                    const tokens = cleanQ.split(/\s+/).filter(Boolean);
                    list = list.filter(f => {
                        const name = (f.name || '').toLowerCase();
                        const pan = (f.pan || '').toLowerCase();
                        const gstin = (f.gstin || '').toLowerCase();
                        const wo = String(f.workOrderNo || '').toLowerCase();
                        const div = (f.divisionName || '').toLowerCase();
                        const combined = name + ' ' + pan + ' ' + gstin + ' ' + wo + ' ' + div;
                        
                        if (combined.includes(rawQ) || combined.includes(cleanQ)) return true;
                        return tokens.every(tok => combined.includes(tok));
                    });
                }

                // ⚡ Deduplicate: Only drop identical duplicate records (same WO + PAN/Name, or same ID)
                const seenKeys = new Set();
                const uniqueList = [];

                list.forEach(firm => {
                    const id = firm.id || '';
                    const rawWo = String(firm.workOrderNo || '').trim();
                    const m = rawWo.match(/\b\d{8}\b/);
                    const wo = m ? m[0] : (rawWo.length >= 6 ? rawWo : '');
                    const pan = (firm.pan || '').trim().toUpperCase();
                    const normName = (firm.name || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '');

                    const dedupeKey = wo ? (wo + '_' + (pan || normName)) : (id + '_' + normName);
                    if (seenKeys.has(dedupeKey)) return;
                    seenKeys.add(dedupeKey);
                    uniqueList.push(firm);
                });

                return uniqueList.sort((a, b) => {
                    const aName = (a.name || '').toLowerCase();
                    const bName = (b.name || '').toLowerCase();
                    if (cleanQ) {
                        const aStarts = aName.startsWith(cleanQ);
                        const bStarts = bName.startsWith(cleanQ);
                        if (aStarts && !bStarts) return -1;
                        if (!aStarts && bStarts) return 1;
                    }
                    return aName.localeCompare(bName);
                });
            },
            selectedContractorName() {
                if (this.selectedContractorId === 'custom') return '✏️ Custom';
                if (!this.selectedContractorId) {
                    if (this.invoiceData && this.invoiceData.contractorName && this.invoiceData.contractorName !== 'CONTRACTOR' && this.invoiceData.contractorName !== 'M/s CONTRACTOR') {
                        return this.invoiceData.contractorName;
                    }
                    return 'Select Contractor...';
                }
                const firm = (this.contractorsList || []).find(c => c.id === this.selectedContractorId || (c.id && c.id.startsWith(this.selectedContractorId)));
                return firm ? firm.name : ((this.invoiceData && this.invoiceData.contractorName && this.invoiceData.contractorName !== 'CONTRACTOR' && this.invoiceData.contractorName !== 'M/s CONTRACTOR') ? this.invoiceData.contractorName : 'Select Contractor...');
            },
            nutBoltGrandTotal() {
                return this.nutBoltData.reduce((sum, item) => sum + (item.weight * (item.qty || 0)), 0).toFixed(3);
            },
            concreteGrandTotal() {
                const r = this.selectedAugerRadius;
                const poleTotal = this.concretePoleData.reduce((sum, item) => sum + (Math.PI * r * r * item.h * (item.poles || 0)), 0);
                const muffingTotal = this.concreteMuffingData.reduce((sum, item) => sum + (item.vol * (item.qty || 0)), 0);
                return (poleTotal + muffingTotal).toFixed(3);
            },
            selectedAugerRadius() {
                return parseFloat((this.selectedAugerSize * 0.0254 / 2).toFixed(4));
            },
            activePsAugerSize: {
                get() { return (typeof this.getPoleScheduleConcretingConfig === 'function') ? this.getPoleScheduleConcretingConfig(this.selectedPoleScheduleKey).augerSize : (Number(this.selectedAugerSize) || 22); },
                set(v) { if (typeof this.setPoleScheduleConcretingField === 'function') this.setPoleScheduleConcretingField(this.selectedPoleScheduleKey, 'augerSize', Number(v) || 22); }
            },
            activePsAutoPole: {
                get() { return (typeof this.getPoleScheduleConcretingConfig === 'function') ? this.getPoleScheduleConcretingConfig(this.selectedPoleScheduleKey).autoPole : (this.psAutoPole !== false); },
                set(v) { if (typeof this.setPoleScheduleConcretingField === 'function') this.setPoleScheduleConcretingField(this.selectedPoleScheduleKey, 'autoPole', !!v); }
            },
            activePsAutoStay: {
                get() { return (typeof this.getPoleScheduleConcretingConfig === 'function') ? this.getPoleScheduleConcretingConfig(this.selectedPoleScheduleKey).autoStay : (this.psAutoStay !== false); },
                set(v) { if (typeof this.setPoleScheduleConcretingField === 'function') this.setPoleScheduleConcretingField(this.selectedPoleScheduleKey, 'autoStay', !!v); }
            },
            activePsAutoMuffing: {
                get() { return (typeof this.getPoleScheduleConcretingConfig === 'function') ? this.getPoleScheduleConcretingConfig(this.selectedPoleScheduleKey).autoMuffing : (this.psAutoMuffing !== false); },
                set(v) { if (typeof this.setPoleScheduleConcretingField === 'function') this.setPoleScheduleConcretingField(this.selectedPoleScheduleKey, 'autoMuffing', !!v); }
            },
            activePsMuffingSize: {
                get() { return (typeof this.getPoleScheduleConcretingConfig === 'function') ? this.getPoleScheduleConcretingConfig(this.selectedPoleScheduleKey).muffingSize : String(this.psMuffingSize || 'auto'); },
                set(v) { if (typeof this.setPoleScheduleConcretingField === 'function') this.setPoleScheduleConcretingField(this.selectedPoleScheduleKey, 'muffingSize', String(v || 'auto')); }
            },
            extraItemSuggestions() {
                const q = (this.newMaterial.codeSearch || '').toLowerCase().trim();
                const list = [];
                const seen = new Set();

                // 0. N/A Option (Not Applicable)
                if (!q || 'n/a'.includes(q) || 'not applicable'.includes(q) || 'na'.includes(q)) {
                    list.push({
                        desc: 'NOT APPLICABLE (No SAP Code)',
                        itemCode: 'N/A',
                        code: 'N/A',
                        unit: 'No',
                        rate: 0,
                        sapDescription: 'NOT APPLICABLE',
                        sapUom: 'No',
                        docHeader: '0031006347',
                        sapItems: [{ code: 'N/A', desc: 'NOT APPLICABLE', uom: 'No', qty: 1, docHeader: '0031006347' }]
                    });
                    seen.add('N/A__not applicable (no sap code)');
                }

                // 1. Collect materials from all activities
                Object.keys(this.activities || {}).forEach(ak => {
                    const act = this.activities[ak];
                    if (act && act.materials) {
                        act.materials.forEach(m => {
                            if (!m || !m.desc) return;
                            const key = (m.itemCode || '') + '__' + m.desc.toLowerCase();
                            if (seen.has(key)) return;
                            seen.add(key);
                            if (!q || m.desc.toLowerCase().includes(q) || (m.itemCode && m.itemCode.toLowerCase().includes(q))) {
                                list.push({
                                    desc: m.desc,
                                    itemCode: m.itemCode || '',
                                    unit: m.unit || 'No',
                                    rate: m.rate || 0,
                                    sapDescription: m.sapDescription,
                                    sapUom: m.sapUom,
                                    docHeader: m.docHeader,
                                    sapItems: m.sapItems
                                });
                            }
                        });
                    }
                });

                // 2. Also match from sapMaterialsMaster
                (this.sapMaterialsMaster || []).forEach(sap => {
                    if (!sap || !sap.desc) return;
                    const key = sap.code + '__' + sap.desc.toLowerCase();
                    if (seen.has(key)) return;
                    if (q && (sap.desc.toLowerCase().includes(q) || (sap.code && sap.code.toLowerCase().includes(q)))) {
                        seen.add(key);
                        list.push({
                            desc: sap.desc,
                            itemCode: sap.code,
                            code: sap.code,
                            unit: sap.uom || 'No',
                            rate: 0,
                            sapDescription: sap.desc,
                            sapUom: sap.uom,
                            docHeader: sap.docHeader || '0031006347',
                            sapItems: [{ code: sap.code, desc: sap.desc, uom: sap.uom || 'No', qty: 1, docHeader: sap.docHeader || '0031006347' }]
                        });
                    }
                });

                return list.slice(0, 30);
            }
        },

        watch: {
            dailyProgressTab(newTab) {
                if (newTab === 'download' && typeof this.setDailyProgressExportRange === 'function') {
                    if (!this.dailyProgressExportFrom || this.dailyProgressExportFrom.startsWith('2026-09')) {
                        this.setDailyProgressExportRange('current_month');
                    }
                }
            },
            selectedContractorId: {
                flush: 'sync',
                handler() {
                    if (this._isLoading || this._loadingContractorMapping || this.isPerformingHistoryAction) return;
                    this.clearAllRecoColumnFilters();
                    this.switchContractorMapping();
                    this.saveToStorage();
                }
            },
            activityQuantities: {
                handler() { this.debouncedSave(); },
                deep: true
            },
            activities: {
                handler() { this.debouncedSave(); },
                deep: true
            },
            masterAbstractList: {
                handler() { this.debouncedSave(); },
                deep: true
            },
            sapMaterialsMaster: {
                handler() { this.debouncedSave(); },
                deep: true
            },
            locations: {
                handler() { this.debouncedSave(); },
                deep: true
            },
            invoiceData: {
                handler() { this.debouncedSave(); },
                deep: true
            },
            projectMeta: {
                handler() { this.debouncedSave(); },
                deep: true
            },
            'invoiceData.clientGstin'(newVal) {
                this.checkAndApplyAutoGstRule();
            },
            'invoiceData.contractorGstin'(newVal) {
                this.checkAndApplyAutoGstRule();
            },
            pctStage1() { this.debouncedSave(); },
            pctStage2() { this.debouncedSave(); },
            pctStage3() { this.debouncedSave(); },
            isFinalized() { this.saveToStorage(); },
            currentView: { flush: 'sync', handler(v) { try { localStorage.setItem('billing_current_view', v); } catch(e) {} if (typeof this.closeMobileSidebar === 'function') this.closeMobileSidebar(); this.closeRecoColumnFilter(); this.$nextTick(() => { try { this.updateAlvFiller(); } catch (e) { } }); } },
            poleScheduleSubTab(v) {
                try { localStorage.setItem('billing_pole_schedule_subtab', v || 'schedule'); } catch(e) {}
                this.$nextTick(() => { try { this.updateAlvFiller(); } catch (e) { } });
            },
            // 🔄 Selected activity yaad rakho — refresh par same activity/page wapas
            selectedActivityKey: { flush: 'sync', handler(v) {
                try { localStorage.setItem('billing_selected_activity_key', v); } catch(e) {}
            } },
            selectedPoleScheduleKey: { flush: 'sync', handler(v) { try { localStorage.setItem('billing_selected_pole_schedule_key', v); } catch(e) {} this.$nextTick(() => { try { this.updateAlvFiller(); } catch (e) { } }); } }
        },

        methods: allMethods,

        errorCaptured(err, target, info) {
            console.error('[Vue errorCaptured on root component]:', err, info);
            if (this.sectionErrors) {
                const sec = this.currentView || 'reconciliation';
                this.sectionErrors[sec] = (err && (err.message || String(err))) || 'Component render issue';
            }
            return false; // Stop propagation, prevent app crash
        },

        async mounted() {
            this.applyTheme();
            this.sidebarCollapsed = window.matchMedia('(max-width: 768px)').matches;
            this._sidebarWasMobile = this.sidebarCollapsed;
            try { localStorage.removeItem('lk_billing_reverse_entry'); } catch(e) {}
            try {
                this._alvSchedule = () => {
                    const mobile = window.matchMedia('(max-width: 768px)').matches;
                    if (mobile !== this._sidebarWasMobile) {
                        this.sidebarCollapsed = mobile;
                        this._sidebarWasMobile = mobile;
                    } else if (!mobile) {
                        this.sidebarCollapsed = false;
                    }
                    if (this._alvRaf) return;
                    this._alvRaf = requestAnimationFrame(() => {
                        this._alvRaf = 0;
                        try { this.updateAlvFiller(); } catch (e) { }
                    });
                };
                window.addEventListener('resize', this._alvSchedule, { passive: true });
                this.$nextTick(this._alvSchedule);
            } catch (e) { }
            this._isLoading = true;
            if (!await this.restorePortalSession()) {
                const splash = document.getElementById('bootSplash');
                if (typeof window.dismissBillingSplash === 'function') window.dismissBillingSplash();
                    else if (splash) splash.classList.add('hide');
                return;
            }
            await this.preparePortalWorkspace();

        }
    });

    // Shared startup after session restore or password login; never reload the page.
    allMethods.initializeWorkspace = async function() {
            const recoveryBillId = new URLSearchParams(window.location.search).get('billId');
            const recoveryLoaded = await this.loadFromStorage(recoveryBillId ? { dataId: recoveryBillId, forceServer: true, preserveLocalBackup: true } : undefined);
            if (recoveryBillId && recoveryLoaded === false) throw new Error('Unable to load the saved bill. Please try again.');
            if (recoveryBillId) {
                this.selectedPoleScheduleKey = '907';
                this.currentView = 'poleSchedule';
                this.poleScheduleSearchQuery = '';
                this.poleScheduleColumnFilters = {};
                this.poleScheduleFilterQty = 'ALL';
                this.poleScheduleFilterSap = 'ALL';
                const cleanUrl = new URL(window.location.href);
                cleanUrl.searchParams.delete('billId');
                window.history.replaceState(null, '', cleanUrl.toString());
            }

            try { if (typeof this.loadSavedBillsList === 'function') this.loadSavedBillsList(); } catch(e) {}
            try { if (typeof this.loadCustomSapWorkOrders === 'function') this.loadCustomSapWorkOrders(); } catch(e) {}
            try { if (typeof this.initDailyProgress === 'function') this.initDailyProgress({ silent: this.currentView !== 'dailyProgress' }); } catch(e) {}
            
            // Backup default stock & check for custom uploaded stock in IndexedDB
            if (!window.DefaultContractorSapStock && window.ContractorSapStock) {
                window.DefaultContractorSapStock = window.ContractorSapStock;
            }
            if (!window.DefaultContractorOldReco && window.ContractorOldReco) {
                window.DefaultContractorOldReco = window.ContractorOldReco;
            }
            // ⚡ Concurrent load: Custom Old Reco & Custom SAP Stock from IndexedDB
            if (!this._cloudDatasetListener && window.BillingCloudDatasets) {
                this._cloudDatasetListener = event => {
                    const { key, data } = event.detail || {};
                    if (key === 'stockMaster') {
                        window.ContractorSapStock = data || window.DefaultContractorSapStock;
                        window.__customSapStock = data || null;
                        this.hasCustomStock = !!data; this.customStockMeta = data?.meta || null;
                        this._dpContractorStockCache = {};
                        this._dpStockMemo = null;
                        this._dpMemo = null;
                    } else if (key === 'previousRecoMaster') {
                        window.ContractorOldReco = data || window.DefaultContractorOldReco;
                        window.__customOldReco = data || null; this.hasCustomOldReco = !!data;
                        this.customOldRecoEdits = data?.customOldRecoEdits || {};
                    }
                    this.recoRevision = (this.recoRevision || 0) + 1;
                    this.$forceUpdate();
                };
                window.addEventListener('billing-cloud-dataset', this._cloudDatasetListener);
            }
            const loadCloudDatasets = (async () => {
            try {
                let [customOldReco, customStockJson] = await Promise.all([
                    (typeof window.OldRecoImporterModule !== 'undefined' && typeof window.OldRecoImporterModule.loadCustomOldRecoFromDb === 'function')
                        ? window.OldRecoImporterModule.loadCustomOldRecoFromDb().catch(e => { console.warn('[OldRecoImporter]', e); return null; })
                        : Promise.resolve(null),
                    (typeof BillingStorage !== 'undefined' && typeof BillingStorage.getItemAsync === 'function')
                        ? BillingStorage.getItemAsync('billing_custom_sap_stock').catch(e => { console.warn('[StockImporter]', e); return null; })
                        : Promise.resolve(null)
                ]);
                if (window.BillingCloudDatasets) {
                    [customOldReco, customStockJson] = await Promise.all([
                        window.BillingCloudDatasets.load('previousRecoMaster', customOldReco),
                        window.BillingCloudDatasets.load('stockMaster', customStockJson)
                    ]);
                }

                if (customOldReco && customOldReco.byContractorNorm && Object.keys(customOldReco.byContractorNorm).length > 0) {
                    window.ContractorOldReco = customOldReco;
                    window.__customOldReco = customOldReco; // lazy default load ke baad yahi restore hoga
                    this.hasCustomOldReco = true;
                    if (customOldReco.customOldRecoEdits) this.customOldRecoEdits = customOldReco.customOldRecoEdits;
                    console.log('[OldRecoImporter] Custom old reco loaded from IndexedDB:', customOldReco.meta);
                }
                const editsJson = localStorage.getItem('billing_custom_old_reco_edits_v1');
                if (editsJson) {
                    this.customOldRecoEdits = JSON.parse(editsJson);
                    this.hasCustomOldReco = true;
                }

                if (window.ContractorSapStock && !window.DefaultContractorSapStock) {
                    window.DefaultContractorSapStock = window.ContractorSapStock;
                }
                if (customStockJson) {
                    const customStock = typeof customStockJson === 'string' ? JSON.parse(customStockJson) : customStockJson;
                    if (customStock && customStock.byContractorNorm && Object.keys(customStock.byContractorNorm).length > 0) {
                        window.ContractorSapStock = customStock;
                        window.__customSapStock = customStock;
                        this.hasCustomStock = true;
                        this.customStockMeta = customStock.meta;
                        this.recoRevision = (this.recoRevision || 0) + 1;
                        this._dpStockMemo = null;
                        console.log('[StockImporter] Custom stock loaded from storage:', customStock.meta);
                    }
                }
            } catch (e) {
                console.warn('[Workspace] Concurrent custom data load failed:', e);
            }
            })();
            this._cloudDatasetsPromise = loadCloudDatasets;
            await loadCloudDatasets;
            // ⚡ Heavy defaults (8.1MB SAP stock + 2.2MB old-reco) boot ke baad idle-time par load —
            // pehle 10.6MB parse-time blocking JS thi. Custom data ho to usi ko restore rakhte hain.
            try {
                const idle = (typeof requestIdleCallback === 'function')
                    ? (cb) => requestIdleCallback(cb, { timeout: 3000 })
                    : (cb) => setTimeout(cb, 0);
                idle(() => {
                    try { this.lazyLoadHeavyData(); } catch (e) { console.warn('[LazyLoad] failed:', e); }
                });
            } catch (e) { console.warn('[LazyLoad] schedule failed:', e); }
            // Tab close/reload/switch par pending cloud sync flush — warna dusre PC par mapping nahi dikhega
            window.addEventListener('pagehide', () => { try { this.saveToStorage(); } catch(e) {} try { this.flushPendingSync(); } catch(e) {} });
            window.addEventListener('beforeunload', () => { try { this.saveToStorage(); } catch(e) {} try { this.flushPendingSync(); } catch(e) {} });
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'hidden') {
                    try { this.saveToStorage(); } catch(e) {}
                    try { this.flushPendingSync(); } catch(e) {}
                }
            });
            
            // PATCH FOR 907 & 934A MAPPINGS — sirf MISSING cheez bharo.
            // User ka saved rate/sapItems/qty kabhi overwrite mat karo (pehle replace tha — wahi reset bug tha).
            if (!localStorage.getItem('patch_907_934a_merge_v3')) {
                let patched = false;
                ['907', '934A'].forEach(code => {
                    const def = typeof defaultActivities !== 'undefined' ? defaultActivities[code] : null;
                    if (!def) return;
                    if (!this.activities[code]) {
                        this.activities[code] = JSON.parse(JSON.stringify(def));
                        patched = true;
                    } else {
                        if (!this.activities[code].materials) this.activities[code].materials = [];
                        if (!this.activities[code].title && def.title) { this.activities[code].title = def.title; patched = true; }
                        (def.materials || []).forEach((defMat, mIdx) => {
                            const cur = this.activities[code].materials[mIdx];
                            if (!cur) {
                                this.activities[code].materials[mIdx] = JSON.parse(JSON.stringify(defMat));
                                patched = true;
                            } else {
                                // Khali field bharo — bhari hui value ko haath mat lagao
                                if (!cur.itemCode && defMat.itemCode) { cur.itemCode = defMat.itemCode; patched = true; }
                                if (!cur.sapDescription && defMat.sapDescription) { cur.sapDescription = defMat.sapDescription; patched = true; }
                                if (!cur.sapUom && defMat.sapUom) { cur.sapUom = defMat.sapUom; patched = true; }
                                if (!cur.docHeader && defMat.docHeader) { cur.docHeader = defMat.docHeader; patched = true; }
                                if (!cur.sapItems && defMat.sapItems) { cur.sapItems = JSON.parse(JSON.stringify(defMat.sapItems)); patched = true; }
                            }
                        });
                    }
                });
                if (patched) { this._isLoading = false; this.saveToStorage(); }
                localStorage.setItem('patch_907_934a_merge_v3', 'true');
            }

            // Ensure N/A option is always available in sapMaterialsMaster
            if (Array.isArray(this.sapMaterialsMaster) && !this.sapMaterialsMaster.some(s => s && s.code === 'N/A')) {
                this.sapMaterialsMaster.unshift({
                    code: 'N/A',
                    desc: 'NOT APPLICABLE',
                    uom: 'No'
                });
            }

            // Old migration patches permanently disabled to preserve user mappings

            // Standardize all activity titles and existing invoice items to "Activity [code] : ..."
            let actTitlesFixed = false;
            if (this.activities) {
                Object.keys(this.activities).forEach(k => {
                    const act = this.activities[k];
                    if (act && act.title) {
                        let clean = act.title.replace(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:\s*/i, '').replace(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:\s*/i, '').trim();
                        const desired = `Activity ${k} : ${clean}`;
                        if (act.title !== desired) {
                            act.title = desired;
                            actTitlesFixed = true;
                        }
                    }
                });
            }
            if (typeof this.cleanInvoicePlaceholderRows === 'function') {
                this.cleanInvoicePlaceholderRows();
            }
            if (this.invoiceData && Array.isArray(this.invoiceData.items)) {
                // If invoice has real activities/items, clean out any leftover blank rows
                const hasRealItems = this.invoiceData.items.some(it => it.actKey || (it.desc && it.desc.trim()) || (it.amount && Number(it.amount) > 0));
                if (hasRealItems && this.invoiceData.items.length > 1) {
                    const beforeLen = this.invoiceData.items.length;
                    this.invoiceData.items = this.invoiceData.items.filter(it => {
                        const isBlank = !it.actKey && (!it.desc || !it.desc.trim()) && (!it.amount || Number(it.amount) === 0);
                        return !isBlank;
                    });
                    if (this.invoiceData.items.length !== beforeLen) {
                        this.invoiceData.items.forEach((it, idx) => { it.srNo = (idx + 1).toString(); });
                        actTitlesFixed = true;
                    }
                }

                this.invoiceData.items.forEach(it => {
                    const k = it.actKey || (typeof this.keyOfInvoiceItem === 'function' ? this.keyOfInvoiceItem(it) : ((it.desc && /^(?:Activity\s+)?([A-Za-z0-9]+)\s*:/i.test(it.desc)) ? it.desc.match(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:/i)[1] : ''));
                    if (k && this.activities && this.activities[k]) {
                        it.actKey = k;
                        const desired = typeof this.getActivityInvoiceDescription === 'function' ? this.getActivityInvoiceDescription(k) : `Activity ${k} : ${(this.activities[k].title || '').replace(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:\s*/i, '').trim()}`;
                        if (it.desc !== desired) {
                            it.desc = desired;
                            actTitlesFixed = true;
                        }
                    }
                });
            }
            if (actTitlesFixed) {
                this._isLoading = false;
                this.saveToStorage();
            }

            // ⚡ Auto-sync any existing Pole Schedule entries into Billing & Reconciliation
            try {
                if (this.poleScheduleQuantities && typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
                    Object.keys(this.poleScheduleQuantities).forEach(k => {
                        this.syncPoleScheduleToBillingAndReconciliation(k);
                    });
                }
            } catch(e) {}

            this._isLoading = false;
            // Normalize dummy trio locations to single Location 1 if unused
            try {
                if (this.locations && this.locations.length === 3 &&
                    this.locations[0].name === 'Ra-09 Bodhali' &&
                    this.locations[1].name === 'Ra-09 Gogaon' &&
                    this.locations[2].name === 'Ra-09 Nawegaon') {
                    this.locations = [{ name: 'Location 1' }];
                }
                if (this.poleScheduleLocations && typeof this.poleScheduleLocations === 'object') {
                    Object.keys(this.poleScheduleLocations).forEach(k => {
                        const locs = this.poleScheduleLocations[k];
                        if (Array.isArray(locs) && locs.length === 3 &&
                            locs[0].name === 'Ra-09 Bodhali' &&
                            locs[1].name === 'Ra-09 Gogaon' &&
                            locs[2].name === 'Ra-09 Nawegaon') {
                            const hasQty = typeof this.hasPoleScheduleQuantities === 'function' && this.hasPoleScheduleQuantities(k);
                            if (!hasQty) {
                                this.poleScheduleLocations[k] = [{ name: 'Location 1' }];
                            }
                        }
                    });
                }
            } catch(e) {}

            // Initial history snapshot
            this.takeSnapshot();

            // Auto-load GDrive Webhook URL from server env or projectMeta
            try {
                const isValidGas = (val) => {
                    if (!val || typeof val !== 'string') return false;
                    let s = val.trim().replace(/^["']|["']$/g, '');
                    if (s.startsWith('http://script.google.com/')) s = 'https://' + s.slice('http://'.length);
                    else if (s.startsWith('script.google.com/')) s = 'https://' + s;
                    return s.startsWith('https://script.google.com/') && s.includes('/exec');
                };
                const DEFAULT_GAS = 'https://script.google.com/macros/s/AKfycbw495PuqtHzuCATbRHI3dgofeWKaMVyYrUhc0twCdf0EbaPwSlpA81i0ExHdny6MZQ/exec';

                if (!isValidGas(this.gdriveWebhookUrl)) {
                    const local = localStorage.getItem('billing_gdrive_webhook_url');
                    const meta = this.projectMeta && this.projectMeta.gdriveWebhookUrl;
                    if (isValidGas(local)) {
                        this.gdriveWebhookUrl = local;
                    } else if (isValidGas(meta)) {
                        this.gdriveWebhookUrl = meta;
                    } else {
                        this.gdriveWebhookUrl = DEFAULT_GAS;
                        try { localStorage.setItem('billing_gdrive_webhook_url', DEFAULT_GAS); } catch(e) {}
                        if (this.projectMeta) this.projectMeta.gdriveWebhookUrl = DEFAULT_GAS;
                    }
                }
                fetch('/api/gdrive-config', {
                    headers: (() => { const h = {}; try { const k = localStorage.getItem('billing_api_key'); if (k) h['x-api-key'] = k; } catch(e){} return h; })()
                }).then(r => r.json()).then(d => {
                    if (d && d.webhookUrl && isValidGas(d.webhookUrl)) {
                        if (!isValidGas(this.gdriveWebhookUrl) || this.gdriveWebhookUrl === DEFAULT_GAS) {
                            this.gdriveWebhookUrl = d.webhookUrl;
                            try { localStorage.setItem('billing_gdrive_webhook_url', d.webhookUrl); } catch(e) {}
                        }
                    }
                }).catch(() => {});
            } catch(e) {}

            // Net wapas aaye to pending sync turant push ho jaye
            this.armOnlineRecovery();

            // Periodic heartbeat sync — push any unsaved local changes to MongoDB in real time
            this._heartbeatTimer = setInterval(async () => {
                if (this._isLoading) return;
                if (this.syncStatus === 'syncing') return;
                try {
                    const payload = this.buildSyncPayload();
                    const json = JSON.stringify(payload);
                    const payloadBytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(json).byteLength : json.length;
                    if (payloadBytes <= (window.BillingStorageTransport ? 32 : 4) * 1024 * 1024) {
                        const hash = typeof this.stableStateHash === 'function' ? this.stableStateHash(payload) : (typeof window !== 'undefined' && window.computeFullHash ? window.computeFullHash(json) : json.length + ':' + json.slice(0, 100));
                        if (hash !== this.lastSentHash) {
                            console.info('Heartbeat: unsynced change detected, pushing to cloud in real time');
                            await this.syncToMongoNow();
                        }
                    }
                } catch(e) {}
            }, 10000);

            // Prevent mouse scroll wheel from changing numbers in active input while keeping scrolling buttery smooth
            window.addEventListener('wheel', function (e) {
                if (document.activeElement && document.activeElement.type === 'number' && e.target === document.activeElement) {
                    document.activeElement.blur();
                }
            }, { passive: true });

            // Keyboard Shortcuts for Undo (Ctrl+Z) and Redo (Ctrl+Y / Ctrl+Shift+Z) & Escape for modals
            window.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    if (this.showAddSapWoModal) this.showAddSapWoModal = false;
                    if (this.showAdminModal) this.closeAdminModal();
                    if (this.dailyProgressModal) this.dailyProgressModal = '';
                }
                const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
                const isCmd = isMac ? e.metaKey : e.ctrlKey;
                if (isCmd && !e.altKey) {
                    const key = e.key.toLowerCase();
                    if (key === 'z' && !e.shiftKey) {
                        e.preventDefault();
                        if (document.activeElement && typeof document.activeElement.blur === 'function') {
                            document.activeElement.blur();
                        }
                        this.undo();
                    } else if ((key === 'y' && !e.shiftKey) || (key === 'z' && e.shiftKey)) {
                        e.preventDefault();
                        if (document.activeElement && typeof document.activeElement.blur === 'function') {
                            document.activeElement.blur();
                        }
                        this.redo();
                    }
                }
            });


    };

    // Custom directive: click-outside
    app.directive('reco-fit', window.RecoFitDirective);
    app.directive('click-outside', {
        mounted(el, binding) {
            el._clickOutsideCallback = binding.value;
            // Keep one stable listener so unmount removes the one registered.
            el._clickOutsideHandler = (event) => {
                if (!(el === event.target || el.contains(event.target)) && typeof el._clickOutsideCallback === 'function') {
                    el._clickOutsideCallback(event);
                }
            };
            document.addEventListener('click', el._clickOutsideHandler);
        },
        updated(el, binding) {
            el._clickOutsideCallback = binding.value;
        },
        unmounted(el) {
            document.removeEventListener('click', el._clickOutsideHandler);
            delete el._clickOutsideHandler;
            delete el._clickOutsideCallback;
        }
    });

        // 🛡️ Global Vue Error Handler (isolates crashes to specific sections)
    app.config.errorHandler = function(err, vm, info) {
        console.error('[Vue app.config.errorHandler Caught]:', err, info);
        try {
            if (vm && vm.sectionErrors) {
                const sec = vm.currentView || 'reconciliation';
                const msg = (err && (err.message || String(err))) || 'Component render issue';
                if (vm.sectionErrors[sec] !== msg) {
                    vm.sectionErrors[sec] = msg;
                }
            }
        } catch(e) {}
    };

    // 🛡️ Safe Root Mount with Emergency Fallback
    try {
        window.vm = app.mount('#app');
        window.app = app;
    } catch(mountErr) {
        console.error('[Vue Fatal Mount Error]:', mountErr);
        const appEl = document.getElementById('app');
        if (appEl) {
            // 🛡️ XSS guard: hero + status textContent se set — error message kabhi inject nahi hota
            appEl.textContent = '';
            const wrap = document.createElement('div');
            wrap.setAttribute('style', "min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0f172a; color: #f8fafc; font-family: 'Plus Jakarta Sans', system-ui, sans-serif; padding: 24px;");
            wrap.innerHTML = `
                <div style="max-width: 540px; background: #1e293b; border: 1.5px solid #ef4444; border-radius: 12px; padding: 28px; box-shadow: 0 10px 35px rgba(0,0,0,0.6); text-align: center;">
                    <div style="font-size: 2.8rem; margin-bottom: 12px;">🛡️</div>
                    <h2 style="font-size: 1.4rem; margin-bottom: 8px; color: #f87171; font-weight: 800;">Billing Pro — Safety Recovery</h2>
                    <p style="font-size: 0.92rem; color: #94a3b8; line-height: 1.5; margin-bottom: 16px;">
                        The page could not load because an error occurred. Reload the page to try again.
                    </p>
                    <div data-err style="font-size: 0.78rem; color: #fca5a5; background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.3); padding: 10px; border-radius: 6px; margin-bottom: 20px; word-break: break-all; font-family: monospace; text-align: left;"></div>
                    <div style="display: flex; gap: 12px; justify-content: center;">
                        <button data-reload style="background: #3b82f6; color: white; border: none; padding: 10px 20px; border-radius: 8px; font-weight: 700; cursor: pointer;">↺ Normal Reload</button>
                        <button data-reset style="background: rgba(239,68,68,0.2); color: #fca5a5; border: 1px solid #ef4444; padding: 10px 20px; border-radius: 8px; font-weight: 700; cursor: pointer;">↺ Reset Reco Cache</button>
                    </div>
                </div>
            `;
            try { wrap.querySelector('[data-err]').textContent = String(mountErr.message || mountErr); } catch(e) {}
            try { wrap.querySelector('[data-reload]').addEventListener('click', () => location.reload()); } catch(e) {}
            try {
                wrap.querySelector('[data-reset]').addEventListener('click', () => {
                    try { localStorage.removeItem('billing_custom_old_reco_v1'); } catch(e2) {}
                    try { localStorage.removeItem('billing_custom_old_reco_edits_v1'); } catch(e2) {}
                    location.reload();
                });
            } catch(e) {}
            appEl.appendChild(wrap);
        }
    }
})();
