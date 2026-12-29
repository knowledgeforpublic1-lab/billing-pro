/**
 * @file Daily Progress Standalone Application
 * @description Completely decoupled, shareable Daily Progress register.
 * Provides contractor selection, net stock issue verification, daily consumption entry,
 * manpower tracking, and multi-sheet Excel export.
 *
 * STRICT RULE: Completely isolated from Billing Pro billing states and RA bills.
 */

(function () {
    'use strict';

    const shareParams = new URLSearchParams(window.location.search);
    const linkContractor = shareParams.get('contractor') || shareParams.get('c') || '__link_required__';
    let requestContractor = linkContractor;
    const shareStorageKey = 'billing_daily_progress_share:' + encodeURIComponent(linkContractor);
    const readShareCache = () => localStorage.getItem(shareStorageKey) || localStorage.getItem('billing_daily_progress');
    async function shareFetch(url, options = {}) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const bounded = async task => {
            if (!controller) return task();
            let timer;
            try {
                return await Promise.race([
                    Promise.resolve().then(task),
                    new Promise((_, reject) => {
                        timer = setTimeout(() => {
                            reject(new Error('The server did not respond. Saving is not confirmed. Please try again.'));
                            controller.abort();
                        }, 20000);
                    })
                ]);
            } finally { clearTimeout(timer); }
        };
        const response = await bounded(() => fetch(url, { ...options, ...(controller ? { signal: controller.signal } : {}), credentials: 'same-origin', headers: {
            ...(options.headers || {}), 'X-DP-Share-Contractor': encodeURIComponent(requestContractor)
        } }));
        return {
            ok: response.ok, status: response.status,
            json: () => bounded(() => response.json()),
            arrayBuffer: () => bounded(() => response.arrayBuffer())
        };
    }

    function getTodayStr() {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(new Date());
    }

    function normId(str) {
        if (!str) return '';
        return String(str)
            .toLowerCase()
            .replace(/^m\/s\.?\s*/i, '')
            .replace(/[^a-z0-9]/g, '')
            .replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
    }
    function locationKey(value) { return value === 'legacy' ? '' : String(value || ''); }
    function reportKey(row) { return row.contractorId + '|' + row.date + '|' + locationKey(row.locationId); }

    function normDate(d) {
        if (!d) return '';
        const str = String(d).trim();
        const m = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
        if (m) {
            return `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
        }
        return str;
    }

    function splitWorkOrders(value) {
        const raw = Array.isArray(value) ? value : [value];
        return [...new Set(raw.flatMap(v => String(v || '').split(/[,/|;]+/))
            .map(v => v.trim())
            .filter(Boolean))];
    }

    const stockBlockWorkOrderCache = new WeakMap();

    function stockBlockWorkOrders(block) {
        if (!block) return [];
        const cached = stockBlockWorkOrderCache.get(block);
        if (cached) return cached;
        const workOrders = splitWorkOrders([block.allWorkOrders, block.workOrders, block.docHeader]);
        stockBlockWorkOrderCache.set(block, workOrders);
        return workOrders;
    }

    function matchesContractor(reportCid, actC) {
        if (!reportCid || !actC) return false;
        if (typeof actC === 'string') actC = { id: actC, name: actC };
        if (reportCid === actC.id || reportCid === actC.name) return true;
        const rNorm = normId(reportCid);
        if (!rNorm) return false;
        return rNorm === normId(actC.id) || rNorm === normId(actC.name);
    }

    const app = Vue.createApp({
        data() {
            const seed = window.DailyProgressSeed || { contractor: {}, items: [], records: [] };
            const defaultContractor = (seed.contractor && seed.contractor.id ? seed.contractor : null) || {
                id: 'mangesh-sonwane',
                name: 'MANGESH SONWANE',
                project: 'Gadchiroli (T-10)',
                feeder: 'ANGARA',
                engineer: 'AMIT GOMASE'
            };

            // URL query parameters
            const params = new URLSearchParams(window.location.search);
            const rawQueryContractor = params.get('contractor') || params.get('c') || '';
            const queryContractor = rawQueryContractor.toLowerCase() === 'all' ? '' : rawQueryContractor;

            return {
                sidebarOpen: false,
                currentTab: params.get('tab') === 'download' ? 'download' : 'entry', // 'entry' | 'stock' | 'history' | 'download'
                // Reusable links always open today's work date in IST.
                selectedDate: getTodayStr(),
                selectedContractorId: queryContractor || '',
                selectedLocationId: params.get('location') || '',
                locations: (typeof window !== 'undefined' && window.DefaultFeeders) ? [...window.DefaultFeeders.list] : [],
                newLocationName: '',
                locationError: '',
                divisionFilter: 'ALL',
                subDivisionFilter: 'ALL',
                substationFilter: 'ALL',
                feederSearch: '',
                locationDropdownOpen: false,
                locationSearchQuery: '',
                showCustomLocation: false,
                items: seed.items || [],
                sapStock: null,
                stockKeysByContractor: {},
                contractors: [defaultContractor],
                entryLoginUser: null,
                reports: [],
                reportStates: [],
                issues: [],
                // Current entry state
                quantities: {},
                manpower: { leader: 0, skilled: 0, unskilled: 0, tractor: 0, augur: 0, room: 0 },
                workItems: {},
                customWorkCatalog: [],
                workSearch: '',
                remarks: '',
                version: 0,
                dirty: false,
                filterMode: 'issued', // 'issued' (DEFAULT - Net Issue > 0) | 'all' | 'entered'
                searchQuery: '',
                visibleLimit: 80,
                busy: false,
                isDark: (function() {
                    try {
                        if (typeof document !== 'undefined' && document.documentElement) {
                            if (document.documentElement.classList.contains('dark') || (document.documentElement.dataset && document.documentElement.dataset.theme === 'dark')) return true;
                        }
                        if (typeof localStorage !== 'undefined') {
                            var sm = localStorage.getItem('billing_theme_mode') || localStorage.getItem('billing_theme');
                            if (sm === 'dark') return true;
                            if (sm === 'light' || sm === 'soft') return false;
                        }
                        if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
                            return true;
                        }
                    } catch(e) {}
                    return false;
                })(),
                saveStatus: 'ready', // 'ready' | 'saving' | 'saved'
                toastMsg: '',
                toastType: 'info',
                toastTimer: null,
                showAddContractorModal: false,
                showAddIssueModal: false,
                newContractorForm: { name: '', project: 'Gadchiroli (T-10)', feeder: '', engineer: '' },
                newIssueForm: { date: getTodayStr(), itemId: '', quantity: '', reference: '' },
                exportFrom: normDate(params.get('from')) || (function() {
                    const now = new Date();
                    const y = now.getFullYear();
                    const m = String(now.getMonth() + 1).padStart(2, '0');
                    return `${y}-${m}-01`;
                })(),
                exportTo: normDate(params.get('to')) || (function() {
                    const now = new Date();
                    const y = now.getFullYear();
                    const m = String(now.getMonth() + 1).padStart(2, '0');
                    const lastDay = new Date(y, now.getMonth() + 1, 0).getDate();
                    return `${y}-${m}-${String(lastDay).padStart(2, '0')}`;
                })(),
                exportFilter: 'active',
                exportSearch: '',
                contractorDropdownOpen: false,
                contractorSearchText: '',
                showShareModal: false,
                shareContractorSearch: '',
                shareSelectedContractor: null
            };
        },

        computed: {
            displayDate() {
                const [year, month, day] = this.selectedDate.split('-');
                return `${day}/${month}/${year.slice(-2)}`;
            },
            activeFeederName() {
                const location = this.activeLocationObj;
                const contractor = this.activeContractor || {};
                return (location && (location.feeder || location.feederName || location.name)) || contractor.feeder || contractor.feederName || '';
            },
            activeLocationName() {
                if (this.selectedLocationId === 'legacy' || !this.selectedLocationId) return 'Legacy / Unassigned';
                const found = (this.locations || []).find(row => row.id === this.selectedLocationId);
                if (found && found.name) return found.name;
                if (typeof window !== 'undefined' && window.DefaultFeeders) {
                    const def = window.DefaultFeeders.get(this.selectedLocationId);
                    if (def && def.name) return def.name;
                }
                return '';
            },
            canEnterLocation() {
                return !!this.selectedContractorId && !!this.selectedLocationId && this.selectedLocationId !== 'legacy' && (
                    (this.locations || []).some(row => row.id === this.selectedLocationId) ||
                    (typeof window !== 'undefined' && window.DefaultFeeders && !!window.DefaultFeeders.get(this.selectedLocationId))
                );
            },
            availableSubDivisions() {
                const div = this.divisionFilter || 'ALL';
                if (typeof window !== 'undefined' && window.DefaultFeeders) return window.DefaultFeeders.getSubDivisions(div === 'ALL' ? '' : div);
                const set = new Set();
                (this.locations || []).forEach(l => {
                    if ((div === 'ALL' || l.division === div) && l.subDivision) set.add(l.subDivision);
                });
                return Array.from(set).sort();
            },
            availableSubstations() {
                const div = this.divisionFilter || 'ALL';
                const sub = this.subDivisionFilter || 'ALL';
                if (typeof window !== 'undefined' && window.DefaultFeeders) return window.DefaultFeeders.getSubstations(div === 'ALL' ? '' : div, sub === 'ALL' ? '' : sub);
                const set = new Set();
                (this.locations || []).forEach(l => {
                    if ((div === 'ALL' || l.division === div) && (sub === 'ALL' || l.subDivision === sub) && l.substation) {
                        set.add(l.substation);
                    }
                });
                return Array.from(set).sort();
            },
            filteredLocations() {
                const defaults = (typeof window !== 'undefined' && window.DefaultFeeders && window.DefaultFeeders.list) || [];
                const current = Array.isArray(this.locations) ? this.locations : [];
                const map = new Map();
                defaults.forEach(def => map.set(def.id, { ...def }));
                current.forEach(loc => {
                    if (loc && loc.id) {
                        map.set(loc.id, map.has(loc.id) ? { ...map.get(loc.id), ...loc } : loc);
                    }
                });
                const list = Array.from(map.values());

                let div = this.divisionFilter || 'ALL';
                let sub = this.subDivisionFilter || 'ALL';
                let sst = this.substationFilter || 'ALL';
                const q = String(this.feederSearch || '').trim().toLowerCase();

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
            searchFilteredLocations() {
                const q = String(this.locationSearchQuery || '').trim().toLowerCase();
                if (!q) return this.filteredLocations;
                return this.filteredLocations.filter(loc => {
                    const text = (loc.name + ' ' + (loc.division || '') + ' ' + (loc.subDivision || '') + ' ' + (loc.substation || '') + ' ' + (loc.feeder || '')).toLowerCase();
                    return text.includes(q);
                });
            },
            activeLocationObj() {
                const id = this.selectedLocationId;
                if (!id || id === 'legacy') return null;
                const found = (this.locations || []).find(l => l.id === id);
                if (found) return found;
                if (typeof window !== 'undefined' && window.DefaultFeeders) {
                    const def = window.DefaultFeeders.get(id);
                    if (def) return def;
                }
                const rep = (this.contractorReports || []).find(r => locationKey(r.locationId) === id && r.locationName);
                if (rep) return { id, name: rep.locationName, feeder: rep.locationName };
                return null;
            },
            isAdmin() {
                return false; // Administrative actions belong to the Billing dashboard, never shared links.
            },
            isCurrentDateLocked() {
                const actC = this.activeContractor || {};
                const curDate = normDate(this.selectedDate);
                const locKey = locationKey(this.selectedLocationId);
                
                const stateObj = (this.reportStates || []).find(row => 
                    matchesContractor(row.contractorId, actC) && 
                    normDate(row.date) === curDate && 
                    locationKey(row.locationId) === locKey
                );

                const rep = (this.reports || []).find(r => 
                    matchesContractor(r.contractorId, actC) && 
                    normDate(r.date) === curDate && 
                    locationKey(r.locationId) === locKey
                );

                // 1. If explicit stateObj exists:
                if (stateObj) {
                    if (stateObj.state === 'open') return false;
                    if (stateObj.state === 'final') return true;
                }

                // 2. If report exists:
                if (rep) {
                    if (rep.pending) return false;
                    if (rep.state === 'open') return false;
                    if ((rep.state === 'final' || rep.final) && this.hasReportContent(rep)) return true;
                }

                return false;
            },
            isCurrentDateUnlocked() {
                if (this.isCurrentDateLocked) return false;
                const actC = this.activeContractor || {};
                const curDate = normDate(this.selectedDate);
                const locKey = locationKey(this.selectedLocationId);

                const stateObj = (this.reportStates || []).find(row => 
                    matchesContractor(row.contractorId, actC) && 
                    normDate(row.date) === curDate && 
                    locationKey(row.locationId) === locKey
                );
                if (stateObj && stateObj.state === 'open') return true;

                const rep = (this.reports || []).find(r => 
                    matchesContractor(r.contractorId, actC) && 
                    normDate(r.date) === curDate && 
                    locationKey(r.locationId) === locKey
                );
                if (rep && (rep.state === 'open' || !rep.state)) return true;

                return false;
            },
            canEditCurrentDate() {
                if (this.busy) return false;
                if (this.isCurrentDateLocked && !this.isAdmin) return false;
                return true;
            },
            shareFilteredContractors() {
                const list = this.contractors || [];
                const q = String(this.shareContractorSearch || '').trim().toLowerCase();
                if (!q) return list.filter(Boolean);
                return list.filter(c => {
                    if (!c) return false;
                    return (c.name && String(c.name).toLowerCase().includes(q)) ||
                           (c.id && String(c.id).toLowerCase().includes(q)) ||
                           (c.feeder && String(c.feeder).toLowerCase().includes(q)) ||
                           (c.engineer && String(c.engineer).toLowerCase().includes(q)) ||
                           (c.project && String(c.project).toLowerCase().includes(q));
                });
            },

            currentShareUrl() {
                const c = this.shareSelectedContractor || this.activeContractor || {};
                const cid = c.id || '';
                return this.getContractorShareUrl(cid);
            },

            whatsappShareUrl() {
                const c = this.shareSelectedContractor || this.activeContractor || {};
                const text = `*Daily Progress Entry Link*\nContractor: ${c.name || ''}\nOpens today\'s work date (IST)\nLink: ${this.currentShareUrl}`;
                return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
            },

            filteredContractors() {
                const list = this.contractors || [];
                const q = String(this.contractorSearchText || '').trim().toLowerCase();
                if (!q) return list.filter(Boolean);
                return list.filter(c => {
                    if (!c) return false;
                    return (c.name && String(c.name).toLowerCase().includes(q)) ||
                           (c.firmName && String(c.firmName).toLowerCase().includes(q)) ||
                           (c.id && String(c.id).toLowerCase().includes(q)) ||
                           (c.feeder && String(c.feeder).toLowerCase().includes(q)) ||
                           (c.engineer && String(c.engineer).toLowerCase().includes(q)) ||
                           (c.project && String(c.project).toLowerCase().includes(q));
                });
            },

            activeContractor() {
                const curId = this.selectedContractorId;
                const norm = normId(curId);
                const list = this.contractors || [];
                const found = list.find(c => normId(c.id) === norm || normId(c.name) === norm || c.id === curId);
                if (found) return found;
                if (curId) {
                    const niceName = String(curId).replace(/[-_]/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
                    return { id: curId, name: niceName, project: 'Gadchiroli (T-10)', feeder: 'ANGARA' };
                }
                return { id: '', name: '', project: 'Gadchiroli (T-10)', feeder: '', engineer: '' };
            },

            contractorReports() {
                const actC = this.activeContractor || {};
                return (this.reports || []).filter(r => matchesContractor(r.contractorId, actC));
            },

            activeReportObj() {
                const actC = this.activeContractor || {};
                const curDate = normDate(this.selectedDate);
                const locKey = locationKey(this.selectedLocationId);
                return (this.reports || []).find(r => 
                    matchesContractor(r.contractorId, actC) && 
                    normDate(r.date) === curDate && 
                    locationKey(r.locationId) === locKey
                ) || null;
            },

            activeReportSavedBy() {
                const rep = this.activeReportObj;
                if (!rep || !rep.savedBy) return '';
                if (typeof rep.savedBy === 'object') {
                    const name = rep.savedBy.name || rep.savedBy.username || rep.savedBy.id || '';
                    const mobile = rep.savedBy.mobile ? `(${rep.savedBy.mobile})` : '';
                    return [name, mobile].filter(Boolean).join(' ') || '';
                }
                return String(rep.savedBy);
            },

            activeReportSavedAt() {
                const rep = this.activeReportObj;
                if (!rep || (!rep.savedAt && !rep.updatedAt)) return '';
                try {
                    const d = new Date(rep.savedAt || rep.updatedAt);
                    if (isNaN(d.getTime())) return String(rep.savedAt || rep.updatedAt);
                    return new Intl.DateTimeFormat('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        day: '2-digit', month: 'short', year: 'numeric',
                        hour: '2-digit', minute: '2-digit', hour12: true
                    }).format(d);
                } catch (e) {
                    return rep.savedAt || rep.updatedAt;
                }
            },

            totalManpower() {
                return (Number(this.manpower.leader) || 0) + (Number(this.manpower.skilled) || 0) + (Number(this.manpower.unskilled) || 0);
            },

            enteredCount() {
                return Object.values(this.quantities).filter(q => Number(q) > 0).length;
            },

            stockItems() {
                const materials = Object.assign({}, ...this.findContractorStockBlocks(this.activeContractor).map(block => block.materials || {}));
                if (!window.DailyProgressModule?.getDailyProgressExportMaterials) return this.items || [];
                return window.DailyProgressModule.getDailyProgressExportMaterials.call({}, this.items || [], this.selectedDate, materials);
            },
            materialUnitIssues() {
                const reports = this.contractorReports.filter(row => normDate(row.date) <= this.selectedDate);
                return this.stockItems.flatMap(item => {
                    const message = this.materialQuantityIssue(item, this.quantities) || reports.map(row => this.materialQuantityIssue(item, row.quantities)).find(Boolean);
                    return message ? [{ code: item.code, message }] : [];
                });
            },
            exportReportsByDay() {
                const result = new Map(), location = locationKey(this.selectedLocationId);
                for (const report of this.contractorReports) {
                    if (locationKey(report.locationId) !== location) continue;
                    const date = normDate(report.date), previous = result.get(date);
                    const delta = Number(report.version || 0) - Number(previous?.version || 0);
                    if (!previous || delta > 0 || (delta === 0 && (Date.parse(report.savedAt || report.updatedAt || '') || 0) >= (Date.parse(previous.savedAt || previous.updatedAt || '') || 0))) result.set(date, report);
                }
                return result;
            },
            exportMaterialsById() {
                return new Map(this.stockItems.map(item => [String(item.id), item]));
            },
            exportItemTotals() {
                const days = this.getExportDays(), result = new Map();
                const autoHelper = window.DailyProgressModule && window.DailyProgressModule.getDailyProgressAutoConcreteMap;
                const autoCtx = autoHelper ? {
                    getDailyProgressConcreteDefaultConfig: window.DailyProgressModule.getDailyProgressConcreteDefaultConfig,
                    getDailyProgressConcreteRatioConfig: window.DailyProgressModule.getDailyProgressConcreteRatioConfig,
                    getDailyProgressItemStock: it => this.getItemStock(it)
                } : null;
                const autoByDay = autoCtx ? new Map(days.map(d => [d, autoHelper.call(autoCtx, this.exportReportsByDay.get(d), this.stockItems, this.exportTo)])) : null;
                for (const item of this.stockItems) {
                    const values = days.map(date => {
                        const manualQ = this.materialQuantity(item, this.exportReportsByDay.get(date)?.quantities);
                        if (manualQ === null) return null;
                        const autoQ = (autoByDay && autoByDay.get(date)?.get(String(item.id))) || 0;
                        return Math.round((manualQ + autoQ) * 1000) / 1000;
                    });
                    result.set(String(item.id), values.some(value => value === null) ? null : Math.round(values.reduce((sum, value) => sum + value, 0) * 1000) / 1000);
                }
                return result;
            },
            issuedItemsCount() {
                return this.stockItems.filter(item => {
                    const st = this.getItemStock(item);
                    return st.totalIssued > 0;
                }).length;
            },

            filteredItems() {
                const q = (this.searchQuery || '').toLowerCase().trim();
                return this.stockItems.filter(item => {
                    const matchSearch = !q || (item.name || '').toLowerCase().includes(q) || String(item.code || '').toLowerCase().includes(q);
                    if (!matchSearch) return false;

                    if (this.filterMode === 'entered') {
                        return this.materialQuantity(item, this.quantities) > 0;
                    }
                    if (this.filterMode === 'issued') {
                        const st = this.getItemStock(item);
                        return st.totalIssued > 0;
                    }
                    return true;
                });
            }
        },

        watch: {
            currentTab(newTab) {
                if (newTab === 'download') {
                    if (!this.exportFrom || this.exportFrom.startsWith('2026-09')) {
                        this.setExportRange('current_month');
                    }
                }
            },
            async selectedContractorId(cid) {
                if (cid !== this.selectedContractorId) return;
                await Promise.all([this.ensureStock(), this.loadLocations()]);
                if (cid === this.selectedContractorId && !this.dirty) {
                    this.loadReportForActiveDate();
                }
            },
            selectedLocationId() { this.loadReportForActiveDate(); },
            selectedDate() {
                this.loadReportForActiveDate();
            }
        },

        async mounted() {
            this.applyTheme();
            if (window.DailyWorkerAuth) this.entryLoginUser = await window.DailyWorkerAuth.ready;
            await this.initData();
            if (typeof setInterval === 'function') {
                this._refreshTimer = setInterval(() => {
                    if (!document.hidden && !this.busy) this.ensureStock(true);
                    if (!document.hidden && !this.busy && !this.dirty) this.fetchLatestReportsSilently();
                }, 300000);
            }
            if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                document.addEventListener('click', (e) => {
                    if (this.contractorDropdownOpen && e.target && typeof e.target.closest === 'function' && !e.target.closest('.dp-contractor-picker-wrap')) {
                        this.contractorDropdownOpen = false;
                    }
                });
            }
        },

        beforeUnmount() {
            if (this._refreshTimer) clearInterval(this._refreshTimer);
        },

        methods: {
            hasReportContent(r) {
                if (!r) return false;
                return Object.values(r.quantities || {}).some(v => Number(v) > 0) ||
                    Object.values(r.manpower || {}).some(v => Number(v) > 0) ||
                    Boolean(String(r.remarks || '').trim());
            },
            applyTheme() {
                if (typeof document === 'undefined' || !document.documentElement) return;
                const mode = this.isDark ? 'dark' : 'light';
                if (document.documentElement.dataset) {
                    document.documentElement.dataset.theme = mode;
                }
                if (document.documentElement.classList && typeof document.documentElement.classList.toggle === 'function') {
                    document.documentElement.classList.toggle('dark', this.isDark);
                    document.documentElement.classList.toggle('dark-mode', this.isDark);
                }
                if (document.body) {
                    if (document.body.dataset) document.body.dataset.theme = mode;
                    if (document.body.classList && typeof document.body.classList.toggle === 'function') {
                        document.body.classList.toggle('dark', this.isDark);
                        document.body.classList.toggle('dark-mode', this.isDark);
                    }
                }
            },
            toggleTheme() {
                this.isDark = !this.isDark;
                const mode = this.isDark ? 'dark' : 'light';
                try {
                    if (typeof localStorage !== 'undefined') {
                        localStorage.setItem('billing_theme_mode', mode);
                        localStorage.setItem('billing_theme', mode);
                    }
                } catch(e) {}
                this.applyTheme();
                if (typeof this.showToast === 'function') {
                    this.showToast(this.isDark ? 'Dark Theme Active 🌙' : 'Light Theme Active ☀️', 'info');
                }
            },
            setDivision(div) {
                this.divisionFilter = div || 'ALL';
                this.subDivisionFilter = 'ALL';
                this.substationFilter = 'ALL';
                if (this.selectedLocationId && this.selectedLocationId !== 'legacy' && !this.filteredLocations.some(l => l.id === this.selectedLocationId)) {
                    this.selectedLocationId = '';
                }
            },
            setSubDivision(sub) {
                this.subDivisionFilter = sub || 'ALL';
                this.substationFilter = 'ALL';
                if (this.selectedLocationId && this.selectedLocationId !== 'legacy' && !this.filteredLocations.some(l => l.id === this.selectedLocationId)) {
                    this.selectedLocationId = '';
                }
            },
            setSubstation(sst) {
                this.substationFilter = sst || 'ALL';
                if (this.selectedLocationId && this.selectedLocationId !== 'legacy' && !this.filteredLocations.some(l => l.id === this.selectedLocationId)) {
                    this.selectedLocationId = '';
                }
            },
            clearLocationFilters() {
                this.divisionFilter = 'ALL';
                this.subDivisionFilter = 'ALL';
                this.substationFilter = 'ALL';
                this.feederSearch = '';
            },
            toggleLocationDropdown() {
                this.locationDropdownOpen = !this.locationDropdownOpen;
                if (this.locationDropdownOpen) {
                    this.locationSearchQuery = '';
                    this.$nextTick(() => {
                        const el = document.getElementById('location-search-input');
                        if (el) el.focus();
                    });
                }
            },
            closeLocationDropdown() {
                this.locationDropdownOpen = false;
                this.locationSearchQuery = '';
            },
            selectLocation(id) {
                this.locationDropdownOpen = false;
                this.locationSearchQuery = '';
                this.changeLocation(id);
            },
            syncFiltersFromLocation(id) {
                if (!id || id === 'legacy') return;
                const obj = (this.locations || []).find(l => l.id === id) || (typeof window !== 'undefined' && window.DefaultFeeders && window.DefaultFeeders.get(id));
                if (obj) {
                    if (obj.division) this.divisionFilter = obj.division;
                    if (obj.subDivision) this.subDivisionFilter = obj.subDivision;
                    if (obj.substation) this.substationFilter = obj.substation;
                }
            },
            async loadLocations() {
                const cid = this.selectedContractorId;
                if (this._locationContractor && this._locationContractor !== cid) this.selectedLocationId = '';
                this._locationContractor = cid;
                const defaults = (typeof window !== 'undefined' && window.DefaultFeeders && window.DefaultFeeders.list) || [];
                if ((!this.locations || !this.locations.length) && defaults.length) {
                    this.locations = [...defaults];
                }
                try {
                    const response = await shareFetch('/api/dp-worker/locations?contractorId=' + encodeURIComponent(cid), { cache: 'no-store' });
                    const data = await response.json();
                    if (!response.ok || !data.success) throw new Error(data.error || 'Unable to load locations.');
                    if (cid !== this.selectedContractorId) return;
                    const fetched = data.locations || [];
                    const map = new Map();
                    defaults.forEach(def => map.set(def.id, { ...def }));
                    fetched.forEach(loc => {
                        if (loc && loc.id) {
                            map.set(loc.id, map.has(loc.id) ? { ...map.get(loc.id), ...loc } : loc);
                        }
                    });
                    this.locations = Array.from(map.values());
                    if (this.selectedLocationId && this.selectedLocationId !== 'legacy' && !this.locations.some(row => row.id === this.selectedLocationId)) this.selectedLocationId = '';
                    this.locationError = '';
                    if (this.selectedLocationId) this.syncFiltersFromLocation(this.selectedLocationId);
                } catch (error) {
                    this.locationError = error.message;
                    if ((!this.locations || !this.locations.length) && defaults.length) {
                        this.locations = [...defaults];
                    }
                }
            },
            changeLocation(id) {
                if (this.busy) return;
                if (this.dirty && !confirm('Discard unsaved changes and switch location?')) return;
                this.selectedLocationId = id;
                this.feederSearch = '';
                this.syncFiltersFromLocation(id);
                if (id && !this.contractorReports.some(r => locationKey(r.locationId) === locationKey(id))) {
                    this.fetchLatestReportsSilently(true);
                }
            },
            async addLocation() {
                if (this.busy) return;
                if (this.dirty) return this.showToast('Save the pending entry before switching location.', 'warning');
                const name = String(this.newLocationName || '').trim();
                if (!name) return this.showToast('Enter a location name.', 'warning');
                this.busy = true;
                try {
                    const response = await shareFetch('/api/dp-worker/locations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contractorId: this.selectedContractorId, name }) });
                    const data = await response.json();
                    if (!response.ok || !data.success) throw new Error(data.error || 'Unable to save the location.');
                    await this.loadLocations();
                    this.selectedLocationId = data.location.id; this.newLocationName = '';
                    this.loadReportForActiveDate();
                } catch (error) { this.showToast(error.message, 'error'); }
                finally { this.busy = false; }
            },
            matchesContractor(a, b) { return matchesContractor(a, b); },
            normDate(d) { return normDate(d); },
            locationKey(k) { return locationKey(k); },

            onContractorSearchInput(val) {
                this.contractorSearchText = val;
                this.contractorDropdownOpen = true;
            },

            onContractorSearchFocus() {
                this.contractorDropdownOpen = true;
                this.contractorSearchText = '';
            },

            clearContractorSearch() {
                this.contractorSearchText = '';
                this.contractorDropdownOpen = true;
                const field = this.$refs.contractorPanelSearchRef || this.$refs.contractorSearchRef;
                if (field) field.focus();
            },

            toggleContractorDropdown() {
                this.contractorDropdownOpen = !this.contractorDropdownOpen;
                if (this.contractorDropdownOpen) {
                    this.contractorSearchText = '';
                    if (typeof this.$nextTick === 'function') {
                        this.$nextTick(() => {
                            const field = this.$refs.contractorPanelSearchRef || this.$refs.contractorSearchRef;
                            if (field) field.focus();
                        });
                    }
                }
            },

            closeContractorDropdown() {
                this.contractorDropdownOpen = false;
                this.contractorSearchText = '';
            },

            selectContractor(cid) {
                if (!(this.contractors || []).some(c => c.id === cid)) return;
                if (this.dirty) return this.showToast('Save the current entry before switching contractor.', 'warning');
                if (this.busy) return;
                requestContractor = cid;
                if (this.dirty && !confirm('Discard unsaved changes and switch contractor?')) return;
                if (cid !== this.selectedContractorId) { this.selectedLocationId = ''; this.locations = []; this.dirty = false; }
                this.selectedContractorId = cid;
                this.contractorDropdownOpen = false;
                this.contractorSearchText = '';
            },

            showToast(msg, type = 'info') {
                this.toastMsg = msg;
                this.toastType = type;
                if (this.toastTimer) clearTimeout(this.toastTimer);
                this.toastTimer = setTimeout(() => { this.toastMsg = ''; }, 4000);
            },

            async initData() {
                this.busy = true;
                try {
                    // History and the display catalog do not depend on each other.
                    const cloudData = (async () => {
                        try {
                            const res = await shareFetch('/api/daily-progress/data?t=' + Date.now());
                            if (res.ok) {
                                const result = await res.json();
                                if (result && result.success && result.data) {
                                    this._lastSilentFetchAt = Date.now();
                                    return result.data;
                                }
                            }
                        } catch (e) {
                            console.info('[DailyProgressStandalone] Cloud load error, falling back to local:', e.message);
                        }
                        return null;
                    })();
                    // 1. Build initial contractors list from defaultContractorsList + seed + SAP Stock
                    const contractorsMap = new Map();
                    const seed = window.DailyProgressSeed || {};
                    if (seed.contractor) {
                        contractorsMap.set(normId(seed.contractor.id), { ...seed.contractor });
                    }
                    const srcList = (typeof window !== 'undefined' && (window.defaultContractorsList || window.DefaultContractors)) || [];
                    if (Array.isArray(srcList)) {
                        srcList.forEach(c => {
                            const n = normId(c.id || c.name);
                            if (!n) return;
                            const workOrders = {
                                workOrderNo: c.workOrderNo || '',
                                workOrderNumbers: c.workOrderNumbers || '',
                                workOrders: c.workOrders || '',
                                allWorkOrders: c.allWorkOrders || ''
                            };
                            const existing = contractorsMap.get(n);
                            if (existing) {
                                Object.keys(workOrders).forEach(k => {
                                    if (!existing[k] && workOrders[k]) existing[k] = workOrders[k];
                                });
                                return;
                            }
                            contractorsMap.set(n, {
                                id: c.id || n,
                                name: c.name || c.firmName,
                                project: 'Gadchiroli (T-10)',
                                feeder: c.feederName || c.feeder || '',
                                engineer: c.engineer || '',
                                ...workOrders
                            });
                        });
                    }

                    if (window.ContractorSapStock && window.ContractorSapStock.byContractorNorm) {
                        for (const [key, block] of Object.entries(window.ContractorSapStock.byContractorNorm)) {
                            if (!contractorsMap.has(key) && block && block.contractorName) {
                                contractorsMap.set(key, {
                                    id: key,
                                    name: block.contractorName,
                                    project: 'Gadchiroli (T-10)',
                                    feeder: '',
                                    engineer: ''
                                });
                            }
                        }
                    }

                    const mappingGroups = (window.DefaultSapContractorMapping || window.MasterSapCodeMapping || {}).groups;
                    if (mappingGroups) {
                        for (const [key, group] of Object.entries(mappingGroups)) {
                            if (!contractorsMap.has(key) && group && group.displayName) {
                                contractorsMap.set(key, {
                                    id: key,
                                    name: group.displayName,
                                    project: 'Gadchiroli (T-10)',
                                    feeder: '',
                                    engineer: ''
                                });
                            }
                        }
                    }

                    // 1b. Public sanitized catalog (contractor names + materials) for logged-out share links.
                    if (!this.items.length || this.contractors.length < 2) {
                        try {
                            const catRes = await shareFetch('/api/daily-entry/catalog', { cache: 'no-store' });
                            if (catRes.ok) {
                                const catalog = await catRes.json();
                                if (catalog && catalog.success) {
                                    if (Array.isArray(catalog.items) && catalog.items.length) this.items = catalog.items;
                                    (catalog.contractors || []).forEach(c => {
                                        const n = normId(c.name || c.id);
                                        if (n && !contractorsMap.has(n)) contractorsMap.set(n, c);
                                    });
                                }
                            }
                        } catch (e) {
                            console.info('[DailyProgressStandalone] Public catalog unavailable:', e.message);
                        }
                    }

                    // 2. Fetch cloud data or localStorage
                    let loaded = await cloudData;

                    if (!loaded) {
                        try {
                            const localStr = readShareCache();
                            if (localStr) loaded = JSON.parse(localStr);
                        } catch (e) { }
                    } else {
                        // A confirmed cloud read must not discard an unsent device draft.
                        try {
                            const cached = JSON.parse(readShareCache() || 'null');
                            const reports = new Map((loaded.reports || []).map(r => [reportKey(r), r]));
                            for (const r of cached && cached.reports || []) {
                                if (r.pending) reports.set(reportKey(r), r);
                            }
                            loaded.reports = [...reports.values()];
                        } catch (e) { }
                    }

                    // 3. Merge data
                    if (loaded) {
                        if (Array.isArray(loaded.contractors)) {
                            const hasAuthoritativeList = contractorsMap.size > 0;
                            loaded.contractors.forEach(c => {
                                const n = normId(c.name || c.id);
                                if (!n) return;
                                if (hasAuthoritativeList && !contractorsMap.has(n)) return;
                                contractorsMap.set(n, { ...contractorsMap.get(n), ...c });
                            });
                        }
                        this.reports = Array.isArray(loaded.reports) ? loaded.reports : [];
                        this.reportStates = Array.isArray(loaded.reportStates) ? loaded.reportStates : [];
                        this.issues = Array.isArray(loaded.issues) ? loaded.issues : [];
                    } else if (seed.records && seed.contractor) {
                        // Seed default September 2026 reports
                        this.reports = seed.records.map(r => ({
                            contractorId: seed.contractor.id,
                            date: r.date,
                            quantities: { ...(r.quantities || {}) },
                            manpower: { ...(r.manpower || {}) },
                            workItems: { ...(r.workItems || {}) },
                            remarks: r.remarks || '',
                            version: 1
                        }));
                    }

                    this.contractors = Array.from(contractorsMap.values());
                    const login = window.DailyWorkerAuth && window.DailyWorkerAuth.user;
                    if (login && login.role !== 'admin') {
                        const hasPerm = cid => {
                            const list = login.availableContractorIds || login.contractorIds || [];
                            if (list.includes('*') || list.includes('all')) return true;
                            return list.some(allowedId => matchesContractor(allowedId, { id: cid, name: cid }));
                        };
                        this.contractors = this.contractors.filter(c => hasPerm(c.id));
                        this.reports = this.reports.filter(row => hasPerm(row.contractorId));
                        this.issues = this.issues.filter(row => hasPerm(row.contractorId));
                        if (!this.contractors.length) throw new Error('No contractors are assigned to this login. Contact an administrator.');
                        if (this.contractors.length === 1 && !this.contractors.some(c => c.id === this.selectedContractorId)) {
                            this.selectedContractorId = this.contractors[0].id;
                        } else if (this.selectedContractorId && !this.contractors.some(c => c.id === this.selectedContractorId)) {
                            this.selectedContractorId = '';
                        }
                    }

                    // If URL param matched a specific contractor, select it
                    const params = new URLSearchParams(window.location.search);
                    const qCid = params.get('contractor') || params.get('c');
                    if (qCid && qCid.toLowerCase() !== 'all') {
                        let matched = this.contractors.find(c => matchesContractor(qCid, c));
                        if (matched) {
                            this.selectedContractorId = matched.id;
                        } else {
                            if (login && login.role !== 'admin') throw new Error('This login cannot access the linked contractor. Ask an administrator for the correct link.');
                            const niceName = qCid.replace(/[-_]/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
                            const fallbackContractor = {
                                id: qCid,
                                name: niceName,
                                project: 'Gadchiroli (T-10)',
                                feeder: 'ANGARA',
                                engineer: 'SUPERVISOR'
                            };
                            this.contractors.push(fallbackContractor);
                            this.selectedContractorId = fallbackContractor.id;
                        }
                    }

                    // Keep the permitted picker while isolating device data to its assignments.
                    const allowed = cid => this.contractors.some(c => matchesContractor(cid, c));
                    this.reports = this.reports.filter(row => allowed(row.contractorId));
                    this.reportStates = this.reportStates.filter(row => allowed(row.contractorId));
                    this.issues = this.issues.filter(row => allowed(row.contractorId));
                    requestContractor = this.selectedContractorId;

                    await Promise.all([this.ensureStock(), this.loadLocations()]);
                    this.loadReportForActiveDate();
                } catch (err) {
                    console.error('[DailyProgressStandalone] Init error:', err);
                    this.showToast(err.message || 'Unable to load contractor data. Please try again.', 'error');
                } finally {
                    this.busy = false;
                }
            },

            findContractorStockBlocks(actC) {
                actC = actC || this.activeContractor || {};
                const sapStock = this.sapStock || window.ContractorSapStock;
                const byNorm = sapStock && sapStock.byContractorNorm;
                if (!byNorm || !actC) return [];

                const candidateNames = [actC.id, actC.name].filter(Boolean);
                const qNorms = [...new Set(candidateNames.map(normId).filter(n => n.length >= 2))];
                const desiredWos = splitWorkOrders([
                    actC.workOrderNo,
                    actC.workOrderNumbers,
                    actC.workOrders,
                    actC.allWorkOrders
                ]);
                const cacheKey = qNorms.join('|') + '#' + desiredWos.join(',');
                if (this._stockBlocksCache && this._stockBlocksCacheKey === cacheKey && this._stockBlocksCacheRef === byNorm) {
                    return this._stockBlocksCache;
                }

                const candidates = new Map();
                const add = (key, block) => {
                    if (!block) return;
                    const blockWos = stockBlockWorkOrders(block).slice().sort();
                    const identity = blockWos.length ? 'wo:' + blockWos.join(',') : 'key:' + key;
                    const previous = candidates.get(identity);
                    const size = Object.keys(block.materials || {}).length;
                    const previousSize = previous ? Object.keys(previous.block.materials || {}).length : -1;
                    if (!previous || size > previousSize) candidates.set(identity, { key, block });
                };
                const matchesDesiredWorkOrder = block => {
                    if (!desiredWos.length) return true;
                    const blockWos = stockBlockWorkOrders(block);
                    if (!blockWos.length) return true;
                    return blockWos.some(wo => desiredWos.includes(wo));
                };

                // 1. Exact contractor id/name keys. Never let a wrong work order win over master data.
                // The public API already resolves SAP aliases and work orders for this contractor.
                for (const key of this.stockKeysByContractor[normId(actC.id)] || []) {
                    if (matchesDesiredWorkOrder(byNorm[key])) add(key, byNorm[key]);
                }
                for (const q of qNorms) {
                    const block = byNorm[q];
                    if (block && matchesDesiredWorkOrder(block)) add(q, block);
                }

                // 2. Exact mapping groups only.
                const mapGroups = (window.DefaultSapContractorMapping || window.MasterSapCodeMapping || {}).groups || {};
                for (const [gKey, group] of Object.entries(mapGroups)) {
                    const names = [gKey, group && group.displayName, ...((group && group.rawNorms) || [])].map(normId).filter(Boolean);
                    const groupWos = splitWorkOrders((group && group.wos) || []);
                    if (!names.some(n => qNorms.includes(n)) && !groupWos.some(wo => desiredWos.includes(wo))) continue;
                    if (byNorm[gKey] && matchesDesiredWorkOrder(byNorm[gKey])) add(gKey, byNorm[gKey]);
                    for (const [key, block] of Object.entries(byNorm)) {
                        const blockWos = stockBlockWorkOrders(block);
                        const groupMatch = names.includes(key) || blockWos.some(wo => groupWos.includes(wo));
                        if (groupMatch && matchesDesiredWorkOrder(block)) add(key, block);
                    }
                }

                // 3. Exact contractor name only (no substring or token matching).
                for (const [key, block] of Object.entries(byNorm)) {
                    const cName = normId(block && block.contractorName);
                    if (qNorms.includes(cName) && matchesDesiredWorkOrder(block)) add(key, block);
                }

                const result = [...candidates.values()].map(entry => entry.block);
                this._stockBlocksCache = result;
                this._stockBlocksCacheKey = cacheKey;
                this._stockBlocksCacheRef = byNorm;
                return result;
            },

            findContractorStockBlock(actC) {
                return this.findContractorStockBlocks(actC)[0] || null;
            },

            async ensureStock(force = false) {
                const actC = this.activeContractor || {};
                const cid = actC.id || this.selectedContractorId || '';
                if (!cid) return;
                if (!force && this.stockKeysByContractor[normId(cid)]) return;
                const reqKey = normId(cid) + '_' + normId(actC.name || '');
                if (this._stockRequest === reqKey) return;
                this._stockRequest = reqKey;
                try {
                    let res = await shareFetch('/api/daily-entry/stock/' + encodeURIComponent(cid), { cache: 'no-store' });
                    if (!res.ok) throw new Error('Latest stock unavailable; retry shortly.');
                    let payload = res.ok ? await res.json() : null;
                    if ((!payload || !payload.success || !payload.byContractorNorm || !Object.keys(payload.byContractorNorm).length) && actC.name && actC.name !== cid) {
                        res = await shareFetch('/api/daily-entry/stock/' + encodeURIComponent(actC.name), { cache: 'no-store' });
                        if (!res.ok) throw new Error('Latest stock unavailable; retry shortly.');
                        if (res.ok) payload = await res.json();
                    }
                    if (payload && payload.success && payload.byContractorNorm) {
                        const existing = { ...(this.sapStock?.byContractorNorm || {}) };
                        // A new upload replaces the contractor's ledger, including
                        // removed materials/work orders; never merge old issues back in.
                        for (const key of this.stockKeysByContractor[normId(cid)] || []) delete existing[key];
                        this.stockKeysByContractor = { ...this.stockKeysByContractor, [normId(cid)]: Object.keys(payload.byContractorNorm) };
                        this.sapStock = { byContractorNorm: { ...existing, ...payload.byContractorNorm } };
                    }
                } catch (e) {
                    console.info('[DailyProgressStandalone] Public stock unavailable:', e.message);
                } finally {
                    this._stockRequest = '';
                }
            },

            loadReportForActiveDate() {
                const actC = this.activeContractor || {};
                const curDate = normDate(this.selectedDate);

                const matchingReps = (this.reports || []).filter(r => {
                    return matchesContractor(r.contractorId, actC) && normDate(r.date) === curDate && locationKey(r.locationId) === locationKey(this.selectedLocationId);
                });

                // A correction removing quantities must supersede an older, fuller report.
                matchingReps.sort((a, b) => {
                    const verDiff = Number(b.version || 0) - Number(a.version || 0);
                    if (verDiff !== 0) return verDiff;
                    return (Date.parse(b.savedAt || b.updatedAt || '') || 0) - (Date.parse(a.savedAt || a.updatedAt || '') || 0);
                });

                const rep = matchingReps[0];
                if (rep) {
                    this.quantities = { ...(rep.quantities || {}) };
                    this.manpower = {
                        leader: Number(rep.manpower && rep.manpower.leader) || 0,
                        skilled: Number(rep.manpower && rep.manpower.skilled) || 0,
                        unskilled: Number(rep.manpower && rep.manpower.unskilled) || 0,
                        tractor: Number(rep.manpower && rep.manpower.tractor) || 0,
                        augur: Number(rep.manpower && rep.manpower.augur) || 0,
                        room: Number(rep.manpower && rep.manpower.room) || 0
                    };
                    this.workItems = rep.workItems && typeof rep.workItems === 'object' ? JSON.parse(JSON.stringify(rep.workItems)) : {};
                    this.remarks = rep.remarks || '';
                    this.version = rep.pending ? Number(rep.version || 0) : Number(rep.version || 1);
                    this.dirty = !!rep.pending;
                } else {
                    this.quantities = {};
                    this.manpower = { leader: 0, skilled: 0, unskilled: 0, tractor: 0, augur: 0, room: 0 };
                    this.workItems = {};
                    this.remarks = '';
                    this.version = (this.reportStates.find(row => matchesContractor(row.contractorId, actC) && row.date === curDate && locationKey(row.locationId) === locationKey(this.selectedLocationId)) || {}).version || 0;
                    this.dirty = false;

                    // Silently check if server has fresh draft/save from portal (throttled on rapid date/feeder switches)
                    if (!this._fetchingLatestReport && typeof fetch === 'function') {
                        if (!this._lastSilentFetchAt || (Date.now() - this._lastSilentFetchAt >= 15000)) {
                            this.fetchLatestReportsSilently();
                        }
                    }
                }
            },

            async fetchLatestReportsSilently(forceFresh = false) {
                if (this._fetchingLatestReport || this.busy || this.dirty) return;
                this._fetchingLatestReport = true;
                this._lastSilentFetchAt = Date.now();
                const cid = this.selectedContractorId;
                const epoch = this._dataEpoch || 0;
                try {
                    const res = await shareFetch(`/api/daily-progress/data?${forceFresh ? 'fresh=1&' : ''}t=${Date.now()}`);
                    if (res.ok) {
                        const resJson = await res.json();
                        if (this.dirty || this.busy || cid !== this.selectedContractorId || epoch !== (this._dataEpoch || 0)) return;
                        if (resJson && resJson.success && resJson.data && Array.isArray(resJson.data.reports)) {
                            const scope = this.activeContractor || {};
                            const permitted = row => this.contractors.some(c => matchesContractor(row.contractorId, c));
                            const reports = new Map(this.reports.filter(r => permitted(r) && !matchesContractor(r.contractorId, scope)).map(r => [reportKey(r), r]));
                            for (const r of resJson.data.reports.filter(r => matchesContractor(r.contractorId, scope))) reports.set(reportKey(r), r);
                            for (const r of this.reports) {
                                if (r.pending && permitted(r)) reports.set(reportKey(r), r);
                            }
                            this.reports = [...reports.values()];
                            this.reportStates = (resJson.data.reportStates || []).filter(r => matchesContractor(r.contractorId, scope));
                            if (Array.isArray(resJson.data.issues)) this.issues = resJson.data.issues.filter(r => matchesContractor(r.contractorId, scope));
                            if (!this.dirty) this.loadReportForActiveDate();
                        }
                    }
                } catch (_) {}
                finally {
                    this._fetchingLatestReport = false;
                }
            },

            onQuantityInput(itemId, val) {
                if (!this.canEditCurrentDate) {
                    this.showToast('This entry is locked. Ask an administrator to unlock it before making changes.', 'warning');
                    return;
                }
                const num = Number(val);
                const material = this.stockItems.find(item => String(item.id) === String(itemId));
                const issue = material && this.materialEntryIssue(material);
                if (issue) return this.showToast(issue, 'warning');
                const retained = { ...this.quantities };
                for (const id of material?.quantityIds || []) delete retained[id];
                this.quantities = retained;
                if (num > 0) {
                    // Keep the saved ID's original unit when its scale differs from stock.
                    this.quantities = { ...this.quantities, [itemId]: num / (material?.quantityFactors?.[itemId] ?? 1) };
                } else {
                    const copy = { ...this.quantities };
                    delete copy[itemId];
                    this.quantities = copy;
                }
                this.dirty = true;
            },

            changeDate(value) {
                const field = value && value.target;
                const raw = String(field ? field.value : value).trim();
                const dayFirst = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/);
                const next = dayFirst ? `${dayFirst[3].length === 2 ? '20' : ''}${dayFirst[3]}-${dayFirst[2].padStart(2, '0')}-${dayFirst[1].padStart(2, '0')}` : normDate(raw);
                const parsed = new Date(next + 'T00:00:00Z');
                const valid = /^\d{4}-\d{2}-\d{2}$/.test(next) && !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === next;
                if (!valid || (next !== this.selectedDate && (this.busy || this.dirty))) {
                    if (field) field.value = field.type === 'text' ? this.displayDate : this.selectedDate;
                    if (!valid) this.showToast('Enter a valid date in DD/MM/YY format.', 'warning');
                    if (valid) this.showToast(this.busy ? 'Wait for saving or loading to finish before changing the date.' : 'Save the current entry before changing the date.', 'warning');
                    return false;
                }
                this.selectedDate = next;
                if (field && field.type === 'text') field.value = this.displayDate;
                return true;
            },

            navigateDay(step) {
                const d = new Date((this.selectedDate || getTodayStr()) + 'T00:00:00Z');
                if (isNaN(d.getTime())) return;
                d.setUTCDate(d.getUTCDate() + step);
                this.changeDate(d.toISOString().slice(0, 10));
            },

            setToday() {
                this.changeDate(getTodayStr());
            },

            /**
             * Calculates Net Issued and consumption for any material item.
             * USER INSTRUCTION: "net balance na dikha kar net issue dikhao"
             */
            getItemStock(item, asOfDate) {
                if (!item) return { sapIssued: 0, manualIssued: 0, totalIssued: 0, totalConsumed: 0, balance: 0 };

                const actC = this.activeContractor || {};
                const cidNorm = normId(actC.id || '');
                const cNameNorm = normId(actC.name || '');
                const curDate = asOfDate || this.selectedDate || getTodayStr();
                const code = String(item.code || '').trim();

                let sapIssued = 0;
                if (code) {
                    for (const contractorBlock of this.findContractorStockBlocks(actC)) {
                        if (!contractorBlock || !contractorBlock.materials || !contractorBlock.materials[code]) continue;
                        const m = contractorBlock.materials[code];
                        if (Array.isArray(m.txns) && m.txns.length > 0) {
                            let mGross = 0, mMrn = 0;
                            for (const [dt, g, mrn] of m.txns) {
                                if (dt && dt <= curDate) {
                                    mGross += Number(g || 0);
                                    mMrn += Number(mrn || 0);
                                }
                            }
                            sapIssued += mGross - mMrn;
                        } else if (m.daily && typeof m.daily === 'object') {
                            let mGross = 0, mMrn = 0;
                            for (const [dt, arr] of Object.entries(m.daily)) {
                                if (dt && dt <= curDate) {
                                    mGross += Number((arr && arr[0]) || 0);
                                    mMrn += Number((arr && arr[1]) || 0);
                                }
                            }
                            sapIssued += mGross - mMrn;
                        } else {
                            sapIssued += Number(m.netIssue !== undefined ? m.netIssue : (m.issuedQty !== undefined ? m.issuedQty : (m.net || 0)));
                        }
                    }
                    sapIssued = Math.round(sapIssued * 1000) / 1000;
                }

                // 2. Manual Issues
                const manualIssued = (this.issues || [])
                    .filter(iss => matchesContractor(iss.contractorId, actC) && String(iss.itemId) === String(item.id) && (!iss.date || iss.date <= curDate))
                    .reduce((sum, iss) => sum + (Number(iss.quantity) || 0), 0);

                const totalIssued = Math.round((sapIssued + manualIssued) * 1000) / 1000;

                // 3. Total Consumed
                const consumption = (this.reports || [])
                    .filter(r => matchesContractor(r.contractorId, actC) && r.date <= curDate)
                    .map(r => this.materialQuantity(item, r.quantities));
                const totalConsumed = consumption.some(qty => qty === null) ? null : consumption.reduce((sum, qty) => sum + qty, 0);

                const balance = totalConsumed === null ? null : Math.round((totalIssued - totalConsumed) * 1000) / 1000;

                return {
                    sapIssued,
                    manualIssued,
                    totalIssued,
                    totalConsumed,
                    balance
                };
            },

            async saveProgress() {
                if (this.busy) return;
                if (!this.selectedContractorId) return this.showToast('Select a contractor first.', 'warning');
                if (!this.canEnterLocation) return this.showToast('Add or select a location first. Only an administrator can edit legacy entries.', 'warning');
                this._dataEpoch = (this._dataEpoch || 0) + 1;
                this.busy = true;
                this.saveStatus = 'saving';
                try {
                    const actC = this.activeContractor || {};
                    const cid = actC.id || this.selectedContractorId;
                    const cidNorm = normId(cid);
                    const cNameNorm = normId(actC.name || '');
                    const curDate = this.selectedDate;

                    const cleanQuantities = {};
                    for (const [k, v] of Object.entries(this.quantities)) {
                        const num = Number(v);
                        if (num > 0) cleanQuantities[k] = num;
                    }

                    const reportObj = {
                        contractorId: cid,
                        date: curDate,
                        locationId: this.selectedLocationId,
                        locationName: this.activeLocationName,
                        quantities: cleanQuantities,
                        manpower: { ...this.manpower },
                        workItems: this.cleanWorkItems(this.workItems),
                        remarks: this.remarks || '',
                        state: 'final',
                        version: (this.version || 0) + 1,
                        updatedAt: new Date().toISOString()
                    };

                    const existingIdx = this.reports.findIndex(r => {
                        return matchesContractor(r.contractorId, actC) && r.date === curDate && locationKey(r.locationId) === locationKey(this.selectedLocationId);
                    });
                    if (existingIdx >= 0) {
                        this.reports[existingIdx] = reportObj;
                    } else {
                        this.reports.push(reportObj);
                    }

                    const scopedReports = this.reports.filter(r => matchesContractor(r.contractorId, actC));
                    const localPayload = {
                        contractors: actC.id ? [actC] : [],
                        reports: scopedReports,
                        reportStates: (this.reportStates || []).filter(r => matchesContractor(r.contractorId, actC)),
                        issues: (this.issues || []).filter(i => matchesContractor(i.contractorId, actC)),
                        updatedAt: new Date().toISOString()
                    };

                    // Save locally first (scoped to active contractor to stay well under mobile storage limits)
                    let localSaved = false;
                    try {
                        const drafts = scopedReports.map(row => reportKey(row) === reportKey(reportObj) ? { ...row, version: this.version, pending: true } : row);
                        localStorage.setItem(shareStorageKey, JSON.stringify({ ...localPayload, reports: drafts }));
                        localSaved = true;
                    } catch (e) { }

                    // Save to cloud API (send only the edited report to prevent large payload crashes)
                    let cloudSaved = false;
                    let cloudError = '';
                    try {
                        const res = await shareFetch('/api/daily-progress/data', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ reports: [reportObj], updatedAt: localPayload.updatedAt })
                        });
                        const resJson = await res.json().catch(() => null);
                        if (!res.ok || !resJson || resJson.success !== true) {
                            cloudError = resJson && resJson.error || 'The server did not confirm the save. Please try again.';
                            if (res.status === 401 && window.DailyWorkerAuth) window.DailyWorkerAuth.expired();
                        } else {
                            if (resJson && resJson.success === true) {
                                cloudSaved = true;
                                this.version = reportObj.version;
                                for (const report of resJson.reports || []) {
                                    const index = this.reports.findIndex(row => reportKey(row) === reportKey(report));
                                    if (index >= 0) this.reports[index] = report;
                                    if (report.contractorId === cid && report.date === curDate) this.version = report.version;
                                }
                                try { localStorage.setItem(shareStorageKey, JSON.stringify({ ...localPayload, reports: this.reports.filter(r => matchesContractor(r.contractorId, actC)) })); } catch {}
                            }
                        }
                    } catch (e) {
                        cloudError = e.message;
                        console.warn('[DailyProgressStandalone] Cloud save network error:', e);
                    }

                    if (cloudSaved) {
                        this.dirty = false;
                        this.saveStatus = 'saved';
                        this.showToast(`Daily Progress saved & synced to cloud! ✅ (${this.selectedDate})`, 'success');
                    } else {
                        const index = this.reports.findIndex(row => reportKey(row) === reportKey(reportObj));
                        if (index >= 0) this.reports[index] = { ...reportObj, version: this.version, pending: true };
                        this.dirty = true;
                        this.saveStatus = 'offline';
                        this.showToast((localSaved ? 'Your draft is saved on this device. ' : 'The device copy could not be saved. Keep this page open and copy your entries. ') + cloudError, 'warning');
                    }
                } catch (err) {
                    this.showToast('Save failed: ' + err.message, 'error');
                } finally {
                    this.busy = false;
                }
            },

            async unlockCurrentDate() {
                if (!this.isAdmin) return this.showToast('Only an administrator can unlock this entry.', 'warning');
                const cName = this.activeContractor?.name || this.selectedContractorId;
                if (!confirm(`Unlock the entry for ${cName} on ${this.selectedDate}?`)) return;
                this.busy = true;
                try {
                    const actC = this.activeContractor || {};
                    const res = await shareFetch('/api/daily-progress/unlock', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            contractorId: actC.id || this.selectedContractorId,
                            date: this.selectedDate,
                            locationId: this.selectedLocationId
                        })
                    });
                    const data = await res.json();
                    if (!res.ok || !data.success) throw new Error(data.error || 'Unlock failed');
                    
                    const curDate = normDate(this.selectedDate);
                    const locKey = locationKey(this.selectedLocationId);
                    let stateObj = (this.reportStates || []).find(row => 
                        matchesContractor(row.contractorId, actC) && 
                        normDate(row.date) === curDate && 
                        locationKey(row.locationId) === locKey
                    );
                    if (stateObj) {
                        stateObj.state = 'open';
                    } else {
                        this.reportStates.push({
                            contractorId: actC.id || this.selectedContractorId,
                            date: curDate,
                            locationId: this.selectedLocationId,
                            state: 'open'
                        });
                    }
                    const rep = (this.reports || []).find(r => 
                        matchesContractor(r.contractorId, actC) && 
                        normDate(r.date) === curDate && 
                        locationKey(r.locationId) === locKey
                    );
                    if (rep) {
                        rep.state = 'open';
                        rep.final = false;
                    }

                    // Preserve and populate existing entered quantities and manpower
                    if (data.report && data.report.quantities && Object.keys(data.report.quantities).length) {
                        this.quantities = { ...(data.report.quantities || {}) };
                        if (data.report.manpower) this.manpower = { ...(data.report.manpower || {}) };
                        if (data.report.workItems) this.workItems = JSON.parse(JSON.stringify(data.report.workItems));
                        if (data.report.remarks) this.remarks = data.report.remarks;
                        if (data.report.version) this.version = Number(data.report.version);
                    } else if (rep && (rep.quantities && Object.keys(rep.quantities).length || rep.workItems && Object.keys(rep.workItems).length)) {
                        this.quantities = { ...(rep.quantities || {}) };
                        if (rep.manpower) this.manpower = { ...(rep.manpower || {}) };
                        if (rep.workItems) this.workItems = JSON.parse(JSON.stringify(rep.workItems));
                        if (rep.remarks) this.remarks = rep.remarks;
                        if (rep.version) this.version = Number(rep.version);
                    }
                    this.dirty = false;

                    this.showToast(`✅ Entry unlocked for ${this.selectedDate}! Changes can now be saved.`, 'success');
                } catch (err) {
                    this.showToast('Unlock error: ' + err.message, 'error');
                } finally {
                    this.busy = false;
                }
            },

            getContractorShareUrl(cid) {
                const origin = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : '';
                return `${origin}/daily-progress.html?contractor=${encodeURIComponent(cid)}${cid === this.selectedContractorId && this.selectedLocationId ? "&location=" + encodeURIComponent(this.selectedLocationId) : ""}`;
            },

            getContractorWhatsappUrl(c) {
                const url = this.getContractorShareUrl(c.id);
                const text = `*Daily Progress Entry Link*\nContractor: ${c.name || ''}\nOpens today\'s work date (IST)\nLink: ${url}`;
                return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
            },

            selectShareContractor(c) {
                this.shareSelectedContractor = c;
            },

            async copyShareUrl(url) {
                const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
                let copied = false;
                try {
                    copied = window.BillingShareLink ? await window.BillingShareLink.copy(url, { clipboard })
                        : clipboard?.writeText ? await Promise.resolve(clipboard.writeText(url)).then(() => true, () => false) : false;
                } catch (_) { }
                if (!copied) {
                    const select = () => { const field = this.$refs?.shareUrlInput; if (field) { field.focus(); field.select(); } };
                    if (typeof this.$nextTick === 'function') this.$nextTick(select); else select();
                }
                this.showToast(copied ? 'Share link copied.' : 'Copy the link from the field using Ctrl+C.', copied ? 'success' : 'info');
                return copied;
            },

            openShareModal() {
                this.shareSelectedContractor = this.activeContractor;
                this.shareContractorSearch = '';
                this.showShareModal = true;
                if (typeof this.$nextTick === 'function') {
                    this.$nextTick(() => {
                        if (this.$refs.shareSearchInput) {
                            this.$refs.shareSearchInput.focus();
                        }
                    });
                }
            },

            copyShareLink() {
                this.openShareModal();
                return this.copyShareUrl(this.currentShareUrl);
            },

            openReport(date, locationId) {
                const nextLocation = locationId === undefined || locationId === null ? this.selectedLocationId : (locationId === '' ? 'legacy' : locationId);
                if (this.busy || (this.dirty && (date !== this.selectedDate || nextLocation !== this.selectedLocationId))) {
                    this.showToast('Save the current entry before opening history.', 'warning');
                    return;
                }
                if (date && !this.changeDate(date)) return;
                this.feederSearch = '';
                this.selectedLocationId = nextLocation;
                if (nextLocation === 'legacy') {
                    this.divisionFilter = 'ALL';
                    this.subDivisionFilter = 'ALL';
                    this.substationFilter = 'ALL';
                } else {
                    this.syncFiltersFromLocation(nextLocation);
                }
                this.loadReportForActiveDate();
                this.currentTab = 'entry';
            },

            formatSavedAt(dateStr) {
                if (!dateStr) return '—';
                try {
                    const d = new Date(dateStr);
                    if (isNaN(d.getTime())) return String(dateStr);
                    return new Intl.DateTimeFormat('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        day: '2-digit', month: 'short', year: 'numeric',
                        hour: '2-digit', minute: '2-digit', hour12: true
                    }).format(d);
                } catch (e) {
                    return String(dateStr);
                }
            },

            formatSavedBy(savedBy) {
                if (!savedBy) return 'Field Supervisor';
                if (typeof savedBy === 'object') {
                    const name = savedBy.name || savedBy.username || savedBy.id || '';
                    const mobile = savedBy.mobile ? `(${savedBy.mobile})` : '';
                    return [name, mobile].filter(Boolean).join(' ') || 'Field Supervisor';
                }
                return String(savedBy);
            },

            async submitAddContractor() {
                if (!this.isAdmin) return;
                const name = (this.newContractorForm.name || '').trim();
                if (!name) return;
                const id = normId(name);
                const contractorObj = {
                    id: id,
                    name: name,
                    project: this.newContractorForm.project || 'Gadchiroli (T-10)',
                    feeder: this.newContractorForm.feeder || '',
                    engineer: this.newContractorForm.engineer || ''
                };
                this.contractors.push(contractorObj);
                this.selectedContractorId = id;
                this.showAddContractorModal = false;
                this.newContractorForm = { name: '', project: 'Gadchiroli (T-10)', feeder: '', engineer: '' };
                await this.saveProgress();
                this.showToast(`Contractor team [${name}] added!`, 'success');
            },

            submitAddIssue() {
                if (!this.isAdmin) return;
                const qty = Number(this.newIssueForm.quantity);
                if (!this.newIssueForm.itemId || !(qty > 0)) {
                    alert('Select a material and enter a valid quantity.');
                    return;
                }
                const issueObj = {
                    id: 'iss_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                    contractorId: this.activeContractor.id,
                    date: this.newIssueForm.date || this.selectedDate,
                    itemId: this.newIssueForm.itemId,
                    quantity: qty,
                    reference: (this.newIssueForm.reference || '').trim()
                };
                this.issues.push(issueObj);
                this.showAddIssueModal = false;
                this.newIssueForm = { date: getTodayStr(), itemId: '', quantity: '', reference: '' };
                this.saveProgress();
                this.showToast('Material issue record added! 📦', 'success');
            },

            getExportDays() {
                if (!this.exportFrom || !this.exportTo || this.exportFrom > this.exportTo) return [];
                const days = [];
                const dStart = new Date(this.exportFrom + 'T00:00:00Z');
                const dEnd = new Date(this.exportTo + 'T00:00:00Z');
                for (let d = new Date(dStart); d <= dEnd && days.length < 62; d.setUTCDate(d.getUTCDate() + 1)) {
                    days.push(d.toISOString().slice(0, 10));
                }
                return days.slice(0, 62);
            },

            getExportDayReport(date) {
                return this.exportReportsByDay.get(normDate(date));
            },

            materialQuantity(item, quantities) {
                // Unknown unit conversions must never erase a saved quantity or abort rendering.
                if (this.materialQuantityIssue(item, quantities)) return null;
                return window.DailyProgressModule?.getDailyProgressMaterialQuantity
                    ? window.DailyProgressModule.getDailyProgressMaterialQuantity(item, quantities)
                    : Number(quantities?.[item.id]) || 0;
            },
            materialQuantityIssue(item, quantities) {
                const invalid = (item.quantityIds || [item.id]).filter(id => Number(quantities?.[id]) && item.quantityFactors?.[id] === null);
                if (!invalid.length) return '';
                return 'Saved: ' + invalid.map(id => `${quantities[id]} ${item.quantityUnits?.[id] || ''}`).join(', ') + ` — stock unit ${item.unit}. Ask an administrator to verify the unit. Saved data is preserved.`;
            },
            materialEntryIssue(item) {
                return this.materialQuantityIssue(item, this.quantities) || (item.quantityFactors?.[item.id] === null
                    ? `SAP ${item.code}: entry unit and stock unit ${item.unit} must be verified by an administrator.` : '');
            },
            getExportDayQty(itemId, date) {
                const rep = this.getExportDayReport(date);
                const item = this.exportMaterialsById.get(String(itemId)) || { id: itemId };
                const manualQ = this.materialQuantity(item, rep?.quantities);
                if (manualQ === null) return null;
                const autoHelper = window.DailyProgressModule && window.DailyProgressModule.getDailyProgressAutoConcreteMap;
                let autoQ = 0;
                if (autoHelper && rep) {
                    const autoCtx = {
                        getDailyProgressConcreteDefaultConfig: window.DailyProgressModule.getDailyProgressConcreteDefaultConfig,
                        getDailyProgressConcreteRatioConfig: window.DailyProgressModule.getDailyProgressConcreteRatioConfig,
                        getDailyProgressItemStock: it => this.getItemStock(it)
                    };
                    autoQ = autoHelper.call(autoCtx, rep, this.stockItems, this.exportTo).get(String(itemId)) || 0;
                }
                return Math.round((manualQ + autoQ) * 1000) / 1000;
            },

            getExportItemTotal(itemId) {
                return this.exportItemTotals.get(String(itemId)) ?? (this.exportItemTotals.has(String(itemId)) ? null : 0);
            },

            cleanWorkItems(raw) {
                const out = {};
                if (!raw || typeof raw !== 'object') return out;
                for (const [k, v] of Object.entries(raw)) {
                    if (!v || typeof v !== 'object') continue;
                    const qty = Math.round((Number(v.qty) || 0) * 1000) / 1000;
                    const name = String(v.name || '').trim();
                    const unit = String(v.unit || 'No').trim() || 'No';
                    if (qty > 0 && name) out[k] = { name, unit, qty };
                }
                return out;
            },

            getDefaultWorkCatalog() {
                if (window.DailyProgressModule && typeof window.DailyProgressModule.getDailyProgressDefaultWorkCatalog === 'function') {
                    return window.DailyProgressModule.getDailyProgressDefaultWorkCatalog();
                }
                return [
                    { key: 'pole_pit_digging', name: 'Pole Pit Digging', unit: 'No' },
                    { key: 'stay_pit_digging', name: 'Stay Pit Digging', unit: 'No' },
                    { key: 'pole_shifting', name: 'Pole Shifting', unit: 'No' },
                    { key: 'pole_loading', name: 'Pole Loading', unit: 'No' },
                    { key: 'pole_unloading', name: 'Pole Unloading', unit: 'No' },
                    { key: 'pole_erection', name: 'Pole Erection', unit: 'No' },
                    { key: 'new_dtc_charged', name: 'New DTC Charged', unit: 'No' },
                    { key: 'existing_dtc_charged', name: 'Existing DTC Charged', unit: 'No' },
                    { key: 'spcp_jumper', name: 'SPCP / Jumper', unit: 'No' },
                    { key: 'muffing', name: 'Muffing', unit: 'Pole' },
                    { key: 'tree_trimming', name: 'Tree Trimming', unit: 'M' },
                    { key: 'line_charge', name: 'Line Charge', unit: 'KM' },
                    { key: 'lt_ht_wiring', name: 'LT / HT Wiring', unit: 'Span' },
                    { key: 'ab_cable_shifting', name: 'AB Cable Shifting', unit: 'Span' },
                    { key: 'line_dismantle', name: 'Line Dismantle', unit: 'Span' },
                    { key: 'lt_dummy', name: 'LT Dummy', unit: 'Span' },
                    { key: 'bifurcation_work', name: 'Bifurcation Work', unit: 'Location' }
                ];
            },

            getWorkCatalog() {
                const list = [...this.getDefaultWorkCatalog()];
                const seen = new Set(list.map(i => i.key));
                let stored = [];
                try { stored = JSON.parse(localStorage.getItem('dp_custom_work_catalog') || '[]'); } catch { stored = []; }
                for (const item of [...(Array.isArray(stored) ? stored : []), ...(Array.isArray(this.customWorkCatalog) ? this.customWorkCatalog : [])]) {
                    if (item && item.key && !seen.has(item.key)) { seen.add(item.key); list.push(item); }
                }
                const wi = this.workItems || {};
                for (const [key, entry] of Object.entries(wi)) {
                    if (!seen.has(key) && entry && entry.name) {
                        seen.add(key);
                        list.push({ key, name: entry.name, unit: entry.unit || 'No' });
                    }
                }
                return list;
            },

            getFilteredWorkCatalog() {
                const q = String(this.workSearch || '').trim().toLowerCase();
                const list = this.getWorkCatalog();
                if (!q) return list;
                return list.filter(item => item.name.toLowerCase().includes(q) || item.unit.toLowerCase().includes(q));
            },

            getWorkQty(key) {
                const entry = this.workItems && this.workItems[key];
                const qty = entry ? (Number(entry.qty) || 0) : 0;
                return qty > 0 ? qty : '';
            },

            onWorkChange(item, val) {
                const num = Number(val);
                if (!this.workItems || typeof this.workItems !== 'object') this.workItems = {};
                if (Number.isFinite(num) && num > 0) {
                    this.workItems[item.key] = { name: item.name, unit: item.unit, qty: Math.round(num * 1000) / 1000 };
                } else {
                    delete this.workItems[item.key];
                }
                this.dirty = true;
            },

            addCustomWorkItem() {
                if (!this.isAdmin) return;
                const name = (prompt('New work item name (e.g. Earthing Pit, Stay Tightening):') || '').trim();
                if (!name) return;
                const unit = (prompt('Unit (e.g. No, Pole, Span, M, KM, Location):', 'No') || 'No').trim() || 'No';
                const key = 'custom_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) + '_' + unit.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 12);
                if (!Array.isArray(this.customWorkCatalog)) this.customWorkCatalog = [];
                if (!this.customWorkCatalog.some(i => i.key === key)) {
                    this.customWorkCatalog.push({ key, name, unit });
                }
                try {
                    const prev = JSON.parse(localStorage.getItem('dp_custom_work_catalog') || '[]');
                    if (Array.isArray(prev) && !prev.some(i => i.key === key)) {
                        prev.push({ key, name, unit });
                        localStorage.setItem('dp_custom_work_catalog', JSON.stringify(prev));
                    }
                } catch {}
            },

            getExportWorkDayQty(day, key) {
                const rep = this.getExportDayReport(day);
                const entry = rep && rep.workItems && rep.workItems[key];
                return entry ? (Number(entry.qty) || 0) : 0;
            },

            getExportWorkRows() {
                const days = this.getExportDays();
                const catalog = [...this.getWorkCatalog()];
                const seen = new Set(catalog.map(i => i.key));
                for (const d of days) {
                    const rep = this.getExportDayReport(d);
                    const wi = rep && rep.workItems;
                    if (!wi || typeof wi !== 'object') continue;
                    for (const [key, entry] of Object.entries(wi)) {
                        if (!seen.has(key) && entry && entry.name && (Number(entry.qty) || 0) > 0) {
                            seen.add(key);
                            catalog.push({ key, name: entry.name, unit: entry.unit || 'No' });
                        }
                    }
                }
                return catalog.filter(item => days.some(d => this.getExportWorkDayQty(d, item.key) > 0));
            },

            getExportDayManpower(date, key) {
                const rep = this.getExportDayReport(date);
                if (!rep || !rep.manpower) return 0;
                if (key === 'total') {
                    return (Number(rep.manpower.leader) || 0) + (Number(rep.manpower.skilled) || 0) + (Number(rep.manpower.unskilled) || 0);
                }
                return Number(rep.manpower[key]) || 0;
            },

            getExportPreviewItems() {
                const items = this.stockItems || [];
                const filter = this.exportFilter || 'active';
                const q = String(this.exportSearch || '').trim().toLowerCase();

                return items.filter(it => {
                    if (q) {
                        const matches = String(it.name || '').toLowerCase().includes(q) ||
                            String(it.code || '').toLowerCase().includes(q);
                        if (!matches) return false;
                    }
                    if (filter === 'all') return true;
                    const stock = this.getItemStock(it);
                    const totalRangeConsumed = this.getExportItemTotal(it.id);
                    if (filter === 'entered') {
                        return totalRangeConsumed === null || totalRangeConsumed > 0;
                    }
                    if (filter === 'issued') {
                        return (stock && stock.totalIssued > 0);
                    }
                    return (stock && stock.totalIssued > 0) || totalRangeConsumed === null || totalRangeConsumed > 0;
                });
            },

            openExportTab() {
                this.setExportRange('selected_month');
                this.currentTab = 'download';
            },

            setExportRange(rangeType) {
                const localYmd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                const today = getTodayStr();
                const [tYear, tMonth, tDay] = today.split('-').map(Number);
                const baseDate = new Date(tYear, tMonth - 1, tDay);

                if (rangeType === 'selected_month') {
                    const [year, month] = this.selectedDate.split('-').map(Number);
                    this.exportFrom = `${year}-${String(month).padStart(2, '0')}-01`;
                    this.exportTo = `${year}-${String(month).padStart(2, '0')}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`;
                    return;
                }
                if (rangeType === 'today') {
                    this.exportFrom = today;
                    this.exportTo = today;
                } else if (rangeType === 'yesterday') {
                    const y = new Date(baseDate);
                    y.setDate(y.getDate() - 1);
                    const yStr = localYmd(y);
                    this.exportFrom = yStr;
                    this.exportTo = yStr;
                } else if (rangeType === 'this_week') {
                    const dow = baseDate.getDay();
                    const diffToMonday = dow === 0 ? -6 : (1 - dow);
                    const monday = new Date(baseDate);
                    monday.setDate(monday.getDate() + diffToMonday);
                    this.exportFrom = localYmd(monday);
                    this.exportTo = today;
                } else if (rangeType === 'current_month' || rangeType === 'this_month') {
                    this.exportFrom = `${tYear}-${String(tMonth).padStart(2, '0')}-01`;
                    this.exportTo = today;
                } else if (rangeType === 'prev_month' || rangeType === 'last_month') {
                    const prev = new Date(tYear, tMonth - 2, 1);
                    const pYear = prev.getFullYear();
                    const pMonth = String(prev.getMonth() + 1).padStart(2, '0');
                    const pLastDay = new Date(pYear, prev.getMonth() + 1, 0).getDate();
                    this.exportFrom = `${pYear}-${pMonth}-01`;
                    this.exportTo = `${pYear}-${pMonth}-${String(pLastDay).padStart(2, '0')}`;
                } else if (rangeType === 'all_time') {
                    const dates = (this.reports || [])
                        .filter(r => r && !r.deleted && matchesContractor(this.selectedContractorId, r.contractorId) && this.locationKey(r.locationId) === this.locationKey(this.selectedLocationId))
                        .map(r => r.date)
                        .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d || ''))
                        .sort();
                    if (dates.length) {
                        this.exportFrom = dates[0];
                        this.exportTo = dates[dates.length - 1];
                    } else {
                        this.exportFrom = today;
                        this.exportTo = today;
                    }
                } else if (rangeType === 'last30') {
                    const d30 = new Date(baseDate);
                    d30.setDate(d30.getDate() - 29);
                    this.exportFrom = localYmd(d30);
                    this.exportTo = today;
                }
            },

            formatShortDay(dateStr) {
                if (!dateStr) return '';
                const parts = dateStr.split('-');
                if (parts.length === 3) {
                    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    const mIdx = parseInt(parts[1], 10) - 1;
                    return `${parts[2]}-${monthNames[mIdx] || parts[1]}`;
                }
                return dateStr;
            },

            async downloadExcelReport() {
                if (this.busy) return;
                if (!window.DailyProgressModule?.downloadSharedExcel) {
                    try {
                        if (!window.dailyProgressExportLoader) window.dailyProgressExportLoader = new Promise((resolve, reject) => {
                            const script = document.createElement('script');
                            script.src = '/js/daily-progress.js?v=20261206_excel_fix';
                            script.onload = resolve;
                            script.onerror = () => { window.dailyProgressExportLoader = null; reject(new Error('Unable to load the Excel exporter. Please try again.')); };
                            document.head.appendChild(script);
                        });
                        await window.dailyProgressExportLoader;
                    } catch (error) { this.showToast(error.message, 'error'); return; }
                }
                return window.DailyProgressModule.downloadSharedExcel({
                    contractor: this.activeContractor, locationId: this.selectedLocationId,
                    locationName: this.activeLocationName, feederName: this.activeFeederName,
                    from: this.exportFrom, to: this.exportTo, filter: this.exportFilter,
                    items: this.items, reports: this.reports, dirty: this.dirty,
                    fetch: shareFetch, getStock: (item, asOf) => this.getItemStock(item, asOf),
                    getMaterial: code => this.findContractorStockBlocks(this.activeContractor).find(block => block.materials?.[code])?.materials[code],
                    showToast: (message, type) => this.showToast(message, type),
                    onBusy: value => { this.busy = value; }
                });
            }
        }
    });

    if (typeof app.directive === 'function') {
        app.directive('click-outside', {
            beforeMount(el, binding) {
                el._clickOutsideHandler = (event) => {
                    if (!(el === event.target || el.contains(event.target))) {
                        binding.value(event);
                    }
                };
                if (typeof document !== 'undefined') {
                    document.addEventListener('click', el._clickOutsideHandler);
                }
            },
            unmounted(el) {
                if (typeof document !== 'undefined' && el._clickOutsideHandler) {
                    document.removeEventListener('click', el._clickOutsideHandler);
                }
            }
        });
    }

    app.mount('#app');
})();
