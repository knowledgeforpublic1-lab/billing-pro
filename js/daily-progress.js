/**
 * @file Daily Progress Integration Module
 * @description Manages daily construction progress registers, material consumption,
 * manpower tracking, SAP stock linking & balance verification, and Excel reports.
 *
 * @module DailyProgressModule
 * @since v2.0
 */

const _dpExportMemo = new WeakMap();
function _getDpMemo(ctx) {
    let entry = _dpExportMemo.get(ctx);
    if (!entry) {
        entry = { days: null, reportMap: null, totals: null, preview: null };
        _dpExportMemo.set(ctx, entry);
    }
    return entry;
}

window.DailyProgressModule = {
    dailyProgressLocationKey(value) { return value === 'legacy' ? '' : String(value || ''); },
    dailyProgressReportKey(row) { return row.contractorId + '|' + row.date + '|' + this.dailyProgressLocationKey(row.locationId); },
    dailyProgressLocationName(targetId) {
        const id = targetId !== undefined ? targetId : this.dailyProgressLocationId;
        if (id === 'legacy' || !id) return 'Legacy / Unassigned';
        const found = (this.dailyProgressLocations || []).find(row => row.id === id);
        if (found && found.name) return found.name;
        if (typeof window !== 'undefined' && window.DefaultFeeders) {
            const def = window.DefaultFeeders.get(id);
            if (def && def.name) return def.name;
        }
        return 'Location';
    },
    dailyProgressLocationQuery(cid) { return cid === this.dailyProgressContractorId && this.dailyProgressLocationId ? '&location=' + encodeURIComponent(this.dailyProgressLocationId) : ''; },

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
    setDailyProgressDivision(div) {
        this.dpDivisionFilter = div || 'ALL';
        this.dpSubDivisionFilter = 'ALL';
        this.dpSubstationFilter = 'ALL';
    },
    setDailyProgressSubDivision(sub) {
        this.dpSubDivisionFilter = sub || 'ALL';
        this.dpSubstationFilter = 'ALL';
    },
    setDailyProgressSubstation(sst) {
        this.dpSubstationFilter = sst || 'ALL';
    },
    clearDailyProgressLocationFilter() {
        this.dpDivisionFilter = 'ALL';
        this.dpSubDivisionFilter = 'ALL';
        this.dpSubstationFilter = 'ALL';
        this.dpFeederSearch = '';
    },
    toggleDpLocationDropdown() {
        this.dpLocationDropdownOpen = !this.dpLocationDropdownOpen;
        if (this.dpLocationDropdownOpen) {
            this.dpLocationSearchQuery = '';
            this.$nextTick(() => {
                const el = document.getElementById('dp-location-search-input');
                if (el) el.focus();
            });
        }
    },
    closeDpLocationDropdown() {
        this.dpLocationDropdownOpen = false;
        this.dpLocationSearchQuery = '';
    },
    selectDpLocation(id) {
        this.dpLocationDropdownOpen = false;
        this.dpLocationSearchQuery = '';
        this.changeDailyProgressLocation(id);
    },
    setDailyProgressDateToday() {
        const today = this.todayDateStr || new Date().toISOString().slice(0, 10);
        this.onDailyProgressDateChange(today);
    },
    syncDailyProgressFiltersFromLocation(id) {
        if (!id || id === 'legacy') return;
        const loc = (this.dailyProgressLocations || []).find(l => l.id === id) || (typeof window !== 'undefined' && window.DefaultFeeders && window.DefaultFeeders.get(id));
        if (loc) {
            if (loc.division) this.dpDivisionFilter = loc.division;
            if (loc.subDivision) this.dpSubDivisionFilter = loc.subDivision;
            if (loc.substation) this.dpSubstationFilter = loc.substation;
        }
    },
    getFilteredDailyProgressLocations() {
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
    getAvailableDailyProgressSubDivisions() {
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
    getAvailableDailyProgressSubstations() {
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
    // ─── INITIALIZATION & PERSISTENCE ──────────────────────────────────────────

    async initDailyProgress(options = {}) {
        if (!this.dailyProgressDate) {
            this.dailyProgressDate = this.todayDateStr || new Date().toISOString().slice(0, 10);
        }
        if (!this.dailyProgressExportFrom || this.dailyProgressExportFrom.startsWith('2026-09')) {
            this.setDailyProgressExportRange('current_month');
        }

        const localData = (async () => {
            let stored = null;
            try {
                if (typeof BillingStorage !== 'undefined' && typeof BillingStorage.getItemAsync === 'function') {
                    stored = await BillingStorage.getItemAsync('billing_daily_progress');
                    if (typeof stored === 'string') {
                        stored = JSON.parse(stored);
                    }
                }
            } catch (e) {
                console.warn('[DailyProgress] Storage load error:', e);
            }
            return stored;
        })();

        // Fetch latest cloud data to merge any reports/contractors entered via standalone link
        const cloudData = (async () => {
            if (options.cloudDataPromise) return options.cloudDataPromise;
            try {
                if (typeof fetch === 'function') {
                    const cRes = await fetch('/api/daily-progress/data');
                    if (cRes.ok) {
                        const cData = await cRes.json();
                        if (cData && cData.success && cData.data) return cData.data;
                    }
                }
            } catch (_) { }
            return null;
        })();
        let [stored, latest] = await Promise.all([localData, cloudData]);
        const cloudLoaded = !!latest;
        if (latest) {
            stored = this.mergeDailyProgressData(stored, latest);
            stored.reports = latest.reports || [];
        }

        // Initialize with default seed data if no saved reports exist
        const seed = window.DailyProgressSeed || { contractor: {}, items: [], records: [] };
        if (!cloudLoaded && (!stored || !stored.reports || stored.reports.length === 0)) {
            const seedContractor = seed.contractor || {
                id: 'mangesh-sonwane',
                name: 'MANGESH SONWANE',
                project: 'Gadchiroli (T-10)',
                feeder: 'ANGARA',
                engineer: 'AMIT GOMASE'
            };

            const seedReports = (seed.records || []).map(r => ({
                contractorId: seedContractor.id,
                date: r.date,
                quantities: { ...(r.quantities || {}) },
                manpower: {
                    leader: Number(r.manpower && r.manpower.leader) || 0,
                    skilled: Number(r.manpower && r.manpower.skilled) || 0,
                    unskilled: Number(r.manpower && r.manpower.unskilled) || 0,
                    tractor: Number(r.manpower && r.manpower.tractor) || 0,
                    augur: Number(r.manpower && r.manpower.augur) || 0,
                    room: Number(r.manpower && r.manpower.room) || 0
                },
                remarks: r.remarks || '',
                version: 1
            }));

            this.dailyProgressData = {
                contractors: [seedContractor],
                reports: seedReports,
                issues: []
            };

            // Dual-merge contractors from Billing Pro's contractorsList
            this.syncDailyProgressContractorsList();
            await this.saveDailyProgressData();
        } else {
            this.dailyProgressData = stored;
            this.syncDailyProgressContractorsList();
        }

        // Synchronize active contractor with Billing Pro
        this.syncWithBillingProActiveContractor();

        // Load report for active date
        this.loadDailyProgressReportForDate(this.dailyProgressDate);

        // Auto-poll cloud data every 2m in background when viewing Daily Progress (avoids hammering UI/server every 15s)
        const timerFn = typeof setInterval === 'function' ? setInterval : (typeof window !== 'undefined' && typeof window.setInterval === 'function' ? window.setInterval : null);
        if (timerFn && typeof window !== 'undefined' && !window._dpAutoSyncTimer) {
            window._dpAutoSyncTimer = timerFn(() => {
                try {
                    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                        if (this.currentView === 'dailyProgress' && !this.dailyProgressDirty && !this.dailyProgressBusy) {
                            this.syncDailyProgressCloudData(true);
                        }
                    }
                } catch (_) { }
            }, 120000);
        }
    },

    syncDailyProgressContractorsList() {
        if (!this.dailyProgressData) return;
        if (!Array.isArray(this.dailyProgressData.contractors)) {
            this.dailyProgressData.contractors = [];
        }

        const sapStock = (typeof window !== 'undefined' && (window.ContractorSapStock || window.__customSapStock || window.DefaultContractorSapStock)) || null;
        if (sapStock && sapStock.byContractorNorm && Object.keys(sapStock.byContractorNorm).length > 0) {
            const defMap = new Map();
            if (Array.isArray(this.contractorsList)) {
                this.contractorsList.forEach(c => {
                    const n = this.normContractorId(c.id || c.name).replace(/eterprise/g, 'enterprise');
                    if (n && !defMap.has(n)) defMap.set(n, c);
                });
            }

            const seenNorms = new Set();
            const list = [];
            for (const [key, b] of Object.entries(sapStock.byContractorNorm)) {
                if (!b || !b.contractorName) continue;
                const name = String(b.contractorName).trim();
                const norm = this.normContractorId(name).replace(/eterprise/g, 'enterprise');
                if (!norm || seenNorms.has(norm)) continue;
                seenNorms.add(norm);
                const def = defMap.get(norm) || defMap.get(this.normContractorId(key).replace(/eterprise/g, 'enterprise'));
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

            // Also preserve any contractors with saved reports
            const existingReports = this.dailyProgressData.reports || [];
            const reportCids = new Set(existingReports.map(r => this.normContractorId(r.contractorId).replace(/eterprise/g, 'enterprise')));
            (this.dailyProgressData.contractors || []).forEach(c => {
                const norm = this.normContractorId(c.id || c.name).replace(/eterprise/g, 'enterprise');
                if (norm && reportCids.has(norm) && !seenNorms.has(norm)) {
                    seenNorms.add(norm);
                    list.push(c);
                }
            });

            this.dailyProgressData.contractors = list.sort((a, b) => a.name.localeCompare(b.name));
            return;
        }

        // Fallback only if no SAP stock is loaded at all
        const existingKeys = new Set(this.dailyProgressData.contractors.map(c => this.normContractorId(c.id || c.name)));
        if (Array.isArray(this.contractorsList)) {
            this.contractorsList.forEach(c => {
                const norm = this.normContractorId(c.id || c.name);
                if (norm && !existingKeys.has(norm)) {
                    existingKeys.add(norm);
                    this.dailyProgressData.contractors.push({
                        id: c.id,
                        name: c.name,
                        project: this.projectMeta && this.projectMeta.zone || 'Gadchiroli (T-10)',
                        feeder: c.feederName || 'ANGARA',
                        engineer: 'SUPERVISOR'
                    });
                }
            });
        }
    },

    normContractorId(id) {
        if (!id) return '';
        return String(id)
            .toLowerCase()
            .replace(/^m\/s\.?\s*/i, '')
            .replace(/[^a-z0-9]/g, '')
            .replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
    },

    syncWithBillingProActiveContractor() {
        if (!this.dailyProgressData || !this.dailyProgressData.contractors) return;
        const activeId = this.selectedContractorId;
        const activeName = this.selectedContractorName;

        let matched = null;
        if (activeId && activeId !== 'custom') {
            const rawId = this.normContractorId(activeId);
            matched = this.dailyProgressData.contractors.find(c => this.normContractorId(c.id) === rawId);
        }
        if (!matched && activeName) {
            const rawName = this.normContractorId(activeName);
            matched = this.dailyProgressData.contractors.find(c => this.normContractorId(c.name) === rawName);
        }

        const prevCid = this.dailyProgressContractorId;
        if (matched && matched.id !== prevCid && (this.dailyProgressDirty || this._dpPendingSave)) {
            this.showToast('Save the pending Daily Progress entry first.', 'Alert');
            return;
        }
        if (matched) {
            this.dailyProgressContractorId = matched.id;
        }

        // If contractor changed or quantities not loaded yet, immediately reload report for current date
        if (this.dailyProgressContractorId !== prevCid || !this.dailyProgressQuantities) {
            this.loadDailyProgressReportForDate(this.dailyProgressDate || new Date().toISOString().slice(0, 10));
        }
    },

    mergeDailyProgressData(local, cloud) {
        if (!cloud) return local;
        if (!local) return cloud;
        const res = { ...local };
        // Merge contractors
        const cMap = new Map();
        (local.contractors || []).forEach(c => cMap.set(this.normContractorId(c.name || c.id), c));
        (cloud.contractors || []).forEach(c => {
            const n = this.normContractorId(c.name || c.id);
            if (n && !cMap.has(n)) cMap.set(n, c);
        });
        res.contractors = Array.from(cMap.values());

        // Merge reports (prefer highest version or newest update)
        const rMap = new Map();
        (local.reports || []).forEach(r => rMap.set(this.dailyProgressReportKey(r), r));
        (cloud.reports || []).forEach(r => {
            const key = this.dailyProgressReportKey(r);
            const existing = rMap.get(key);
            if (!existing || (Number(r.version || 0) >= Number(existing.version || 0))) {
                rMap.set(key, r);
            }
        });
        res.reports = Array.from(rMap.values());

        // Merge issues
        const iMap = new Map();
        (local.issues || []).forEach(i => iMap.set(i.id || (i.contractorId + '|' + i.itemId + '|' + i.date), i));
        (cloud.issues || []).forEach(i => {
            const key = i.id || (i.contractorId + '|' + i.itemId + '|' + i.date);
            if (!iMap.has(key)) iMap.set(key, i);
        });
        res.issues = Array.from(iMap.values());
        return res;
    },

    async saveDailyProgressData(syncCloud = true) {
        if (!this.dailyProgressData) return false;
        if (typeof BillingStorage !== 'undefined' && typeof BillingStorage.setItem === 'function') {
            const result = await BillingStorage.setItem('billing_daily_progress', this.dailyProgressData);
            if (result && result.saved === false) throw new Error('Device storage failed. Changes have not been saved.');
        } else if (typeof localStorage !== 'undefined') {
            localStorage.setItem('billing_daily_progress', JSON.stringify(this.dailyProgressData));
        } else {
            throw new Error('Device storage unavailable');
        }

        // Automatic background cloud sync so standalone shared links reflect latest changes
        try {
            if (syncCloud && typeof fetch === 'function') {
                const cloudSync = fetch('/api/daily-progress/data', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(this.dailyProgressData)
                }).catch(e => console.info('[DailyProgress] Cloud auto-sync notice:', e.message));
                await cloudSync;
            }
        } catch (_) { }

        return true;
    },

    async syncDailyProgressCloudData(silent = false) {
        if (!silent && typeof this.startTaskProgress === 'function') {
            this.startTaskProgress('Syncing Cloud Data', 'Fetching latest entries...', 25);
        }
        try {
            if (typeof fetch === 'function') {
                const cRes = await fetch('/api/daily-progress/data?t=' + Date.now());
                if (cRes.ok) {
                    if (!silent && typeof this.updateTaskProgress === 'function') this.updateTaskProgress(70, 'Merging & saving locally...');
                    const cData = await cRes.json();
                    if (cData && cData.success && cData.data) {
                        this.dailyProgressData = this.mergeDailyProgressData(this.dailyProgressData, cData.data);
                        if (typeof BillingStorage !== 'undefined' && typeof BillingStorage.setItem === 'function') {
                            await BillingStorage.setItem('billing_daily_progress', this.dailyProgressData);
                        }
                        this.loadDailyProgressReportForDate(this.dailyProgressDate);
                        if (!silent && typeof this.showToast === 'function') {
                            this.showToast('Daily Progress data synced with the cloud. ✅', 'success');
                        }
                        return true;
                    }
                }
            }
        } catch (e) {
            if (!silent && typeof this.showToast === 'function') {
                this.showToast('Sync warning: ' + (e.message || 'Network issue'), 'warning');
            }
        } finally {
            if (!silent && typeof this.finishTaskProgress === 'function') this.finishTaskProgress();
        }
        return false;
    },

    // ─── DAILY PROGRESS NAVIGATION & STATE ────────────────────────────────────

    toggleDailyProgressContractorDropdown() {
        this.dailyProgressContractorDropdownOpen = !this.dailyProgressContractorDropdownOpen;
        if (this.dailyProgressContractorDropdownOpen) {
            this.dailyProgressContractorSearch = '';
            if (typeof this.$nextTick === 'function') {
                this.$nextTick(() => {
                    if (this.$refs.dpContractorSearchInput) {
                        this.$refs.dpContractorSearchInput.focus();
                    }
                });
            }
        }
    },

    closeDailyProgressContractorDropdown() {
        this.dailyProgressContractorDropdownOpen = false;
        this.dailyProgressContractorSearch = '';
    },

    selectDailyProgressContractor(cid) {
        this.dailyProgressContractorSearch = '';
        this.closeDailyProgressContractorDropdown();
        this.onDailyProgressContractorChange(cid);
    },

    onDailyProgressContractorChange(cid) {
        if (this._dpPendingSave) { this.explainPendingDailyProgressSave(); return; }
        const hasConfirm = typeof confirm === 'function' ? confirm : (typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm : null);
        if (this.dailyProgressDirty && hasConfirm && !hasConfirm('Discard unsaved changes and select another contractor?')) {
            return;
        }
        this.dailyProgressContractorId = cid;

        // Also sync Billing Pro header if matching contractor exists
        const norm = this.normContractorId(cid);
        const firm = (this.contractorsList || []).find(c => this.normContractorId(c.id) === norm || this.normContractorId(c.name) === norm);
        if (firm) {
            this.selectedContractorId = firm.id;
            this.selectedContractorName = firm.name;
        }

        this.loadDailyProgressReportForDate(this.dailyProgressDate);
    },

    onDailyProgressDateChange(newDate) {
        if (this._dpPendingSave) { this.explainPendingDailyProgressSave(); return; }
        if (!newDate) return;
        if (this.dailyProgressDirty && !confirm('Discard unsaved changes and select another date?')) {
            return;
        }
        if (!this.dailyProgressLocationId) {
            this.dailyProgressLocationId = (this.dailyProgressLocations && this.dailyProgressLocations.length === 1) ? this.dailyProgressLocations[0].id : 'legacy';
        }
        this.dailyProgressDate = newDate;
        this.loadDailyProgressReportForDate(newDate);
    },

    navigateDailyProgressDay(delta) {
        if (this._dpPendingSave) { this.explainPendingDailyProgressSave(); return; }
        if (this.dailyProgressDirty && !confirm('Aapke paas unsaved badlav hain. Badlav chhod kar aage badhein?')) {
            return;
        }
        if (!this.dailyProgressLocationId) {
            this.dailyProgressLocationId = (this.dailyProgressLocations && this.dailyProgressLocations.length === 1) ? this.dailyProgressLocations[0].id : 'legacy';
        }
        const cur = new Date(this.dailyProgressDate || new Date());
        cur.setDate(cur.getDate() + delta);
        const ymd = cur.toISOString().slice(0, 10);
        this.dailyProgressDate = ymd;
        this.loadDailyProgressReportForDate(ymd);
    },

    normalizeDailyProgressDate(d) {
        if (!d) return '';
        const str = String(d).trim();
        const m = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
        if (m) {
            return `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
        }
        return str;
    },

    syncCurrentDailyProgressDraft() {
        if (this.dailyProgressLocationId !== undefined && !this.dailyProgressLocationId) return null;
        if (!this.dailyProgressData) this.dailyProgressData = { contractors: [], reports: [], issues: [] };
        if (!Array.isArray(this.dailyProgressData.reports)) this.dailyProgressData.reports = [];

        const cid = this.dailyProgressContractorId;
        const dt = this.normalizeDailyProgressDate(this.dailyProgressDate);
        if (!cid || !dt) return null;

        const cleanQ = {};
        for (const [k, v] of Object.entries(this.dailyProgressQuantities || {})) {
            const num = Number(v);
            if (num > 0) {
                cleanQ[k] = Math.round(num * 1000) / 1000;
            }
        }

        const cleanMan = {
            leader: Math.max(0, Math.round(Number(this.dailyProgressManpower && this.dailyProgressManpower.leader || 0))),
            skilled: Math.max(0, Math.round(Number(this.dailyProgressManpower && this.dailyProgressManpower.skilled || 0))),
            unskilled: Math.max(0, Math.round(Number(this.dailyProgressManpower && this.dailyProgressManpower.unskilled || 0))),
            tractor: Math.max(0, Math.round(Number(this.dailyProgressManpower && this.dailyProgressManpower.tractor || 0) * 100) / 100),
            augur: Math.max(0, Math.round(Number(this.dailyProgressManpower && this.dailyProgressManpower.augur || 0) * 100) / 100),
            room: Math.max(0, Math.round(Number(this.dailyProgressManpower && this.dailyProgressManpower.room || 0) * 100) / 100)
        };

        const cleanWork = {};
        for (const [k, item] of Object.entries(this.dailyProgressWorkItems || {})) {
            if (!item || typeof item !== 'object') continue;
            const num = Number(item.qty);
            if (num > 0) {
                cleanWork[k] = {
                    name: String(item.name || k).trim().slice(0, 120),
                    unit: String(item.unit || 'No').trim().slice(0, 20),
                    qty: Math.round(num * 1000) / 1000
                };
            }
        }

        const reports = this.dailyProgressData.reports;
        const normC = this.normContractorId(cid);

        const existingIdx = reports.findIndex(r => {
            const rNormC = this.normContractorId(r.contractorId);
            const rNormD = this.normalizeDailyProgressDate(r.date);
            return (r.contractorId === cid || rNormC === normC) && (r.date === dt || rNormD === dt) && this.dailyProgressLocationKey(r.locationId) === this.dailyProgressLocationKey(this.dailyProgressLocationId);
        });

        const currentVer = Math.max(1, Number(this.dailyProgressVersion || 0));
        const reportPayload = {
            contractorId: cid,
            date: dt,
            locationId: this.dailyProgressLocationKey(this.dailyProgressLocationId),
            locationName: this.dailyProgressLocationName(),
            quantities: cleanQ,
            manpower: cleanMan,
            workItems: cleanWork,
            remarks: String(this.dailyProgressRemarks || '').trim(),
            version: existingIdx >= 0 ? Math.max(currentVer, Number(reports[existingIdx].version || 0) + 1) : currentVer,
            updatedAt: new Date().toISOString()
        };

        if (existingIdx >= 0) {
            reports[existingIdx] = reportPayload;
        } else {
            reports.push(reportPayload);
        }
        this.dailyProgressVersion = reportPayload.version;
        return reportPayload;
    },

    debouncedSaveDailyProgressData() {
        if (typeof setTimeout !== 'function') return;
        if (this._dpSaveTimer) clearTimeout(this._dpSaveTimer);
        this._dpSaveTimer = setTimeout(async () => {
            try {
                this.syncCurrentDailyProgressDraft();
                await this.saveDailyProgressData();
            } catch (e) {
                console.info('[DailyProgress] Debounced auto-save notice:', e.message);
            }
        }, 500);
    },

    loadDailyProgressReportForDate(date) {
        const cid = this.dailyProgressContractorId;
        const normD = this.normalizeDailyProgressDate(date);
        const normC = this.normContractorId(cid);
        const reports = (this.dailyProgressData && this.dailyProgressData.reports) || [];
        const matchingReps = reports.filter(rep => {
            const repNormC = this.normContractorId(rep.contractorId);
            const repNormD = this.normalizeDailyProgressDate(rep.date);
            return (rep.contractorId === cid || repNormC === normC) && (rep.date === date || repNormD === normD) && this.dailyProgressLocationKey(rep.locationId) === this.dailyProgressLocationKey(this.dailyProgressLocationId);
        });

        matchingReps.sort((a, b) => {
            return Number(b.version || 0) - Number(a.version || 0) ||
                (Date.parse(b.savedAt || b.updatedAt || '') || 0) - (Date.parse(a.savedAt || a.updatedAt || '') || 0);
        });

        const r = matchingReps[0];

        if (r) {
            this.dailyProgressQuantities = { ...(r.quantities || {}) };
            this.dailyProgressManpower = {
                leader: Number(r.manpower && r.manpower.leader) || 0,
                skilled: Number(r.manpower && r.manpower.skilled) || 0,
                unskilled: Number(r.manpower && r.manpower.unskilled) || 0,
                tractor: Number(r.manpower && r.manpower.tractor) || 0,
                augur: Number(r.manpower && r.manpower.augur) || 0,
                room: Number(r.manpower && r.manpower.room) || 0
            };
            this.dailyProgressWorkItems = (r.workItems && typeof r.workItems === 'object') ? JSON.parse(JSON.stringify(r.workItems)) : {};
            this.dailyProgressRemarks = r.remarks || '';
            this.dailyProgressVersion = r.version || 1;
            this.dailyProgressLocked = r.state !== 'open';
        } else {
            this.dailyProgressQuantities = {};
            this.dailyProgressWorkItems = {};
            this.dailyProgressManpower = {
                leader: 0,
                skilled: 0,
                unskilled: 0,
                tractor: 0,
                augur: 0,
                room: 0
            };
            this.dailyProgressRemarks = '';
            this.dailyProgressVersion = 0;
            this.dailyProgressLocked = false;
        }
        this.dailyProgressDirty = false;
    },

    onDailyProgressQuantityChange(itemId, val) {
        const num = val === '' ? 0 : Number(val);
        if (isNaN(num) || num < 0) return;
        // Vue 3 compatible reactive assignment (avoids non-existent this.$set)
        const qMap = { ...(this.dailyProgressQuantities || {}) };
        const material = this.dailyProgressSeedItems?.find(item => String(item.id) === String(itemId));
        for (const id of material?.quantityIds || []) delete qMap[id];
        if (num > 0) {
            qMap[itemId] = num;
        } else {
            delete qMap[itemId];
        }
        this.dailyProgressQuantities = qMap;
        this.dailyProgressDirty = true;
        this.syncCurrentDailyProgressDraft();
        this.debouncedSaveDailyProgressData();
    },

    onDailyProgressManpowerChange(key, val) {
        const num = val === '' ? 0 : Math.max(0, Number(val) || 0);
        // Vue 3 compatible reactive assignment (avoids non-existent this.$set)
        const mMap = { ...(this.dailyProgressManpower || {}) };
        mMap[key] = num;
        this.dailyProgressManpower = mMap;
        this.dailyProgressDirty = true;
        this.syncCurrentDailyProgressDraft();
        this.debouncedSaveDailyProgressData();
    },

    getDailyProgressDefaultWorkCatalog() {
        return [
            { key: 'pole_pit_digging', name: 'Pole Pit Digging', unit: 'No' },
            { key: 'stay_pit_digging', name: 'Stay Pit Digging', unit: 'No' },
            { key: 'pole_shifting', name: 'Pole Shifting', unit: 'No' },
            { key: 'pole_loading', name: 'Pole Loading', unit: 'No' },
            { key: 'pole_unloading', name: 'Pole Unloading', unit: 'No' },
            { key: 'pole_erection', name: 'Pole Erection (Manual)', unit: 'No' },
            { key: 'new_dtc_charged', name: 'New DTC Charged', unit: 'No' },
            { key: 'existing_dtc_charged', name: 'Existing DTC Charged', unit: 'No' },
            { key: 'spcp_jumper', name: 'SPCP / LT Jumper', unit: 'No' },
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

    getDailyProgressWorkCatalog() {
        const list = [...this.getDailyProgressDefaultWorkCatalog()];
        const seen = new Set(list.map(x => x.key));
        let storedCustom = [];
        try {
            storedCustom = JSON.parse(localStorage.getItem('dp_custom_work_catalog') || '[]');
        } catch (_) { storedCustom = []; }
        const addItem = (key, name, unit) => {
            if (!key || seen.has(key)) return;
            seen.add(key);
            list.push({ key, name: name || key, unit: unit || 'No' });
        };
        (Array.isArray(storedCustom) ? storedCustom : []).forEach(c => addItem(c.key, c.name, c.unit));
        (Array.isArray(this.dailyProgressCustomWorkCatalog) ? this.dailyProgressCustomWorkCatalog : []).forEach(c => addItem(c.key, c.name, c.unit));
        for (const [k, v] of Object.entries(this.dailyProgressWorkItems || {})) {
            if (v && typeof v === 'object') addItem(k, v.name, v.unit);
        }
        const reports = (this.dailyProgressData && this.dailyProgressData.reports) || [];
        for (const rep of reports) {
            if (rep && rep.workItems && typeof rep.workItems === 'object') {
                for (const [k, v] of Object.entries(rep.workItems)) {
                    if (v && typeof v === 'object') addItem(k, v.name, v.unit);
                }
            }
        }
        return list;
    },

    getDailyProgressFilteredWorkCatalog() {
        const all = this.getDailyProgressWorkCatalog();
        const q = String(this.dailyProgressWorkSearch || '').trim().toLowerCase();
        if (!q) return all;
        return all.filter(it => it.name.toLowerCase().includes(q) || it.unit.toLowerCase().includes(q));
    },

    getDailyProgressWorkQty(key) {
        const entry = this.dailyProgressWorkItems && this.dailyProgressWorkItems[key];
        return entry ? (Number(entry.qty) || 0) : 0;
    },

    onDailyProgressWorkChange(item, val) {
        if (!item || !item.key) return;
        const num = val === '' ? 0 : Number(val);
        if (isNaN(num) || num < 0) return;
        const map = { ...(this.dailyProgressWorkItems || {}) };
        if (num > 0) {
            map[item.key] = { name: item.name, unit: item.unit, qty: Math.round(num * 1000) / 1000 };
        } else {
            delete map[item.key];
        }
        this.dailyProgressWorkItems = map;
        this.dailyProgressDirty = true;
        this.syncCurrentDailyProgressDraft();
        this.debouncedSaveDailyProgressData();
    },

    addCustomDailyProgressWork() {
        const name = (typeof prompt === 'function') ? prompt('Naye kaam ka naam likhein (jaise: Stay Concrete, Guarding Work):') : '';
        if (!name || !String(name).trim()) return;
        const unitRaw = (typeof prompt === 'function') ? prompt('Unit likhein (No, Pole, M, KM, Span, Location):', 'No') : 'No';
        if (unitRaw === null) return;
        const cleanName = String(name).trim().slice(0, 120);
        const cleanUnit = String(unitRaw || 'No').trim().slice(0, 20) || 'No';
        const key = 'custom_' + cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50);
        const item = { key, name: cleanName, unit: cleanUnit };
        const next = [...(Array.isArray(this.dailyProgressCustomWorkCatalog) ? this.dailyProgressCustomWorkCatalog : []), item];
        this.dailyProgressCustomWorkCatalog = next;
        try {
            const existing = JSON.parse(localStorage.getItem('dp_custom_work_catalog') || '[]');
            const merged = [...(Array.isArray(existing) ? existing.filter(x => x && x.key !== key) : []), item];
            localStorage.setItem('dp_custom_work_catalog', JSON.stringify(merged));
        } catch (_) {}
        this.showToast(`Added "${cleanName}" (${cleanUnit})`, 'Check');
    },

    getDailyProgressConcreteDefaultConfig() {
        return {
            enabled: true,
            poleConcreteVol: 0.35,
            muffingConcreteVol: 0.048,
            stayConcreteVol: 0.125,
            cementBagsPerCmt: 6.3,
            sandCmtPerCmt: 0.44,
            aggCmtPerCmt: 0.88
        };
    },

    getDailyProgressConcreteRatioConfig() {
        const def = this.getDailyProgressConcreteDefaultConfig();
        if (this.dailyProgressConcreteConfig && typeof this.dailyProgressConcreteConfig === 'object') {
            return { ...def, ...this.dailyProgressConcreteConfig };
        }
        try {
            const saved = JSON.parse(localStorage.getItem('dp_concrete_ratio_config') || 'null');
            if (saved && typeof saved === 'object') {
                const merged = { ...def, ...saved };
                this.dailyProgressConcreteConfig = merged;
                return merged;
            }
        } catch (_) {}
        return def;
    },

    saveDailyProgressConcreteRatioConfig(nextCfg) {
        const def = this.getDailyProgressConcreteDefaultConfig();
        const raw = nextCfg || this.dailyProgressConcreteConfig || def;
        const clean = {
            enabled: raw.enabled !== false,
            poleConcreteVol: Math.max(0, Number(raw.poleConcreteVol) || 0),
            muffingConcreteVol: Math.max(0, Number(raw.muffingConcreteVol) || 0),
            stayConcreteVol: Math.max(0, Number(raw.stayConcreteVol) || 0),
            cementBagsPerCmt: Math.max(0, Number(raw.cementBagsPerCmt) || 0),
            sandCmtPerCmt: Math.max(0, Number(raw.sandCmtPerCmt) || 0),
            aggCmtPerCmt: Math.max(0, Number(raw.aggCmtPerCmt) || 0)
        };
        this.dailyProgressConcreteConfig = clean;
        try { localStorage.setItem('dp_concrete_ratio_config', JSON.stringify(clean)); } catch (_) {}
        const memo = _getDpMemo(this);
        memo.totals = null;
        memo.preview = null;
    },

    openDailyProgressConcreteRatioModal() {
        this.dailyProgressConcreteConfig = { ...this.getDailyProgressConcreteRatioConfig() };
        this.dailyProgressConcreteModal = true;
    },

    resetDailyProgressConcreteRatioConfig() {
        this.saveDailyProgressConcreteRatioConfig(this.getDailyProgressConcreteDefaultConfig());
        if (typeof this.showToast === 'function') this.showToast('M15 (1:2:4) Concrete Ratio reset to default.', 'Check');
    },

    getDailyProgressAutoConcreteMap(rep, items, asOf) {
        const out = new Map();
        const cfg = this.getDailyProgressConcreteRatioConfig();
        if (!cfg.enabled || !rep || !rep.workItems || !Array.isArray(items) || !items.length) return out;
        const wi = rep.workItems;
        const poleQty = Number(wi.pole_erection && wi.pole_erection.qty) || 0;
        const muffQty = Number(wi.muffing && wi.muffing.qty) || 0;
        const stayQty = Number(wi.stay_pit_digging && wi.stay_pit_digging.qty) || 0;
        const totalVol = (poleQty * cfg.poleConcreteVol) + (muffQty * cfg.muffingConcreteVol) + (stayQty * cfg.stayConcreteVol);
        if (!(totalVol > 0)) return out;

        const round3 = v => Math.round(v * 1000) / 1000;
        const cementBags = round3(totalVol * cfg.cementBagsPerCmt);
        const sandCmt = round3(totalVol * cfg.sandCmtPerCmt);
        const aggCmt = round3(totalVol * cfg.aggCmtPerCmt);

        const hasIssued = it => {
            if (!it || it.savedUnitConflict || typeof this.getDailyProgressItemStock !== 'function') return false;
            const st = this.getDailyProgressItemStock(it, asOf);
            return !!(st && st.totalIssued > 0);
        };
        const pickBest = (list, preferRe) => {
            if (!list.length) return null;
            return list.find(it => preferRe && preferRe.test(String(it.name || '')) && hasIssued(it))
                || list.find(it => hasIssued(it))
                || list.find(it => preferRe && preferRe.test(String(it.name || '')))
                || list[0];
        };

        const cementItem = pickBest(items.filter(it => /CEMENT/i.test(String(it.name || ''))), /OPC\s*53/i);
        const sandItem = pickBest(items.filter(it => /\bSAND\b/i.test(String(it.name || ''))), /M\s*SAND/i);
        const agg20 = pickBest(items.filter(it => /AGGREGATE\s*20\s*MM/i.test(String(it.name || ''))));
        const agg40 = pickBest(items.filter(it => /AGGREGATE\s*40\s*MM/i.test(String(it.name || ''))));
        const aggAny = pickBest(items.filter(it => /AGGREGATE/i.test(String(it.name || ''))));

        if (cementItem && cementBags > 0) out.set(String(cementItem.id), cementBags);
        if (sandItem && sandCmt > 0) out.set(String(sandItem.id), sandCmt);
        if (aggCmt > 0) {
            const has20 = agg20 && hasIssued(agg20);
            const has40 = agg40 && hasIssued(agg40);
            if (has20 && has40) {
                const half = round3(aggCmt / 2);
                const rem = round3(aggCmt - half);
                out.set(String(agg20.id), half);
                out.set(String(agg40.id), rem);
            } else if (has20 || (agg20 && !has40)) {
                out.set(String(agg20.id), aggCmt);
            } else if (agg40) {
                out.set(String(agg40.id), aggCmt);
            } else if (aggAny) {
                out.set(String(aggAny.id), aggCmt);
            }
        }
        return out;
    },

    getDailyProgressExportWorkDayQty(day, key) {
        const rep = this.getDailyProgressDayReport(day);
        const entry = rep && rep.workItems && rep.workItems[key];
        return entry ? (Number(entry.qty) || 0) : 0;
    },

    getDailyProgressExportWorkRows() {
        const days = this.getDailyProgressExportDays();
        const catalog = [...this.getDailyProgressWorkCatalog()];
        const seen = new Set(catalog.map(i => i.key));
        for (const d of days) {
            const rep = this.getDailyProgressDayReport(d);
            const wi = rep && rep.workItems;
            if (!wi || typeof wi !== 'object') continue;
            for (const [key, entry] of Object.entries(wi)) {
                if (!seen.has(key) && entry && entry.name && (Number(entry.qty) || 0) > 0) {
                    seen.add(key);
                    catalog.push({ key, name: entry.name, unit: entry.unit || 'No' });
                }
            }
        }
        return catalog.filter(item => days.some(d => this.getDailyProgressExportWorkDayQty(d, item.key) > 0));
    },

    async saveDailyProgressReport() {
        if (!this.dailyProgressContractorId) {
            this.showToast('Please select a contractor first.', 'Alert');
            return;
        }
        if (!this.dailyProgressDate) {
            this.showToast('Please select a valid work date.', 'Alert');
            return;
        }

        if (this._dpSaveTimer) {
            clearTimeout(this._dpSaveTimer);
            this._dpSaveTimer = null;
        }
        const previousVersion = this.dailyProgressVersion;
        const previousReports = [...(this.dailyProgressData && this.dailyProgressData.reports || [])];
        this.dailyProgressBusy = true;
        try {
            const dt = this.normalizeDailyProgressDate(this.dailyProgressDate);
            const reportPayload = this.syncCurrentDailyProgressDraft();
            if (!reportPayload) {
                this.showToast('Select a feeder or location first.', 'Alert');
                return;
            }
            await this.saveDailyProgressData();
            this.dailyProgressDirty = false;
            this.dailyProgressVersion = reportPayload.version;
            this.showToast(`Daily Progress Saved! (${this.formatDisplayDate(dt)})`, 'Check');
        } catch (e) {
            this.dailyProgressVersion = previousVersion;
            this.dailyProgressData.reports = previousReports;
            this.dailyProgressDirty = true;
            console.error('[DailyProgress] Save failed:', e);
            this.showToast('Failed to save daily progress: ' + (e.message || e), 'Alert');
        } finally {
            this.dailyProgressBusy = false;
            if (typeof this.finishTaskProgress === 'function') this.finishTaskProgress();
        }
    },

    // ─── STOCK & CONSUMPTION LINKING ──────────────────────────────────────────

    /**
     * Calculates SAP stock issued, manual issues, consumption to-date, and available balance
     * for any item in the daily progress register.
     */
    getDailyProgressItemStock(item, asOfDate) {
        if (!item) return { sapIssued: 0, manualIssued: 0, totalIssued: 0, totalConsumed: 0, balance: 0, status: 'none' };

        const cid = this.dailyProgressContractorId;
        if (!cid) return { sapIssued: 0, manualIssued: 0, totalIssued: 0, totalConsumed: 0, balance: 0, status: 'awaiting_stock' };
        const curDate = asOfDate || this.dailyProgressDate || new Date().toISOString().slice(0, 10);
        const code = String(item.code || '').trim();

        const issues = (this.dailyProgressData && this.dailyProgressData.issues) || [];
        const reports = (this.dailyProgressData && this.dailyProgressData.reports) || [];
        const sapRoot = (typeof window !== 'undefined' && (window.ContractorSapStock || window.__customSapStock || window.DefaultContractorSapStock)) || null;

        // Memoize contractor-level SAP, manual issue, and consumed maps across all 415+ item rows (O(1) per item)
        const memo = this._dpStockMemo;
        const epoch = this._dpDataEpoch || 0;
        const ver = this.dailyProgressVersion || 0;
        const hasCustom = !!this.hasCustomStock;
        const recoRev = this.recoRevision || 0;
        if (!memo || memo.cid !== cid || memo.curDate !== curDate || memo.sapRoot !== sapRoot ||
            memo.hasCustom !== hasCustom || memo.recoRev !== recoRev ||
            memo.issues !== issues || memo.issuesLen !== issues.length ||
            memo.reports !== reports || memo.reportsLen !== reports.length ||
            memo.epoch !== epoch || memo.ver !== ver) {
            const contractorSap = (typeof this.getContractorSapIssues === 'function')
                ? this.getContractorSapIssues.call(new Proxy(this, {
                    get(target, key) {
                        if (key === 'stockAsOnDate') return curDate;
                        if (key === 'selectedContractorId') return cid;
                        const team = (target.dailyProgressData?.contractors || []).find(c => c.id === cid);
                        if (key === 'selectedContractorName') return team?.name || '';
                        if (key === 'invoiceData' || key === 'projectMeta') return { ...(target[key] || {}), workOrderNo: '', contractorName: team?.name || '' };
                        return Reflect.get(target, key);
                    },
                    set(target, key, value) { if (String(key).startsWith('_memoContractorSap')) return true; return Reflect.set(target, key, value); }
                })) : null;
            const manualIssuedMap = new Map();
            for (let i = 0; i < issues.length; i++) {
                const iss = issues[i];
                if (iss && iss.contractorId === cid && (!iss.date || iss.date <= curDate)) {
                    const key = String(iss.itemId);
                    manualIssuedMap.set(key, (manualIssuedMap.get(key) || 0) + (Number(iss.quantity) || 0));
                }
            }
            const consumedMap = new Map();
            const normFn = str => String(str || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
            const targetNorm = normFn(cid);
            for (let i = 0; i < reports.length; i++) {
                const r = reports[i];
                if (!r || r.deleted) continue;
                if (r.contractorId !== cid && normFn(r.contractorId) !== targetNorm) continue;
                const rDate = typeof this.normalizeDailyProgressDate === 'function' ? this.normalizeDailyProgressDate(r.date) : String(r.date || '').slice(0, 10);
                if (rDate && rDate <= curDate && r.quantities) {
                    const qObj = r.quantities;
                    for (const k in qObj) {
                        if (Object.prototype.hasOwnProperty.call(qObj, k)) {
                            const v = Number(qObj[k]) || 0;
                            if (v) consumedMap.set(k, (consumedMap.get(k) || 0) + v);
                        }
                    }
                }
            }
            this._dpStockMemo = {
                cid, curDate, sapRoot, contractorSap,
                hasCustom, recoRev,
                issues, issuesLen: issues.length,
                reports, reportsLen: reports.length,
                epoch, ver,
                manualIssuedMap, consumedMap
            };
        }

        const { contractorSap, manualIssuedMap, consumedMap } = this._dpStockMemo;

        // 1. SAP Stock Issued to Active Contractor strictly filtered up to curDate (Work Date)
        let sapIssued = 0;
        if (contractorSap && contractorSap.materials && code && contractorSap.materials[code]) {
            const m = contractorSap.materials[code];
            if (Array.isArray(m.txns) && m.txns.length > 0) {
                let mGross = 0;
                let mMrn = 0;
                for (const [dt, g, mrn] of m.txns) {
                    if (dt && dt <= curDate) {
                        mGross += Number(g || 0);
                        mMrn += Number(mrn || 0);
                    }
                }
                sapIssued = Math.round((mGross - mMrn) * 1000) / 1000;
            } else if (m.daily && typeof m.daily === 'object') {
                let mGross = 0;
                let mMrn = 0;
                for (const [dt, arr] of Object.entries(m.daily)) {
                    if (dt && dt <= curDate) {
                        mGross += Number((arr && arr[0]) || 0);
                        mMrn += Number((arr && arr[1]) || 0);
                    }
                }
                sapIssued = Math.round((mGross - mMrn) * 1000) / 1000;
            } else {
                sapIssued = Number(m.netIssue !== undefined ? m.netIssue : (m.issuedQty || 0));
            }
        }

        // 2. Manual stock issues recorded in Daily Progress
        const manualIssued = this.getDailyProgressMaterialQuantity(item, Object.fromEntries(manualIssuedMap));

        const totalIssued = Math.round((sapIssued + manualIssued) * 1000) / 1000;

        // 3. Material consumed across saved daily reports up to curDate
        const totalConsumed = this.getDailyProgressMaterialQuantity(item, Object.fromEntries(consumedMap));

        const balance = Math.round((totalIssued - totalConsumed) * 1000) / 1000;

        let status = 'none';
        if (totalIssued > 0) {
            if (balance > 0) status = 'in_stock';
            else if (balance === 0) status = 'zero';
            else status = 'overconsumed';
        } else if (totalConsumed > 0) {
            status = 'untracked_consumption';
        } else {
            status = 'awaiting_stock';
        }

        return {
            sapIssued,
            manualIssued,
            totalIssued,
            totalConsumed: Math.round(totalConsumed * 1000) / 1000,
            balance,
            status
        };
    },

    // ─── ISSUE TRANSACTIONS & CONTRACTOR MANAGEMENT ───────────────────────────

    async addDailyProgressIssue() {
        const iss = this.dailyProgressNewIssue;
        if (!iss.itemId || !iss.quantity || Number(iss.quantity) <= 0) {
            this.showToast('Please enter a valid material and positive quantity.', 'Alert');
            return;
        }

        const cid = this.dailyProgressContractorId;
        const newRecord = {
            id: 'iss_' + Date.now(),
            contractorId: cid,
            date: iss.date || this.dailyProgressDate || this.todayDateStr,
            itemId: String(iss.itemId),
            quantity: Math.round(Number(iss.quantity) * 1000) / 1000,
            reference: String(iss.reference || '').trim()
        };

        if (!this.dailyProgressData.issues) this.dailyProgressData.issues = [];
        this.dailyProgressData.issues.push(newRecord);
        await this.saveDailyProgressData();

        this.dailyProgressNewIssue = {
            date: this.dailyProgressDate || this.todayDateStr,
            itemId: '15',
            quantity: '',
            reference: ''
        };
        this.dailyProgressModal = '';
        this.showToast('Material issue recorded successfully!', 'Check');
    },

    async addDailyProgressContractor() {
        const c = this.dailyProgressNewContractor;
        if (!c.name || !c.name.trim()) {
            this.showToast('Please enter contractor name.', 'Alert');
            return;
        }

        const cleanName = c.name.trim();
        const id = this.normContractorId(cleanName);
        const existing = this.dailyProgressData.contractors.find(x => this.normContractorId(x.id) === id);
        if (existing) {
            this.showToast('Contractor with this name already exists.', 'Alert');
            this.dailyProgressContractorId = existing.id;
            this.dailyProgressModal = '';
            return;
        }

        const newC = {
            id,
            name: cleanName,
            project: c.project || 'Gadchiroli (T-10)',
            feeder: c.feeder || 'ANGARA',
            engineer: c.engineer || 'SUPERVISOR'
        };

        this.dailyProgressData.contractors.push(newC);

        // Also add to Billing Pro contractorsList
        if (Array.isArray(this.contractorsList) && !this.contractorsList.some(k => this.normContractorId(k.id) === id)) {
            this.contractorsList.push({
                id,
                name: cleanName,
                workOrderNo: '',
                feederName: newC.feeder
            });
        }

        await this.saveDailyProgressData();
        this.dailyProgressContractorId = id;
        this.dailyProgressNewContractor = { name: '', project: 'Gadchiroli (T-10)', feeder: '', engineer: '' };
        this.dailyProgressModal = '';
        this.showToast(`Contractor "${cleanName}" added successfully!`, 'Check');
    },

    // ─── EXCEL REPORT EXPORT ──────────────────────────────────────────────────

    getDailyProgressExportMaterials(items, asOf, stockMaterials) {
        const groups = new Map();
        const unitKey = value => String(value || '').trim().toUpperCase()
            .replace(/^(NOS?|EA|EACH)$/, 'NO').replace(/^(MTR|METERS?|METRES?)$/, 'M');
        const scales = { M: ['length', 1], KM: ['length', 1000], KG: ['mass', 1], MT: ['mass', 1000] };
        if (!stockMaterials && items.length && typeof this.getDailyProgressItemStock === 'function') {
            this.getDailyProgressItemStock(items[0], asOf);
            if (this._dpStockMemo?.cid === this.dailyProgressContractorId) stockMaterials = this._dpStockMemo.contractorSap?.materials;
        }
        if (stockMaterials) {
            // The contractor stock is the catalog. Seed rows only identify old saved IDs.
            items = Object.entries(stockMaterials).flatMap(([code, mat], index) => {
                const hasQty = ['grossIssue', 'netIssue', 'issuedQty'].some(key => mat[key] !== undefined);
                if (hasQty && !(Number(mat.grossIssue || mat.issuedQty) > 0 || Number(mat.netIssue) !== 0 && Number.isFinite(Number(mat.netIssue)))) return [];
                const matches = items.filter(item => String(item.code || '').trim() === code);
                return matches.length ? matches : [{ id: 'sap_' + code, code, name: mat.desc, unit: mat.uom, row: 15 + index, custom: true }];
            });
        }
        for (const item of items) {
            if (typeof this.getDailyProgressItemStock === 'function') this.getDailyProgressItemStock(item, asOf);
            const code = String(item.code || '').trim();
            const stock = stockMaterials?.[code] || this.getDailyProgressExportMaterialMetadata?.(code) || (this._dpStockMemo?.cid === this.dailyProgressContractorId
                ? this._dpStockMemo?.contractorSap?.materials?.[code] : null);
            const unit = unitKey(item.unit);
            // Stock defines the output unit; retain per-ID factors for historical entries.
            const key = code ? code : 'id:' + item.id;
            let group = groups.get(key);
            if (!group) {
                group = { ...item, code, name: stock?.desc || item.name, unit: stock?.uom || stock?.unit || item.unit,
                    quantityIds: [], quantityFactors: {}, quantityUnits: {} };
                groups.set(key, group);
            }
            const outputUnit = unitKey(group.unit);
            const factor = unit === outputUnit ? 1 : scales[unit]?.[0] === scales[outputUnit]?.[0] && scales[unit]
                ? scales[unit][1] / scales[outputUnit][1] : null;
            // Prefer an ID already stored in the stock unit for future entry/editing.
            if (unit === outputUnit && unitKey(items.find(row => String(row.id) === String(group.id))?.unit) !== outputUnit) {
                group.id = item.id; group.row = item.row;
            }
            for (const id of item.quantityIds || [item.id]) {
                if (!group.quantityIds.includes(String(id))) group.quantityIds.push(String(id));
                group.quantityFactors[String(id)] = (item.quantityFactors?.[id] ?? 1) * (factor ?? 1);
                // Stock is the authoritative display/entry unit. Preserve the saved
                // number when an old label has no defined scale (for example SET/NO).
                group.quantityUnits[String(id)] = item.quantityUnits?.[id] || item.unit;
            }
        }
        return [...groups.values()];
    },

    getDailyProgressMaterialQuantity(item, quantities) {
        const value = (item.quantityIds || [item.id]).reduce((sum, id) => {
            const qty = Number(quantities?.[id]) || 0;
            const factor = item.quantityFactors?.[id];
            return sum + qty * (factor ?? 1);
        }, 0);
        return Math.round(value * 1e9) / 1e9;
    },

    getDailyProgressExportUnitRows(items, reports) {
        // Preserve incompatible historical units in explicit rows, never guess a conversion.
        return items.flatMap(item => {
            const incompatible = (item.quantityIds || [item.id]).filter(id => item.quantityFactors?.[id] === null);
            if (!incompatible.length) return [item];
            const stockRow = { ...item, quantityIds: (item.quantityIds || [item.id]).filter(id => !incompatible.includes(id)) };
            const savedUnits = new Map();
            for (const id of incompatible) {
                if (!reports.some(report => Number(report.quantities?.[id]) > 0)) continue;
                const unit = item.quantityUnits?.[id] || 'Unknown';
                let row = savedUnits.get(unit);
                if (!row) {
                    row = { ...item, id: `saved-unit:${item.code}:${unit}`, unit,
                        name: `${item.name} (saved unit; verify against stock ${item.unit})`,
                        quantityIds: [], quantityFactors: {}, savedUnitConflict: true };
                    savedUnits.set(unit, row);
                }
                row.quantityIds.push(id);
                row.quantityFactors[id] = 1;
            }
            return [stockRow, ...savedUnits.values()];
        });
    },

    getDailyProgressEntryQty(item) {
        return this.getDailyProgressMaterialQuantity(item, this.dailyProgressQuantities);
    },

    getDailyProgressExportFeederName() {
        const id = this.dailyProgressLocationId;
        const location = (this.dailyProgressLocations || []).find(row => row.id === id) ||
            (window.DefaultFeeders && window.DefaultFeeders.get(id));
        const contractor = this.dailyProgressActiveContractor ||
            (this.dailyProgressData?.contractors || []).find(row => row.id === this.dailyProgressContractorId);
        return (location && (location.feeder || location.feederName || location.name)) ||
            (contractor && (contractor.feeder || contractor.feederName)) || '';
    },

    async downloadDailyProgressExcel() {
        if (this.dailyProgressDirty) {
            this.showToast('Save Daily Progress before downloading Excel.', 'Alert');
            return;
        }

        const from = this.dailyProgressExportFrom;
        const to = this.dailyProgressExportTo;
        if (!from || !to || from > to) {
            this.showToast('Select a valid From and To date.', 'Alert');
            return;
        }

        this.dailyProgressBusy = true;
        if (typeof this.startTaskProgress === 'function') this.startTaskProgress('Generating Excel Report', 'Loading template...', 15);
        this.showToast('Generating the Excel report...', '⏳');

        try {
            const cid = this.dailyProgressContractorId;
            const contractor = (this.dailyProgressData && this.dailyProgressData.contractors || []).find(c => c.id === cid) || {
                name: this.selectedContractorName || 'Contractor',
                project: 'Gadchiroli (T-10)',
                feeder: '',
                engineer: 'SUPERVISOR'
            };

            const baseSeedItems = this.dailyProgressExportItems || this.dailyProgressSeedItems || (window.DailyProgressSeed && window.DailyProgressSeed.items) || [];
            const customSeedItems = (this.dailyProgressData && Array.isArray(this.dailyProgressData.customItems)) ? this.dailyProgressData.customItems : [];
            let stockMaterials;

            // Calculate date range list
            const days = [];
            for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
                days.push(d.toISOString().slice(0, 10));
            }

            if (!days.length || days.length > 366) {
                throw new Error('Select a date range of 1 to 366 days.');
            }
            const locKey = typeof this.dailyProgressLocationKey === 'function' ? this.dailyProgressLocationKey(this.dailyProgressLocationId) : String(this.dailyProgressLocationId || '');
            const reportsByDate = new Map();
            let freshExportLoaded = false;
            // Fetch fresh DB-filtered records for exact selected date range & contractor
            if (typeof fetch === 'function') {
                try {
                    const params = new URLSearchParams({
                        startDate: from,
                        endDate: to,
                        contractorId: String(cid || ''),
                        locationId: locKey
                    });
                    const exportFetch = this.dailyProgressExportFetch || fetch;
                    const apiRes = await exportFetch('/api/daily-progress/export-data?' + params.toString(), { cache: 'no-store' });
                    if (apiRes.ok) {
                        const apiJson = await apiRes.json();
                        if (apiJson && apiJson.success && Array.isArray(apiJson.reports)) {
                            freshExportLoaded = true;
                            const blocks = Object.values(apiJson.stock?.byContractorNorm || {});
                            if (blocks.length) stockMaterials = Object.assign({}, ...blocks.map(block => block.materials || {}));
                            for (const rep of apiJson.reports) {
                                const nd = typeof this.normalizeDailyProgressDate === 'function' ? this.normalizeDailyProgressDate(rep.date) : String(rep.date || '').slice(0, 10);
                                if (nd && nd >= from && nd <= to && !rep.deleted) {
                                    const previous = reportsByDate.get(nd);
                                    const delta = Number(rep.version || 0) - Number(previous?.version || 0);
                                    if (!previous || delta > 0 || (delta === 0 && (Date.parse(rep.savedAt || rep.updatedAt || '') || 0) >= (Date.parse(previous.savedAt || previous.updatedAt || '') || 0))) reportsByDate.set(nd, rep);
                                }
                            }
                        }
                    }
                } catch (e) {
                    if (this.dailyProgressExportRequireFresh) throw e;
                    console.warn('[DailyProgress] Export API fetch fallback to local:', e);
                }
                if (this.dailyProgressExportRequireFresh && !freshExportLoaded) throw new Error('Unable to load the latest saved entries. Please try again.');
            }
            for (const date of days) {
                if (!freshExportLoaded && !reportsByDate.has(date)) {
                    const localRep = this.getDailyProgressDayReport(date);
                    if (localRep && !localRep.deleted) reportsByDate.set(date, localRep);
                }
            }

            const seedItems = this.getDailyProgressExportUnitRows(
                this.getDailyProgressExportMaterials([...baseSeedItems, ...customSeedItems], to, stockMaterials), [...reportsByDate.values()]);
            // Check if selected date range has any actual progress data
            let hasAnyRangeData = false;
            for (const rep of reportsByDate.values()) {
                if (!rep || rep.deleted) continue;
                const hasQty = rep.quantities && Object.values(rep.quantities).some(v => Number(v) > 0);
                const hasWork = rep.workItems && Object.values(rep.workItems).some(w => Number(w && w.qty) > 0);
                const mp = rep.manpower || {};
                const hasMp = ['leader', 'skilled', 'unskilled', 'tractor', 'augur', 'room'].some(k => Number(mp[k]) > 0);
                const hasRem = !!(rep.remarks && String(rep.remarks).trim());
                if (hasQty || hasWork || hasMp || hasRem) {
                    hasAnyRangeData = true;
                    break;
                }
            }
            if (!hasAnyRangeData) {
                this.showToast(`No progress data found between ${this._formatDailyProgressRemarkDate(from)} and ${this._formatDailyProgressRemarkDate(to)}.`, 'Alert');
                return;
            }

            // Load template
            let templateBuffer = null;
            try {
                const templateFetch = this.dailyProgressExportFetch || fetch;
                const res = await templateFetch('/api/daily-progress/template');
                if (res.ok) {
                    templateBuffer = await res.arrayBuffer();
                } else {
                    const res2 = await templateFetch('/api/daily-progress/template');
                    if (res2.ok) templateBuffer = await res2.arrayBuffer();
                }
            } catch (e) {
                if (this.dailyProgressExportRequireFresh) throw e;
                console.warn('[DailyProgress] Fetch template error:', e);
            }
            if (this.dailyProgressExportRequireFresh && !templateBuffer) throw new Error('Unable to load the Excel template. Please try again.');

            if (!window.ExcelJS) {
                throw new Error('The Excel library did not load. Refresh the page.');
            }

            const workbook = new window.ExcelJS.Workbook();
            if (templateBuffer) {
                await workbook.xlsx.load(templateBuffer);
            }

            const autoConcreteByDate = new Map();
            for (let i = 0; i < days.length; i++) {
                const d = days[i];
                autoConcreteByDate.set(d, this.getDailyProgressAutoConcreteMap(reportsByDate.get(d), seedItems, to));
            }
            const baseWorksheet = workbook.worksheets[0];
            const templateModel = baseWorksheet ? JSON.parse(JSON.stringify(baseWorksheet.model)) : null;
            const getColLetter = (i) => i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(65 + i - 26);

            // Use 31 days on a single sheet when exporting a full 31-day calendar month; otherwise chunk by 30
            const isSingle31Month = days.length === 31 && from.slice(0, 7) === to.slice(0, 7);
            const chunkSize = isSingle31Month ? 31 : 30;
            for (let start = 0, sheetIdx = 1; start < days.length; start += chunkSize, sheetIdx++) {
                const chunk = days.slice(start, start + chunkSize);
                const totalColIdx = chunk.length === 31 ? 35 : 34; // AI for <=30 days, AJ for 31-day month
                const totalColLetter = getColLetter(totalColIdx);
                const lastDayColIdx = 4 + Math.max(0, chunk.length - 1);
                const lastDayColLetter = getColLetter(lastDayColIdx);
                let ws;
                if (sheetIdx === 1 && baseWorksheet) {
                    ws = baseWorksheet;
                    ws.name = 'Progress 1';
                } else if (baseWorksheet) {
                    ws = workbook.addWorksheet(`Progress ${sheetIdx}`);
                    ws.model = { ...JSON.parse(JSON.stringify(templateModel)), id: ws.id, name: `Progress ${sheetIdx}`, mergeCells: templateModel.merges };
                } else {
                    ws = workbook.addWorksheet(`Progress ${sheetIdx}`);
                }

                // If 31-day single month, copy day style from AH (col 34) to AI (col 35), move TOTAL to AJ (col 36), and extend top/remark merges to AJ
                if (chunk.length === 31) {
                    for (let r = 1; r <= 444; r++) {
                        try { ws.unMergeCells(`A${r}:AI${r}`); } catch (e) { }
                    }
                    ws.getColumn(35).width = ws.getColumn(34).width || 10;
                    ws.getColumn(36).width = 14;
                    for (let r = 6; r <= 416; r++) {
                        const srcDay = ws.getCell(r, 34);
                        const dstDay = ws.getCell(r, 35);
                        const srcTot = ws.getCell(r, 35);
                        const dstTot = ws.getCell(r, 36);
                        dstTot.style = srcTot.style ? JSON.parse(JSON.stringify(srcTot.style)) : {};
                        dstTot.value = srcTot.value;
                        dstDay.style = srcDay.style ? JSON.parse(JSON.stringify(srcDay.style)) : {};
                        dstDay.value = null;
                    }
                    for (let r = 1; r <= 5; r++) {
                        try { ws.mergeCells(`A${r}:AJ${r}`); } catch (e) { }
                    }
                    for (let r = 418; r <= 444; r++) {
                        try { ws.mergeCells(`A${r}:AJ${r}`); } catch (e) { }
                    }
                }

                // Dynamic Header Data Mapping (preserving template styles)
                const projectName = contractor.project || (this.projectMeta && this.projectMeta.projectName) || 'Gadchiroli (T-10)';
                const feederLabel = this.getDailyProgressExportFeederName() || 'Unassigned';
                const locLabel = typeof this.dailyProgressLocationName === 'function' ? this.dailyProgressLocationName() : 'Unassigned';
                const periodLabel = `${this._formatDailyProgressRemarkDate(from)} to ${this._formatDailyProgressRemarkDate(to)}`;
                ws.getCell('A1').value = 'DAILY PROGRESS REGISTER';
                ws.getCell('A2').value = `PROJECT NAME: ${projectName} | PERIOD: ${periodLabel}`;
                ws.getCell('A3').value = 'FEEDER: ' + feederLabel + (locLabel ? ' | LOCATION: ' + locLabel : '');
                ws.getCell('A4').value = 'NAME OF DEPT. LABOUR TEAM: ' + (contractor.name || '');
                ws.getCell('A5').value = 'NAME OF ENGINEER/SUPERVISOR: ' + (contractor.engineer || '');
                ws.getCell(totalColLetter + '7').value = 'TOTAL';
                ws.getCell(totalColLetter + '14').value = 'TOTAL';

                const qtyFmt = (v) => (Math.abs(v - Math.round(v)) < 1e-9 ? '#,##0' : '#,##0.######');

                // Clear sample data across day columns (E to totalColLetter), preserving static item master & formatting
                for (let c = 0; c < 31; c++) {
                    const colIdx = c + 5;
                    const colLetter = getColLetter(c + 4);
                    if (c + 4 !== totalColIdx && ws.getColumn(colIdx)) {
                        ws.getColumn(colIdx).hidden = c >= chunk.length;
                    } else if (ws.getColumn(colIdx)) {
                        ws.getColumn(colIdx).hidden = false;
                    }
                    if (c + 4 !== totalColIdx) {
                        ws.getCell(colLetter + '6').value = null;
                        ws.getCell(colLetter + '7').value = null;
                        ws.getCell(colLetter + '14').value = null;
                        for (let mpR = 8; mpR <= 13; mpR++) {
                            ws.getCell(colLetter + mpR).value = null;
                        }
                    }
                    for (let r = 15; r <= 416; r++) {
                        const cell = ws.getCell(colLetter + r);
                        cell.value = null;
                        if (cell.numFmt && /d|m|y/i.test(cell.numFmt)) cell.numFmt = '#,##0';
                    }
                }
                for (let r = 419; r <= 444; r++) {
                    ws.getCell('A' + r).value = null;
                }

                // Template supplies formatting; the contractor stock supplies every row.
                const resolvedRows = seedItems.map((item, index) => 15 + index);

                // Populate Date-wise Manpower, Machinery, Charges & Quantities
                const chunkMpTotals = { leader: 0, skilled: 0, unskilled: 0, tractor: 0, augur: 0, room: 0 };
                let chunkManpowerGrandTotal = 0;
                const dayMaterialTotals = new Array(chunk.length).fill(0);
                chunk.forEach((date, i) => {
                    const colLetter = getColLetter(i + 4);
                    const r = reportsByDate.get(date);
                    const m = (r && r.manpower) || {};

                    // Actual Excel Date value in Row 7 and Row 14
                    const [yy, mm, dd] = date.split('-').map(Number);
                    const excelDate = new Date(Date.UTC(yy, mm - 1, dd));
                    [colLetter + '7', colLetter + '14'].forEach(addr => {
                        const dtCell = ws.getCell(addr);
                        dtCell.value = excelDate;
                        dtCell.numFmt = 'dd/mmm';
                    });

                    // Daily Total Manpower formula in Row 6 (Team Leader + Skilled + Unskilled)
                    const totMp = r ? ((Number(m.leader) || 0) + (Number(m.skilled) || 0) + (Number(m.unskilled) || 0)) : 0;
                    chunkManpowerGrandTotal += totMp;
                    const mpTotCell = ws.getCell(colLetter + '6');
                    mpTotCell.value = { formula: `SUM(${colLetter}8:${colLetter}10)`, result: totMp };
                    mpTotCell.numFmt = '#,##0';

                    // Manpower & Machinery/Charges rows 8..13
                    ['leader', 'skilled', 'unskilled', 'tractor', 'augur', 'room'].forEach((k, j) => {
                        const val = r ? (Number(m[k]) || 0) : 0;
                        chunkMpTotals[k] += val;
                        const cCell = ws.getCell(colLetter + (8 + j));
                        cCell.value = val > 0 ? val : null;
                        if (val > 0) cCell.numFmt = qtyFmt(val);
                    });

                    // Item-wise quantities
                    const autoConcrete = autoConcreteByDate.get(date);
                    seedItems.forEach((it, idx) => {
                        const targetRow = resolvedRows[idx];
                        if (!targetRow) return;
                        const manualQ = this.getDailyProgressMaterialQuantity(it, r?.quantities);
                        const autoQ = (autoConcrete && autoConcrete.get(String(it.id))) || 0;
                        const q = Math.round(((manualQ || 0) + autoQ) * 1000) / 1000;
                        if (q && q > 0) {
                            dayMaterialTotals[i] += q;
                            const qCell = ws.getCell(colLetter + targetRow);
                            qCell.value = q;
                            qCell.numFmt = qtyFmt(q);
                        }
                    });
                });

                // Monthly Manpower & Machinery Totals in TOTAL column using SUM formulas
                const aiMpTot = ws.getCell(totalColLetter + '6');
                aiMpTot.value = { formula: `SUM(E6:${lastDayColLetter}6)`, result: chunkManpowerGrandTotal };
                aiMpTot.numFmt = '#,##0';
                ['leader', 'skilled', 'unskilled', 'tractor', 'augur', 'room'].forEach((k, j) => {
                    const rowNum = 8 + j;
                    const aiMp = ws.getCell(totalColLetter + rowNum);
                    aiMp.value = { formula: `SUM(E${rowNum}:${lastDayColLetter}${rowNum})`, result: chunkMpTotals[k] };
                    aiMp.numFmt = qtyFmt(chunkMpTotals[k]);
                });

                // Item-wise Monthly Totals in TOTAL column using SUM formulas; show only contractor's issued/active items (or all if filter === 'all')
                let grandTotalMaterials = 0;
                let maxItemRow = 415;
                const visibleRowSet = new Set();
                const rowTotalsMap = new Map();
                const exportFilter = this.dailyProgressExportFilter || 'active';
                seedItems.forEach((it, idx) => {
                    const targetRow = resolvedRows[idx];
                    if (!targetRow) return;
                    if (targetRow > maxItemRow) maxItemRow = targetRow;
                    const totalConsumedInChunk = chunk.reduce((sum, d) => {
                        const rep = reportsByDate.get(d);
                        const manualQ = this.getDailyProgressMaterialQuantity(it, rep?.quantities);
                        const autoConcrete = autoConcreteByDate.get(d);
                        const autoQ = (autoConcrete && autoConcrete.get(String(it.id))) || 0;
                        return sum + (manualQ || 0) + autoQ;
                    }, 0);
                    grandTotalMaterials += totalConsumedInChunk;
                    const stock = !it.savedUnitConflict && typeof this.getDailyProgressItemStock === 'function' ? this.getDailyProgressItemStock(it, to) : null;
                    const hasIssued = !!(stock && stock.totalIssued > 0);
                    const isVisible = it.savedUnitConflict ? totalConsumedInChunk > 0 : exportFilter === 'all' ? true : exportFilter === 'entered' ? totalConsumedInChunk > 0 : exportFilter === 'issued' ? hasIssued : (hasIssued || totalConsumedInChunk > 0 || !!it.custom);
                    if (isVisible) visibleRowSet.add(targetRow);
                    rowTotalsMap.set(targetRow, (rowTotalsMap.get(targetRow) || 0) + totalConsumedInChunk);
                    {
                        ws.getCell('B' + targetRow).value = it.code || '';
                        ws.getCell('C' + targetRow).value = it.name || '';
                        ws.getCell('D' + targetRow).value = it.unit || '';
                    }
                    const aiCell = ws.getCell(totalColLetter + targetRow);
                    aiCell.value = { formula: `SUM(E${targetRow}:${lastDayColLetter}${targetRow})`, result: totalConsumedInChunk };
                    aiCell.numFmt = qtyFmt(totalConsumedInChunk);
                });

                let effectiveMaxItemRow = maxItemRow;
                let effectiveGrandRowNum = 416;
                let effectiveRemarkHdrRow = 418;
                let effectiveRemarkStartRow = 419;
                {
                    // Unmerge remarks rows before splicing so merges don't point to stale row indices
                    for (let r = 418; r <= 444; r++) {
                        try { ws.unMergeCells(`A${r}:${totalColLetter}${r}`); } catch (_) { }
                    }
                    const keptTotals = [];
                    for (let r = 15; r <= maxItemRow; r++) {
                        if (visibleRowSet.has(r)) keptTotals.push(rowTotalsMap.get(r) || 0);
                    }
                    for (let r = maxItemRow; r >= 15; r--) {
                        if (!visibleRowSet.has(r)) ws.spliceRows(r, 1);
                    }
                    effectiveMaxItemRow = 14 + keptTotals.length;
                    effectiveGrandRowNum = effectiveMaxItemRow + 1;
                    effectiveRemarkHdrRow = effectiveGrandRowNum + 2;
                    effectiveRemarkStartRow = effectiveGrandRowNum + 3;
                    for (let i = 0; i < keptTotals.length; i++) {
                        const r = 15 + i;
                        ws.getCell('A' + r).value = i + 1;
                        const aiCell = ws.getCell(totalColLetter + r);
                        aiCell.value = { formula: `SUM(E${r}:${lastDayColLetter}${r})`, result: keptTotals[i] };
                        aiCell.numFmt = qtyFmt(keptTotals[i]);
                    }
                    for (let r = effectiveRemarkHdrRow; r <= effectiveRemarkStartRow + 25; r++) {
                        try { ws.mergeCells(`A${r}:${totalColLetter}${r}`); } catch (_) { }
                    }
                }

                // Grand Total Row with dynamic SUM formulas
                ws.getCell('C' + effectiveGrandRowNum).value = 'GRAND TOTAL (ALL MATERIALS)';
                dayMaterialTotals.forEach((daySum, i) => {
                    const colLetter = getColLetter(i + 4);
                    const rounded = Math.round(daySum * 1000) / 1000;
                    const cell = ws.getCell(colLetter + effectiveGrandRowNum);
                    cell.value = {
                        formula: effectiveMaxItemRow >= 15 ? `SUM(${colLetter}15:${colLetter}${effectiveMaxItemRow})` : '0',
                        result: rounded
                    };
                    cell.numFmt = qtyFmt(rounded);
                });
                const grandRounded = Math.round(grandTotalMaterials * 1000) / 1000;
                const grandAiCell = ws.getCell(totalColLetter + effectiveGrandRowNum);
                grandAiCell.value = { formula: `SUM(E${effectiveGrandRowNum}:${lastDayColLetter}${effectiveGrandRowNum})`, result: grandRounded };
                grandAiCell.numFmt = qtyFmt(grandRounded);

                // Site Work Progress (Unit-wise) section between Grand Total and Remarks
                const activeWorkRows = this.getDailyProgressWorkCatalog().filter(item =>
                    chunk.some(d => {
                        const rep = reportsByDate.get(d);
                        return rep && rep.workItems && rep.workItems[item.key] && Number(rep.workItems[item.key].qty) > 0;
                    })
                );
                if (activeWorkRows.length > 0) {
                    const origRemHdr = effectiveRemarkHdrRow;
                    const origRemEnd = effectiveRemarkStartRow + 25;
                    for (let r = origRemHdr; r <= origRemEnd; r++) {
                        try { ws.unMergeCells(`A${r}:${totalColLetter}${r}`); } catch (_) { }
                    }
                    const workHdrRow = effectiveGrandRowNum + 2;
                    try { ws.mergeCells(`A${workHdrRow}:${totalColLetter}${workHdrRow}`); } catch (_) { }
                    const hdrCell = ws.getCell('A' + workHdrRow);
                    hdrCell.value = 'SITE WORK PROGRESS (UNIT-WISE)';
                    hdrCell.font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
                    hdrCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD6DCE5' } };

                    activeWorkRows.forEach((wItem, wIdx) => {
                        const rNum = workHdrRow + 1 + wIdx;
                        ws.getCell('A' + rNum).value = wIdx + 1;
                        ws.getCell('B' + rNum).value = 'WORK';
                        ws.getCell('C' + rNum).value = wItem.name;
                        ws.getCell('D' + rNum).value = wItem.unit;
                        let rowSum = 0;
                        chunk.forEach((date, i) => {
                            const colLetter = getColLetter(i + 4);
                            const rep = reportsByDate.get(date);
                            const val = (rep && rep.workItems && rep.workItems[wItem.key]) ? (Number(rep.workItems[wItem.key].qty) || 0) : 0;
                            if (val > 0) {
                                rowSum += val;
                                const c = ws.getCell(colLetter + rNum);
                                c.value = val;
                                c.numFmt = qtyFmt(val);
                            }
                        });
                        const totCell = ws.getCell(totalColLetter + rNum);
                        const roundedSum = Math.round(rowSum * 1000) / 1000;
                        totCell.value = { formula: `SUM(E${rNum}:${lastDayColLetter}${rNum})`, result: roundedSum };
                        totCell.numFmt = qtyFmt(roundedSum);
                    });

                    effectiveRemarkHdrRow = workHdrRow + activeWorkRows.length + 2;
                    effectiveRemarkStartRow = effectiveRemarkHdrRow + 1;
                    for (let r = effectiveRemarkHdrRow; r <= effectiveRemarkStartRow + 25; r++) {
                        try { ws.mergeCells(`A${r}:${totalColLetter}${r}`); } catch (_) { }
                    }
                }

                // Remark Date wise section (dd-mm-yyyy format)
                ws.getCell('A' + effectiveRemarkHdrRow).value = 'Remark Date wise';
                const remarkRows = chunk
                    .map(d => {
                        const rep = reportsByDate.get(d);
                        return rep && rep.remarks && String(rep.remarks).trim()
                            ? `${this._formatDailyProgressRemarkDate(d)}: ${String(rep.remarks).trim()}`
                            : '';
                    })
                    .filter(Boolean);
                remarkRows.forEach((text, idx) => {
                    const targetRow = effectiveRemarkStartRow + idx;
                    if (idx >= 26) {
                        try { ws.mergeCells(`A${targetRow}:${totalColLetter}${targetRow}`); } catch (_) { }
                    }
                    ws.getCell('A' + targetRow).value = text;
                });
            }

            if (typeof this.updateTaskProgress === 'function') this.updateTaskProgress(90, 'Building Excel file...');
            const buffer = await workbook.xlsx.writeBuffer();
            const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
            const fromParts = String(from || '').split('-');
            const monthLabel = fromParts[1] ? (monthNames[Number(fromParts[1]) - 1] || fromParts[1]) : 'Period';
            const yearLabel = fromParts[0] || '';
            const rangeSlug = (String(from || '').slice(0, 7) === String(to || '').slice(0, 7))
                ? `${monthLabel}_${yearLabel}`
                : `${this._formatDailyProgressRemarkDate(from)}_to_${this._formatDailyProgressRemarkDate(to)}`;
            const safeProj = String(contractor.project || (this.projectMeta && this.projectMeta.projectName) || 'Gadchiroli_T-10').replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '');
            const safeFeeder = String(this.getDailyProgressExportFeederName() || this.dailyProgressLocationName() || 'Feeder').replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '');
            a.href = url;
            a.download = `Daily_Progress_${safeProj}_${safeFeeder}_${rangeSlug}.xlsx`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 10000);

            this.showToast('Daily Progress Excel report downloaded!', 'Check');
        } catch (e) {
            console.error('[DailyProgress] Export error:', e);
            this.showToast('Export failed: ' + (e.message || e), 'Alert');
        } finally {
            this.dailyProgressBusy = false;
            if (typeof this.finishTaskProgress === 'function') this.finishTaskProgress();
        }
    },

    // ─── LIVE EXCEL SHEET PREVIEW HELPERS ──────────────────────────────────────

    getDailyProgressExportDays() {
        const from = this.dailyProgressExportFrom;
        const to = this.dailyProgressExportTo;
        if (!from || !to || from > to) return [];
        const memo = _getDpMemo(this);
        const cache = memo.days;
        if (cache && cache.from === from && cache.to === to) return cache.days;
        const days = [];
        const dStart = new Date(from + 'T00:00:00Z');
        const dEnd = new Date(to + 'T00:00:00Z');
        for (let d = new Date(dStart); d <= dEnd; d.setUTCDate(d.getUTCDate() + 1)) {
            days.push(d.toISOString().slice(0, 10));
        }
        const sliced = days.slice(0, 62); // cap preview to 62 days for high performance
        memo.days = { from, to, days: sliced };
        return sliced;
    },

    _getDailyProgressExportReportMap() {
        const cid = this.dailyProgressContractorId;
        const locKey = this.dailyProgressLocationKey(this.dailyProgressLocationId);
        const reports = (this.dailyProgressData && this.dailyProgressData.reports) || [];
        const now = Date.now();
        const memo = _getDpMemo(this);
        const cache = memo.reportMap;
        if (cache && cache.cid === cid && cache.locKey === locKey && cache.reports === reports && cache.len === reports.length && (now - cache.ts) < 250) {
            return cache.map;
        }
        const normFn = str => String(str || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
        const targetNorm = normFn(cid);
        const map = new Map();
        for (let i = 0; i < reports.length; i++) {
            const r = reports[i];
            if (!r) continue;
            if (r.contractorId !== cid && normFn(r.contractorId) !== targetNorm) continue;
            if (this.dailyProgressLocationKey(r.locationId) !== locKey) continue;
            const normD = this.normalizeDailyProgressDate(r.date);
            if (!normD) continue;
            const prev = map.get(normD);
            if (!prev) {
                map.set(normD, r);
            } else {
                const vDiff = Number(r.version || 0) - Number(prev.version || 0);
                if (vDiff > 0 || (vDiff === 0 && (Date.parse(r.savedAt || r.updatedAt || '') || 0) > (Date.parse(prev.savedAt || prev.updatedAt || '') || 0))) {
                    map.set(normD, r);
                }
            }
        }
        memo.reportMap = { cid, locKey, reports, len: reports.length, ts: now, map };
        return map;
    },

    getDailyProgressDayReport(date) {
        const normD = this.normalizeDailyProgressDate(date);
        if (!normD) return undefined;
        return this._getDailyProgressExportReportMap().get(normD);
    },

    _formatDailyProgressRemarkDate(isoDate) {
        const parts = String(isoDate || '').trim().split('-');
        if (parts.length === 3 && parts[0].length === 4) {
            return `${parts[2]}-${parts[1]}-${parts[0]}`;
        }
        return String(isoDate || '').trim();
    },

    _getDailyProgressFullDateRange(cid, locId) {
        const reports = (this.dailyProgressData && this.dailyProgressData.reports) || [];
        if (!reports.length) return null;
        const locKey = this.dailyProgressLocationKey(locId);
        const normFn = str => String(str || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '').replace(/enterp[ei]+ses?|enterises?|eterprises?/g, 'enterprise');
        const targetNorm = normFn(cid);
        let minDate = '';
        let maxDate = '';
        for (let i = 0; i < reports.length; i++) {
            const r = reports[i];
            if (!r || r.deleted) continue;
            if (cid && r.contractorId !== cid && normFn(r.contractorId) !== targetNorm) continue;
            if (this.dailyProgressLocationKey(r.locationId) !== locKey) continue;
            const normD = typeof this.normalizeDailyProgressDate === 'function' ? this.normalizeDailyProgressDate(r.date) : String(r.date || '').trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(normD)) continue;
            if (!minDate || normD < minDate) minDate = normD;
            if (!maxDate || normD > maxDate) maxDate = normD;
        }
        if (!minDate || !maxDate) return null;
        const dMin = new Date(minDate + 'T00:00:00Z');
        const dMax = new Date(maxDate + 'T00:00:00Z');
        if (Math.round((dMax - dMin) / 86400000) > 365) {
            const clamped = new Date(dMax);
            clamped.setUTCDate(clamped.getUTCDate() - 365);
            minDate = clamped.toISOString().slice(0, 10);
        }
        return { from: minDate, to: maxDate };
    },

    getDailyProgressExportRemarks() {
        const from = this.dailyProgressExportFrom || '';
        const to = this.dailyProgressExportTo || '';
        if (!from || !to || from > to) return [];
        const reportMap = this._getDailyProgressExportReportMap();
        const dates = Array.from(reportMap.keys()).filter(d => d >= from && d <= to).sort();
        const out = [];
        for (let i = 0; i < dates.length; i++) {
            const d = dates[i];
            const rep = reportMap.get(d);
            const txt = rep && rep.remarks ? String(rep.remarks).trim() : '';
            if (txt) {
                out.push({ date: d, displayDate: this._formatDailyProgressRemarkDate(d), text: txt });
            }
        }
        return out;
    },

    async openDailyProgressReportFromHistory(rep) {
        if (!rep) return;
        const prevCid = this.dailyProgressContractorId;
        if (rep.contractorId) {
            const norm = typeof this.normContractorId === 'function' ? this.normContractorId(rep.contractorId) : String(rep.contractorId).toLowerCase();
            const matched = (this.dailyProgressContractors || []).find(c => c && (c.id === rep.contractorId || (typeof this.normContractorId === 'function' ? this.normContractorId(c.id) === norm || this.normContractorId(c.name) === norm : false)));
            this.dailyProgressContractorId = matched ? matched.id : rep.contractorId;
            this.dailyProgressContractorSearch = '';
        }
        const targetLoc = (rep.locationId && rep.locationId !== 'legacy') ? rep.locationId : 'legacy';
        this.dailyProgressLocationId = targetLoc;
        this.dpFeederSearch = '';
        this.dpLocationSearchQuery = '';
        if (targetLoc === 'legacy') {
            this.dpDivisionFilter = 'ALL';
            this.dpSubDivisionFilter = 'ALL';
            this.dpSubstationFilter = 'ALL';
        } else if (typeof this.syncDailyProgressFiltersFromLocation === 'function') {
            this.syncDailyProgressFiltersFromLocation(targetLoc);
        }
        if (rep.date) {
            this.dailyProgressDate = rep.date;
        }
        this._dpStockMemo = null;
        this._dpMemo = null;
        const fullRange = this._getDailyProgressFullDateRange(this.dailyProgressContractorId, targetLoc);
        if (fullRange && fullRange.from && fullRange.to) {
            this.dailyProgressExportPreset = 'custom';
            this.dailyProgressExportFrom = fullRange.from;
            this.dailyProgressExportTo = fullRange.to;
        } else if (rep.date) {
            const normD = typeof this.normalizeDailyProgressDate === 'function' ? (this.normalizeDailyProgressDate(rep.date) || rep.date) : rep.date;
            if (/^\d{4}-\d{2}-\d{2}$/.test(normD)) {
                const y = Number(normD.slice(0, 4));
                const m = Number(normD.slice(5, 7));
                const lastDay = new Date(y, m, 0).getDate();
                this.dailyProgressExportPreset = 'custom';
                this.dailyProgressExportFrom = normD.slice(0, 7) + '-01';
                this.dailyProgressExportTo = normD.slice(0, 7) + '-' + String(lastDay).padStart(2, '0');
            }
        }
        this.dailyProgressTab = 'download';
        const cid = this.dailyProgressContractorId;
        if (cid && (cid !== prevCid || !this.dailyProgressStockReady)) {
            this.dailyProgressLoading = true;
            try {
                await Promise.all([
                    typeof this.loadDailyProgressLocations === 'function' ? this.loadDailyProgressLocations() : Promise.resolve(),
                    typeof this.loadDailyProgressStockForContractor === 'function' ? this.loadDailyProgressStockForContractor(cid) : Promise.resolve()
                ]);
                this.dailyProgressStockReady = true;
            } catch (_) {
            } finally {
                this.dailyProgressLoading = false;
            }
        }
        this._dpStockMemo = null;
        this._dpMemo = null;
        await this.loadDailyProgressReportForDate(this.dailyProgressDate);
        if (typeof this.refreshDailyProgressStatus === 'function') {
            Promise.resolve(this.refreshDailyProgressStatus(false)).catch(() => { });
        }
        this._dpStockMemo = null;
        this._dpMemo = null;
        if (typeof this.$forceUpdate === 'function') this.$forceUpdate();
    },

    getDailyProgressExportQty(itemId, date) {
        const rep = this.getDailyProgressDayReport(date);
        const item = this.dailyProgressSeedItems?.find(row => String(row.id) === String(itemId)) || { id: itemId };
        const manualQ = this.getDailyProgressMaterialQuantity(item, rep?.quantities);
        if (manualQ === null) return null;
        const asOf = this.dailyProgressExportTo || this.dailyProgressDate;
        const autoMap = this.getDailyProgressAutoConcreteMap(rep, this.dailyProgressSeedItems || [], asOf);
        const autoQ = autoMap.get(String(itemId)) || 0;
        return Math.round((manualQ + autoQ) * 1000) / 1000;
    },

    _getDailyProgressExportTotalsMap() {
        const cid = this.dailyProgressContractorId;
        const locKey = this.dailyProgressLocationKey(this.dailyProgressLocationId);
        const from = this.dailyProgressExportFrom || '';
        const to = this.dailyProgressExportTo || '';
        const reports = (this.dailyProgressData && this.dailyProgressData.reports) || [];
        const cfgKey = JSON.stringify(this.getDailyProgressConcreteRatioConfig());
        const now = Date.now();
        const memo = _getDpMemo(this);
        const cache = memo.totals;
        if (cache && cache.cid === cid && cache.locKey === locKey && cache.from === from && cache.to === to && cache.cfgKey === cfgKey && cache.reports === reports && cache.len === reports.length && (now - cache.ts) < 250) {
            return cache.totals;
        }
        const days = this.getDailyProgressExportDays();
        const reportMap = this._getDailyProgressExportReportMap();
        const items = this.dailyProgressSeedItems || [];
        const asOf = to || this.dailyProgressDate;
        const totals = new Map();
        for (let i = 0; i < days.length; i++) {
            const rep = reportMap.get(days[i]);
            if (!rep) continue;
            if (rep.quantities) {
                const entries = Object.entries(rep.quantities);
                for (let j = 0; j < entries.length; j++) {
                    const val = Number(entries[j][1]) || 0;
                    if (val > 0) {
                        const key = String(entries[j][0]);
                        totals.set(key, (totals.get(key) || 0) + val);
                    }
                }
            }
            const autoMap = this.getDailyProgressAutoConcreteMap(rep, items, asOf);
            for (const [k, v] of autoMap.entries()) {
                if (v > 0) totals.set(k, Math.round(((totals.get(k) || 0) + v) * 1000) / 1000);
            }
        }
        memo.totals = { cid, locKey, from, to, cfgKey, reports, len: reports.length, ts: now, totals };
        return totals;
    },

    getDailyProgressExportItemTotal(itemId) {
        const item = this.dailyProgressSeedItems?.find(row => String(row.id) === String(itemId)) || { id: itemId };
        return this.getDailyProgressMaterialQuantity(item, Object.fromEntries(this._getDailyProgressExportTotalsMap()));
    },

    getDailyProgressDayManpower(date, key) {
        const rep = this.getDailyProgressDayReport(date);
        if (!rep || !rep.manpower) return 0;
        if (key === 'total') {
            return (Number(rep.manpower.leader) || 0) + (Number(rep.manpower.skilled) || 0) + (Number(rep.manpower.unskilled) || 0);
        }
        return Number(rep.manpower[key]) || 0;
    },

    getDailyProgressExportPreviewItems() {
        const editKey = JSON.stringify([this.dailyProgressContractorId, this.dailyProgressLocationId, this.dailyProgressExportFrom, this.dailyProgressExportTo, this.dailyProgressExportSearch, this.dailyProgressExportFilter]);
        if (this.dailyProgressExportEditMode && this._dpExportEditItems?.key === editKey) return this._dpExportEditItems.items;
        const items = this.dailyProgressSeedItems || [];
        const filter = this.dailyProgressExportFilter || 'active'; // 'active', 'issued', 'all'
        const q = String(this.dailyProgressExportSearch || '').trim().toLowerCase();
        const cid = this.dailyProgressContractorId;
        const locKey = this.dailyProgressLocationKey(this.dailyProgressLocationId);
        const from = this.dailyProgressExportFrom || '';
        const to = this.dailyProgressExportTo || '';
        const reports = (this.dailyProgressData && this.dailyProgressData.reports) || [];
        const now = Date.now();
        const memo = _getDpMemo(this);
        const cache = memo.preview;
        if (cache && cache.cid === cid && cache.locKey === locKey && cache.from === from && cache.to === to && cache.filter === filter && cache.q === q && cache.items === items && cache.reports === reports && cache.len === reports.length && (now - cache.ts) < 250) {
            if (this.dailyProgressExportEditMode) this._dpExportEditItems = { key: editKey, items: cache.result };
            return cache.result;
        }
        const totalsMap = this._getDailyProgressExportTotalsMap();
        const result = items.filter(it => {
            if (q) {
                const matches = String(it.name || '').toLowerCase().includes(q) ||
                    String(it.code || '').toLowerCase().includes(q);
                if (!matches) return false;
            }
            if (filter === 'all') return true;
            const stock = this.getDailyProgressItemStock(it, to);
            const totalRangeConsumed = totalsMap.get(String(it.id)) || 0;
            if (filter === 'issued') {
                return (stock && stock.totalIssued > 0);
            }
            // default 'active': either has stock issued or has consumption in this date range
            return (stock && stock.totalIssued > 0) || totalRangeConsumed > 0;
        });
        memo.preview = { cid, locKey, from, to, filter, q, items, reports, len: reports.length, ts: now, result };
        if (this.dailyProgressExportEditMode) this._dpExportEditItems = { key: editKey, items: result };
        return result;
    },

    getDailyProgressExportNetIssueTotal() {
        const items = this.getDailyProgressExportPreviewItems();
        const asOf = this.dailyProgressExportTo || this.dailyProgressDate;
        const seen = new Set();
        let total = 0;
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const code = String(it && it.code || '').trim();
            const dedupKey = code ? ('code:' + code) : ('id:' + (it && it.id));
            if (seen.has(dedupKey)) continue;
            seen.add(dedupKey);
            const st = this.getDailyProgressItemStock(it, asOf);
            total += Number(st && st.totalIssued) || 0;
        }
        return Math.round(total * 1000) / 1000;
    },

    getDailyProgressExportRangeConsumedTotal() {
        const items = this.getDailyProgressExportPreviewItems();
        let total = 0;
        for (let i = 0; i < items.length; i++) {
            total += Number(this.getDailyProgressExportItemTotal(items[i].id)) || 0;
        }
        return Math.round(total * 1000) / 1000;
    },

    setDailyProgressHistoryPreset(preset) {
        const localYmd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const now = new Date();
        const today = this.todayDateStr || localYmd(now);
        if (preset === 'today') {
            this.dailyProgressHistoryFrom = today;
            this.dailyProgressHistoryTo = today;
        } else if (preset === 'last7') {
            const f = new Date(now);
            f.setDate(now.getDate() - 6);
            this.dailyProgressHistoryFrom = localYmd(f);
            this.dailyProgressHistoryTo = today;
        } else if (preset === 'month') {
            this.dailyProgressHistoryFrom = today.slice(0, 8) + '01';
            this.dailyProgressHistoryTo = today;
        } else {
            this.dailyProgressHistoryFrom = '';
            this.dailyProgressHistoryTo = '';
        }
    },

    openDailyProgressExportTab() {
        const fullRange = this._getDailyProgressFullDateRange(this.dailyProgressContractorId, this.dailyProgressLocationId);
        if (fullRange && fullRange.from && fullRange.to) {
            this.dailyProgressExportFrom = fullRange.from;
            this.dailyProgressExportTo = fullRange.to;
        } else {
            this.setDailyProgressExportRange('current_month');
        }
        this.dailyProgressTab = 'download';
    },

    openDailyProgressAddRowModal() {
        const openModal = () => {
            this.dailyProgressNewItemForm = { code: '', name: '', unit: 'No' };
            this.dailyProgressModal = 'addItem';
        };
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(openModal)) return;
        openModal();
    },

    addDailyProgressCustomItem() {
        const form = this.dailyProgressNewItemForm || {};
        const name = String(form.name || '').trim();
        const unit = String(form.unit || '').trim() || 'No';
        const code = String(form.code || '').trim();
        if (!name) {
            this.showToast('Enter a material description.', 'Alert');
            return;
        }
        const currentItems = this.dailyProgressSeedItems || [];
        const maxRow = currentItems.reduce((m, it) => Math.max(m, Number(it.row) || 0), 415);
        const newItem = { id: 'custom_' + Date.now(), row: maxRow + 1, code, name, unit, custom: true };
        const existingCustom = (this.dailyProgressData && Array.isArray(this.dailyProgressData.customItems)) ? this.dailyProgressData.customItems : [];
        this.dailyProgressData = { ...(this.dailyProgressData || { contractors: [], reports: [], issues: [] }), customItems: [...existingCustom, newItem] };
        if (typeof BillingStorage !== 'undefined' && typeof BillingStorage.setItem === 'function') {
            BillingStorage.setItem('billing_daily_progress', this.dailyProgressData).catch(() => { });
        }
        this.dailyProgressModal = '';
        this.showToast(`Material "${name}" was added to the sheet.`, 'Check');
    },

    async toggleDailyProgressExportEditMode() {
        if (this.dailyProgressBusy) return false;
        if (this.dailyProgressExportEditMode) {
            this.commitDailyProgressExportInput();
            if (typeof this.$nextTick === 'function') await this.$nextTick();
            if (this.dailyProgressExportDirtyDates && this.dailyProgressExportDirtyDates.length) {
                return this.saveDailyProgressExportEdits();
            } else {
                this.dailyProgressExportEditMode = false;
            }
            return;
        }
        const enable = () => {
            this.dailyProgressExportSaveError = '';
            this._dpExportEditItems = null;
            this.dailyProgressExportEditMode = true;
        };
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(enable)) return;
        enable();
    },

    commitDailyProgressExportInput() {
        const input = typeof document !== 'undefined' ? document.activeElement : null;
        if (input && input.classList.contains('dp-excel-edit-input')) input.blur();
    },

    async handleDailyProgressExportKeydown(event) {
        const input = event.target;
        if (!input || !input.classList.contains('dp-excel-edit-input') || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
        const directions = { Enter: [event.shiftKey ? -1 : 1, 0], ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1], Tab: [0, event.shiftKey ? -1 : 1] };
        const direction = directions[event.key];
        if (!direction) return;
        const table = input.closest('table');
        const rows = Array.from(table.querySelectorAll('tbody tr')).filter(row => row.querySelector('.dp-excel-edit-input'));
        const rowIndex = rows.indexOf(input.closest('tr'));
        const column = Array.from(rows[rowIndex].querySelectorAll('.dp-excel-edit-input')).indexOf(input);
        let nextRow = rowIndex + direction[0], nextColumn = column + direction[1];
        if (event.key === 'Tab') {
            if (nextColumn >= rows[rowIndex].querySelectorAll('.dp-excel-edit-input').length) { nextRow++; nextColumn = 0; }
            else if (nextColumn < 0 && nextRow > 0) { nextRow--; nextColumn = rows[nextRow].querySelectorAll('.dp-excel-edit-input').length - 1; }
            // At the sheet boundary let Tab reach the surrounding controls.
            if (nextRow < 0 || nextRow >= rows.length || nextColumn < 0) { input.blur(); return; }
        }
        event.preventDefault();
        input.blur();
        if (typeof this.$nextTick === 'function') await this.$nextTick();
        const updatedRows = Array.from(table.querySelectorAll('tbody tr')).filter(row => row.querySelector('.dp-excel-edit-input'));
        const target = updatedRows[nextRow]?.querySelectorAll('.dp-excel-edit-input')[nextColumn] || input;
        if (target.disabled) return;
        target.focus({ preventScroll: true });
        target.select();
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    },

    _mutateExportReport(date, mutator) {
        if (this.dailyProgressBusy) return;
        if (typeof this.invalidateDailyProgressReads === 'function') this.invalidateDailyProgressReads();
        this.dailyProgressExportSaveError = '';
        const cid = this.dailyProgressContractorId;
        const locKey = this.dailyProgressLocationKey(this.dailyProgressLocationId);
        const normD = this.normalizeDailyProgressDate(date) || date;
        const reports = [...((this.dailyProgressData && this.dailyProgressData.reports) || [])];
        const existing = this.getDailyProgressDayReport(normD);
        const idx = existing ? reports.indexOf(existing) : -1;
        const base = idx >= 0 ? { ...reports[idx], quantities: { ...(reports[idx].quantities || {}) }, manpower: { ...(reports[idx].manpower || {}) } } : {
            contractorId: cid, date: normD, locationId: locKey, locationName: this.dailyProgressLocationName(),
            quantities: {}, manpower: { leader: 0, skilled: 0, unskilled: 0, tractor: 0, augur: 0, room: 0 }, remarks: '', version: 0
        };
        mutator(base);
        if (idx >= 0) reports[idx] = base;
        else reports.push(base);
        this.dailyProgressData = { ...(this.dailyProgressData || { contractors: [], reports: [], issues: [] }), reports };
        const dirty = new Set(this.dailyProgressExportDirtyDates || []);
        dirty.add(normD);
        this.dailyProgressExportDirtyDates = Array.from(dirty);
    },

    setDailyProgressExportCellQty(itemId, date, rawVal) {
        const val = Math.max(0, Number(rawVal) || 0);
        this._mutateExportReport(date, rep => {
            const item = this.dailyProgressSeedItems?.find(row => String(row.id) === String(itemId));
            for (const id of item?.quantityIds || []) delete rep.quantities[id];
            if (val > 0) rep.quantities[itemId] = val;
            else delete rep.quantities[itemId];
        });
    },

    setDailyProgressExportManpower(key, date, rawVal) {
        const val = Math.max(0, Math.round(Number(rawVal) || 0));
        this._mutateExportReport(date, rep => {
            rep.manpower[key] = val;
        });
    },

    async saveDailyProgressExportEdits() {
        if (this.dailyProgressBusy) return false;
        this.commitDailyProgressExportInput();
        if (typeof this.$nextTick === 'function') await this.$nextTick();
        const dates = [...(this.dailyProgressExportDirtyDates || [])];
        if (!dates.length) return;
        const cid = this.dailyProgressContractorId;
        const locationId = this.dailyProgressLocationKey(this.dailyProgressLocationId);
        const locationName = this.dailyProgressLocationName();
        const saveAction = async () => {
            if (this.dailyProgressBusy) return false;
            this.dailyProgressExportSaveError = '';
            if (typeof this.invalidateDailyProgressReads === 'function') this.invalidateDailyProgressReads();
            if (typeof this.startTaskProgress === 'function') this.startTaskProgress('Saving Export Sheet Edits', `0 / ${dates.length} dates...`, 10);
            this.dailyProgressBusy = true;
            let saved = 0;
            try {
                for (const dt of dates) {
                    const rep = this.getDailyProgressDayReport(dt);
                    if (!rep) throw new Error(dt + ': Edited report missing. Changes are pending.');
                    let status = await this.dailyProgressRequest('claim', { contractorId: cid, date: dt, locationId });
                    if (status && status.state === 'final') {
                        await this.dailyProgressRequest('reopen', { contractorId: cid, date: dt, locationId });
                        status = await this.dailyProgressRequest('claim', { contractorId: cid, date: dt, locationId });
                    }
                    if (!status || !status.editable) throw new Error(dt + ': Another editor is working on this entry. Your changes are pending.');
                    const requestId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
                        ? crypto.randomUUID()
                        : ('exp_' + Date.now() + '_' + Math.random().toString(36).slice(2));
                    const res = await this.dailyProgressRequest('report', {
                        contractorId: cid, date: dt, locationId, locationName,
                        report: {
                            contractorId: cid, date: dt, locationId, locationName,
                            quantities: rep.quantities || {}, manpower: rep.manpower || {}, remarks: rep.remarks || ''
                        },
                        version: Number(status && status.version) || 0,
                        epoch: Number(status && status.epoch) || 0,
                        requestId,
                        final: true
                    });
                    if (!res || res.success === false) throw new Error(dt + ': The server did not confirm the save.');
                    if (res) {
                        const reports = [...((this.dailyProgressData && this.dailyProgressData.reports) || [])];
                        const idx = reports.indexOf(rep);
                        const updated = {
                            ...(idx >= 0 ? reports[idx] : rep),
                            ...(res.report || {}),
                            contractorId: cid, date: dt, locationId, locationName,
                            version: res.version || (idx >= 0 ? reports[idx].version : rep.version),
                            state: res.state || 'final'
                        };
                        if (idx >= 0) reports[idx] = updated;
                        else reports.push(updated);
                        this.dailyProgressData = { ...this.dailyProgressData, reports };
                    }
                    saved++;
                    this.dailyProgressExportDirtyDates = (this.dailyProgressExportDirtyDates || []).filter(date => date !== dt);
                    if (typeof this.updateTaskProgress === 'function') this.updateTaskProgress(Math.round((saved / dates.length) * 95), `${saved} / ${dates.length} dates saved...`);
                }
                this.dailyProgressExportDirtyDates = [];
                this.dailyProgressExportEditMode = false;
                this._dpStockMemo = null;
                this._dpMemo = null;
                if (typeof BillingStorage !== 'undefined' && typeof BillingStorage.setItem === 'function') {
                    await BillingStorage.setItem('billing_daily_progress', this.dailyProgressData).catch(() => { });
                }
                if (dates.includes(this.dailyProgressDate)) {
                    this.loadDailyProgressReportForDate(this.dailyProgressDate);
                }
                this.showToast(`Changes saved for ${saved} dates.`, 'Check');
                return true;
            } catch (error) {
                this.dailyProgressExportSaveError = `${saved} / ${dates.length} dates saved. ${error.message || 'Save failed.'} Other changes are pending. Retry Save.`;
                this.showToast(this.dailyProgressExportSaveError, 'Alert');
                return false;
            } finally {
                this.dailyProgressBusy = false;
                if (typeof this.finishTaskProgress === 'function') this.finishTaskProgress();
            }
        };
        if (typeof this.runDailyProgressAdmin === 'function') {
            return this.runDailyProgressAdmin(saveAction);
        }
        return saveAction();
    },

    setDailyProgressExportRange(rangeType) {
        this.dailyProgressExportPreset = rangeType;
        const localYmd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const now = new Date();
        const today = this.todayDateStr || localYmd(now);
        const [tYear, tMonth, tDay] = today.split('-').map(Number);
        const baseDate = new Date(tYear, tMonth - 1, tDay);

        if (rangeType === 'today') {
            this.dailyProgressExportFrom = today;
            this.dailyProgressExportTo = today;
        } else if (rangeType === 'yesterday') {
            const y = new Date(baseDate);
            y.setDate(y.getDate() - 1);
            const yStr = localYmd(y);
            this.dailyProgressExportFrom = yStr;
            this.dailyProgressExportTo = yStr;
        } else if (rangeType === 'this_week') {
            const dayOfWeek = baseDate.getDay(); // 0=Sun..6=Sat
            const diffToMonday = dayOfWeek === 0 ? -6 : (1 - dayOfWeek);
            const monday = new Date(baseDate);
            monday.setDate(monday.getDate() + diffToMonday);
            this.dailyProgressExportFrom = localYmd(monday);
            this.dailyProgressExportTo = today;
        } else if (rangeType === 'current_month' || rangeType === 'this_month') {
            this.dailyProgressExportFrom = `${tYear}-${String(tMonth).padStart(2, '0')}-01`;
            this.dailyProgressExportTo = today;
        } else if (rangeType === 'prev_month' || rangeType === 'last_month') {
            const prev = new Date(tYear, tMonth - 2, 1);
            const pYear = prev.getFullYear();
            const pMonth = String(prev.getMonth() + 1).padStart(2, '0');
            const pLastDay = new Date(pYear, prev.getMonth() + 1, 0).getDate();
            this.dailyProgressExportFrom = `${pYear}-${pMonth}-01`;
            this.dailyProgressExportTo = `${pYear}-${pMonth}-${String(pLastDay).padStart(2, '0')}`;
        } else if (rangeType === 'all_time') {
            const fullRange = this._getDailyProgressFullDateRange(this.dailyProgressContractorId, this.dailyProgressLocationId);
            if (fullRange && fullRange.from && fullRange.to) {
                this.dailyProgressExportFrom = fullRange.from;
                this.dailyProgressExportTo = fullRange.to;
            } else {
                this.dailyProgressExportFrom = today;
                this.dailyProgressExportTo = today;
            }
        } else if (rangeType === 'last7') {
            const d7 = new Date(baseDate);
            d7.setDate(d7.getDate() - 6);
            this.dailyProgressExportFrom = localYmd(d7);
            this.dailyProgressExportTo = today;
        } else if (rangeType === 'last30') {
            const d30 = new Date(baseDate);
            d30.setDate(d30.getDate() - 29);
            this.dailyProgressExportFrom = localYmd(d30);
            this.dailyProgressExportTo = today;
        }
    },

    formatShortDayHeader(dateStr) {
        if (!dateStr) return '';
        const parts = dateStr.split('-');
        if (parts.length === 3) {
            const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const mIdx = parseInt(parts[1], 10) - 1;
            return `${parts[2]}-${monthNames[mIdx] || parts[1]}`;
        }
        return dateStr;
    },

    selectDailyProgressShareContractor(c) {
        this.dailyProgressShareSelectedContractor = c;
    },

    async copyDailyProgressShareUrl(url) {
        const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
        let copied = false;
        try {
            copied = window.BillingShareLink ? await window.BillingShareLink.copy(url, { clipboard })
                : clipboard?.writeText ? await Promise.resolve(clipboard.writeText(url)).then(() => true, () => false) : false;
        } catch (_) { }
        if (!copied) {
            const select = () => { const field = this.$refs?.dpShareUrlInput; if (field) { field.focus(); field.select(); } };
            if (typeof this.$nextTick === 'function') this.$nextTick(select); else select();
        }
        if (typeof this.showToast === 'function') this.showToast(copied ? 'Share link copied.' : 'Copy the link from the field using Ctrl+C.', copied ? 'success' : 'Alert');
        return copied;
    },

    getDailyProgressContractorShareUrl(cid) {
        const origin = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : '';
        return `${origin}/daily-progress.html?contractor=${encodeURIComponent(cid)}${this.dailyProgressLocationQuery(cid)}`;
    },

    getDailyProgressContractorWhatsappUrl(c) {
        const url = this.getDailyProgressContractorShareUrl(c.id);
        const text = `*Daily Progress Entry Link*\nContractor: ${c.name || ''}\nOpens today\'s work date (IST)\nLink: ${url}`;
        return `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    },

    openDailyProgressShareModal() {
        this.dailyProgressShareSelectedContractor = this.dailyProgressActiveContractor;
        this.dailyProgressShareSearch = '';
        this.dailyProgressModal = 'share';
        if (typeof this.$nextTick === 'function') {
            this.$nextTick(() => {
                if (this.$refs.dpShareSearchInput) {
                    this.$refs.dpShareSearchInput.focus();
                }
            });
        }
    },

    copyDailyProgressExcelShareLink() {
        const cid = this.dailyProgressContractorId || this.selectedContractorId || '';
        if (!cid) return this.showToast('Select a contractor first.', 'Alert');
        const params = new URLSearchParams({ contractor: cid, tab: 'download', from: this.dailyProgressExportFrom || '', to: this.dailyProgressExportTo || '', location: this.dailyProgressLocationKey(this.dailyProgressLocationId) });
        return this.copyDailyProgressShareUrl(window.location.origin + '/daily-progress.html?' + params.toString());
    },
    copyDailyProgressShareLink() {
        this.openDailyProgressShareModal();
        const cid = this.dailyProgressContractorId || this.selectedContractorId || (this.dailyProgressActiveContractor && this.dailyProgressActiveContractor.id) || '';
        const url = this.getDailyProgressContractorShareUrl(cid);

        return this.copyDailyProgressShareUrl(url);
    }
};

// Both share portals use the admin workbook renderer and template.
window.DailyProgressModule.downloadSharedExcel = async function (options) {
    const contractor = options.contractor || {};
    const ctx = Object.assign({}, window.DailyProgressModule, {
        dailyProgressDirty: !!options.dirty, dailyProgressContractorId: contractor.id,
        dailyProgressLocationId: options.locationId, dailyProgressExportFrom: options.from,
        dailyProgressExportTo: options.to, dailyProgressExportFilter: options.filter || 'active',
        dailyProgressExportItems: options.items || [], dailyProgressExportFetch: options.fetch,
        dailyProgressExportRequireFresh: true,
        dailyProgressData: { contractors: [contractor], reports: options.reports || [] },
        getDailyProgressExportFeederName: () => options.feederName || '',
        dailyProgressLocationName: () => options.locationName || '',
        getDailyProgressItemStock: options.getStock || (() => null),
        getDailyProgressExportMaterialMetadata: options.getMaterial,
        showToast: options.showToast || (() => {})
    });
    options.onBusy?.(true);
    try { return await ctx.downloadDailyProgressExcel(); }
    finally { options.onBusy?.(false); }
};
