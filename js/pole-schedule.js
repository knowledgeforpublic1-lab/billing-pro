/**
 * @file Pole Schedule Module
 * @description Dedicated module for managing 11 KV Pole Schedules (Activity 907 & Activity 922),
 * location-wise quantity entries, formula evaluation, SAP code mappings, and Excel export.
 * 
 * @module PoleScheduleModule
 * @since v2.0
 */

window.PoleScheduleModule = {
    isDepartmentalPoleSchedule(key) {
        const k = String(key || this.selectedPoleScheduleKey || '907');
        const schedule = this.poleSchedules?.[k] || window.defaultPoleSchedules?.[k];
        return /^dept_/i.test(k) || !!schedule?.isDepartmental;
    },
    getPoleScheduleActivityKey(key) {
        const raw = String(key || this.selectedPoleScheduleKey || '907');
        if (window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, raw)) return '';
        const defaults = window.defaultActivities || (typeof defaultActivities !== 'undefined' ? defaultActivities : {});
        return Object.keys(defaults).find(k => k.toLowerCase() === raw.toLowerCase()) ||
            Object.keys(this.activities || {}).find(k => k.toLowerCase() === raw.toLowerCase() && this.activities[k]?.materials?.length) || raw;
    },

    getPoleScheduleActivityMaterials(key) {
        const k = window.PoleScheduleModule.getPoleScheduleActivityKey.call(this, key);
        if (!k) return [];
        return (this.activities && this.activities[k] && this.activities[k].materials) || [];
    },

    getPoleScheduleActivityLink(item, key) {
        if (window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, key)) return '';
        if (item.activityMaterialNo !== undefined && item.activityMaterialNo !== null) return String(item.activityMaterialNo);
        const activityKey = window.PoleScheduleModule.getPoleScheduleActivityKey.call(this, key);
        if (activityKey === '1220' && window.PoleScheduleModule.isPoleScheduleConcreteItem.call(this, item)) {
            const targets = window.PoleScheduleModule.getPoleScheduleActivityMaterials.call(this, key).filter(row => window.PoleScheduleModule.isPoleScheduleConcreteItem.call(this, row));
            if (targets.length === 1) return String(targets[0].no);
        }
        // Only unambiguous component links are supplied here. Shared clamps need
        // an explicit choice instead of being copied to several assemblies.
        if (activityKey !== '907') return '';
        const links = {
            'Side Clamp for 11 KV V-Cross Arm (Extension)': '5',
            'Side Clamp for Guarding Channel': '3',
            'Side Clamp for Top Clit (Extension)': '6',
            'Sleve Joints': '12'
        };
        const target = links[item.desc];
        const expected = { '3': /guarding/i, '5': /cross\s*arm/i, '6': /top\s*(fitting|cleat)/i, '12': /sleeve\s*joints/i };
        const row = window.PoleScheduleModule.getPoleScheduleActivityMaterials.call(this, key).find(m => String(m.no) === target);
        return row && expected[target].test(row.desc || '') ? target : '';
    },

    setPoleScheduleActivityLink(index, value) {
        if (this.isFinalized) return;
        const k = this.selectedPoleScheduleKey || '907';
        if (window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, k)) return;
        const item = this.poleSchedules?.[k]?.materials?.[index];
        if (!item || item.isSection || item.isSpan) return;
        if (value && !this.getPoleScheduleActivityMaterials(k).some(m => String(m.no) === String(value))) return;
        if (value) item.activityMaterialNo = String(value);
        else delete item.activityMaterialNo;
        this.poleSchedules = { ...this.poleSchedules };
        this.syncPoleScheduleToBillingAndReconciliation(k);
        if (typeof this.captureContractorMapping === 'function') this.captureContractorMapping();
        this.saveToStorage();
        if (typeof this.persistContractorMapping === 'function') this.persistContractorMapping(true);
    },

    getPoleScheduleTransferData(key, schedule, locations) {
        const sourceKeys = new Set([key, ...Object.keys(this.poleScheduleQuantities || {}).filter(k => k.toLowerCase() === key.toLowerCase())]);
        if (sourceKeys.size === 1) return { schedule, locations, quantities: this.poleScheduleQuantities?.[key] };
        const materials = [], locs = [], matrix = {};
        for (const source of sourceKeys) {
            const sched = source === key ? schedule : this.poleSchedules?.[source];
            const quantities = this.poleScheduleQuantities?.[source];
            if (!sched || !Array.isArray(sched.materials) || !quantities) continue;
            const offset = materials.length;
            materials.push(...sched.materials);
            const sourceLocations = (source === key ? locations : this.poleScheduleLocations?.[source]) || [];
            const indexes = new Set([...sourceLocations.keys(), ...Object.keys(quantities)]);
            for (const index of indexes) {
                const values = quantities[index];
                const loc = sourceLocations[index] || { name: 'Location ' + (Number(index) + 1) };
                let dest = locs.findIndex(l => l.name === loc.name);
                if (dest < 0) { dest = locs.length; locs.push({ ...loc }); matrix[dest] = {}; }
                for (const [row, value] of Object.entries(values || {})) matrix[dest][offset + Number(row)] = value;
            }
        }
        if (!materials.length) return { schedule, locations, quantities: this.poleScheduleQuantities?.[key] };
        return { schedule: { ...schedule, materials }, locations: locs, quantities: matrix };
    },

    getPoleScheduleRateLink(item, scheduleKey) {
        const sourceKey = String(scheduleKey || this.selectedPoleScheduleKey || '907').replace(/^PS\s*/i, '').trim();
        if (window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, sourceKey)) return { status: 'departmental', rate: null, activityKey: '', code: '' };
        const key = window.PoleScheduleModule.getPoleScheduleActivityKey.call(this, sourceKey);
        if (!item || item.isSection || item.isSpan) return { status: 'not-applicable', rate: null, activityKey: key, code: '' };
        if (window.PoleScheduleModule.isPoleScheduleConcreteBreakdownItem.call(this, item)) return { status: 'breakdown', rate: null, activityKey: key, code: '' };
        const cleanCode = code => String(code || '').trim().replace(/^\[([^\]]+)\].*$/, '$1').toUpperCase();
        const codesFor = material => {
            const codes = new Set();
            (Array.isArray(material && material.sapItems) ? material.sapItems : []).forEach(s => {
                const code = cleanCode(s && s.code);
                if (code && !['N/A', 'NA', '—', '-'].includes(code)) codes.add(code);
            });
            String(material && material.itemCode || '').split(/[,|]/).forEach(raw => {
                const code = cleanCode(raw);
                if (code && !['N/A', 'NA', '—', '-'].includes(code)) codes.add(code);
            });
            return codes;
        };
        const scheduleCodes = codesFor(item);
        const explicitLink = window.PoleScheduleModule.getPoleScheduleActivityLink.call(this, item, sourceKey);
        if (!scheduleCodes.size && !explicitLink) return { status: 'unmapped', rate: null, activityKey: key, code: '' };
        const activity = this.activities && this.activities[key];
        if (!activity || !Array.isArray(activity.materials)) return { status: 'activity-missing', rate: null, activityKey: key, code: [...scheduleCodes].join(', ') };

        let candidates = activity.materials.filter(source => {
            if (!source || source.isSection || source.isSpan) return false;
            if (explicitLink) return String(source.no) === explicitLink;
            const sourceCodes = codesFor(source);
            if (sourceCodes.size < scheduleCodes.size) return false;
            return [...scheduleCodes].every(code => sourceCodes.has(code));
        });
        if (!candidates.length && !explicitLink) {
            const normalize = desc => String(desc || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            const desc = normalize(item.desc);
            candidates = activity.materials.filter(source => !source.isSection && !source.isSpan && desc && normalize(source.desc) === desc);
        }
        if (!candidates.length) return { status: 'no-match', rate: null, activityKey: key, code: [...scheduleCodes].join(', ') };
        const exactCandidates = candidates.filter(source => codesFor(source).size === scheduleCodes.size);
        const preferredCandidates = exactCandidates.length ? exactCandidates : candidates;
        if (preferredCandidates.length !== 1) return { status: 'ambiguous', rate: null, activityKey: key, code: [...scheduleCodes].join(', '), count: preferredCandidates.length };
        const source = preferredCandidates[0];
        const value = Number(typeof this.evalFormula === 'function' ? this.evalFormula(source.rate) : source.rate);
        if (!Number.isFinite(value) || value < 0) return { status: 'invalid-rate', rate: null, activityKey: key, code: [...scheduleCodes].join(', '), source };
        const sourceCodes = codesFor(source);
        const schedule = (this.poleSchedules && this.poleSchedules[sourceKey]) ||
            (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[sourceKey]);
        const scheduleRows = (schedule && Array.isArray(schedule.materials) ? schedule.materials : []).filter(row => {
            if (!row || row.isSection || row.isSpan) return false;
            const rowCodes = codesFor(row);
            return rowCodes.size > 0 && [...rowCodes].every(code => sourceCodes.has(code));
        });
        const exactScheduleRows = scheduleRows.filter(row => codesFor(row).size === sourceCodes.size);
        const splitRows = exactScheduleRows.length ? exactScheduleRows : scheduleRows;
        const scheduleMatchCount = Math.max(1, splitRows.length);
        const isSplit = scheduleMatchCount > 1;
        const linkedRate = isSplit ? value / scheduleMatchCount : value;
        return {
            status: 'linked',
            rate: linkedRate,
            activityKey: key,
            code: [...scheduleCodes].join(', '),
            source,
            sourceRate: value,
            sourceCodeCount: sourceCodes.size,
            scheduleMatchCount,
            isSplit
        };
    },

    getPoleScheduleCachedRateLink(item, scheduleKey) {
        const key = scheduleKey || this.selectedPoleScheduleKey || '907';
        if (key === (this.selectedPoleScheduleKey || '907') && Array.isArray(this.currentPoleScheduleRateLinks)) {
            const index = Number.isInteger(item && item.origIndex) ? item.origIndex : this.getCurrentPoleSchedule().materials.indexOf(item);
            if (index >= 0 && this.currentPoleScheduleRateLinks[index]) return this.currentPoleScheduleRateLinks[index];
        }
        return this.getPoleScheduleRateLink(item, key);
    },

    getPoleScheduleRateValue(item, scheduleKey) {
        const link = window.PoleScheduleModule.getPoleScheduleCachedRateLink.call(this, item, scheduleKey);
        if (link.status === 'linked') return link.rate;
        // Fixed departmental rates must never become a normal activity's rate.
        if (link.status !== 'departmental') return 0;
        const r = Number(item && (typeof this.evalFormula === 'function' ? this.evalFormula(item.rate) : item.rate));
        return (Number.isFinite(r) && r > 0) ? r : 0;
    },

    getCurrentPoleSchedule() {
        const key = this.selectedPoleScheduleKey || '907';
        if (this.poleSchedules && this.poleSchedules[key]) {
            return this.poleSchedules[key];
        }
        if (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[key]) {
            return defaultPoleSchedules[key];
        }
        return { title: 'Pole Schedule', materials: [] };
    },

    getPoleScheduleMaterials() {
        const s = this.getCurrentPoleSchedule();
        return (s && s.materials) ? s.materials : [];
    },

    getFilteredPoleScheduleMaterials() {
        const mats = this.getPoleScheduleMaterials();
        const q = (this.poleScheduleSearchQuery || '').trim().toLowerCase();
        const qtyFilter = this.poleScheduleFilterQty || 'ALL';
        const sapFilter = this.poleScheduleFilterSap || 'ALL';
        const unitFilter = (this.poleScheduleFilterUnit || 'ALL').trim().toUpperCase();
        const colFilters = this.poleScheduleColumnFilters || {};
        const sortCol = this.poleScheduleSortCol;
        const sortDir = this.poleScheduleSortDir || 'asc';

        const isFiltering = !!(q || qtyFilter !== 'ALL' || sapFilter !== 'ALL' || unitFilter !== 'ALL' || Object.values(colFilters).some(v => v && String(v).trim()));

        // Map items with origIndex
        const mapped = mats.map((m, idx) => Object.assign({}, m, { origIndex: idx }));

        if (!isFiltering && !sortCol) {
            return mapped;
        }

        // Filter items
        let filtered = mapped.filter(m => {
            if (m.isSection) return true; // section header handled below

            // 1. Text Search query (Item No, SAP Code, Description, SAP Description, Unit, composite sapItems)
            if (q) {
                const code = String(m.itemCode || '').toLowerCase();
                const desc = String(m.desc || '').toLowerCase();
                const sapDesc = String(m.sapDescription || '').toLowerCase();
                const no = String(m.no || '').toLowerCase();
                const unit = String(m.unit || '').toLowerCase();
                let sapExtra = '';
                if (Array.isArray(m.sapItems)) {
                    sapExtra = m.sapItems.map(s => String(s.code || '') + ' ' + String(s.desc || '')).join(' ').toLowerCase();
                }
                if (!code.includes(q) && !desc.includes(q) && !sapDesc.includes(q) && !no.includes(q) && !unit.includes(q) && !sapExtra.includes(q)) {
                    return false;
                }
            }

            // 2. Quantity Filter
            const totQty = this.getPoleScheduleItemTotalQty(m.origIndex);
            if (qtyFilter === 'WITH_QTY') {
                if (totQty <= 0) return false;
            } else if (qtyFilter === 'ZERO_QTY') {
                if (totQty > 0) return false;
            }

            // 3. SAP Mapping Filter
            const hasSap = !!(m.itemCode && String(m.itemCode).trim());
            if (sapFilter === 'MAPPED') {
                if (!hasSap) return false;
            } else if (sapFilter === 'UNMAPPED') {
                if (hasSap) return false;
            }

            // 4. Unit Filter
            if (unitFilter !== 'ALL') {
                const mUnit = String(m.unit || '').trim().toUpperCase();
                if (mUnit !== unitFilter) return false;
            }

            // 5. Individual Column Filters
            if (colFilters.itemNo && String(m.no || '').toLowerCase().indexOf(String(colFilters.itemNo).toLowerCase()) === -1) return false;
            if (colFilters.itemCode && String(m.itemCode || '').toLowerCase().indexOf(String(colFilters.itemCode).toLowerCase()) === -1) return false;
            if (colFilters.desc && String(m.desc || '').toLowerCase().indexOf(String(colFilters.desc).toLowerCase()) === -1) return false;
            if (colFilters.unit && String(m.unit || '').toLowerCase().indexOf(String(colFilters.unit).toLowerCase()) === -1) return false;
            if (colFilters.totalQty) {
                const cf = String(colFilters.totalQty).trim();
                if (cf === '>0' && totQty <= 0) return false;
                if (cf === '=0' && totQty > 0) return false;
                if (!isNaN(parseFloat(cf)) && Math.abs(totQty - parseFloat(cf)) > 0.001) return false;
            }
            if (colFilters.rate) {
                const cr = String(colFilters.rate).trim();
                const r = this.getPoleScheduleRateValue(m);
                if (cr === '>0' && r <= 0) return false;
                if (cr === '=0' && r > 0) return false;
                if (!isNaN(parseFloat(cr)) && Math.abs(r - parseFloat(cr)) > 0.001) return false;
            }
            if (colFilters.amt100) {
                const ca = String(colFilters.amt100).trim();
                const a = this.getPoleScheduleItemAmount100(m, m.origIndex);
                if (ca === '>0' && a <= 0) return false;
                if (ca === '=0' && a > 0) return false;
            }

            return true;
        });

        // 6. Section Header Clean-up: If filtering is active, only show section headers that have at least 1 matching item underneath
        if (isFiltering) {
            const result = [];
            let currentSection = null;
            let sectionHasItems = false;

            filtered.forEach(item => {
                if (item.isSection) {
                    currentSection = item;
                    sectionHasItems = false;
                } else {
                    if (currentSection && !sectionHasItems) {
                        result.push(currentSection);
                        sectionHasItems = true;
                    }
                    result.push(item);
                }
            });
            filtered = result;
        }

        // 7. Column Sorting (if active)
        if (sortCol) {
            const nonSections = filtered.filter(m => !m.isSection);
            nonSections.sort((a, b) => {
                let vA, vB;
                if (sortCol === 'no') {
                    vA = parseFloat(a.no) || 0;
                    vB = parseFloat(b.no) || 0;
                } else if (sortCol === 'itemCode') {
                    vA = String(a.itemCode || '');
                    vB = String(b.itemCode || '');
                } else if (sortCol === 'desc') {
                    vA = String(a.desc || '').toLowerCase();
                    vB = String(b.desc || '').toLowerCase();
                } else if (sortCol === 'unit') {
                    vA = String(a.unit || '').toLowerCase();
                    vB = String(b.unit || '').toLowerCase();
                } else if (sortCol === 'totalQty') {
                    vA = this.getPoleScheduleItemTotalQty(a.origIndex);
                    vB = this.getPoleScheduleItemTotalQty(b.origIndex);
                } else if (sortCol === 'rate') {
                    vA = this.getPoleScheduleRateValue(a);
                    vB = this.getPoleScheduleRateValue(b);
                } else if (sortCol === 'amt100') {
                    vA = this.getPoleScheduleItemAmount100(a, a.origIndex);
                    vB = this.getPoleScheduleItemAmount100(b, b.origIndex);
                } else if (sortCol === 'amtStage1') {
                    vA = this.getPoleScheduleItemAmountStage1(a, a.origIndex);
                    vB = this.getPoleScheduleItemAmountStage1(b, b.origIndex);
                }
                if (vA < vB) return sortDir === 'asc' ? -1 : 1;
                if (vA > vB) return sortDir === 'asc' ? 1 : -1;
                return 0;
            });
            return nonSections;
        }

        return filtered;
    },

    getFilteredPoleScheduleTotals() {
        const mats = typeof this.getFilteredPoleScheduleMaterials === 'function' ? this.getFilteredPoleScheduleMaterials() : [];
        let totalQty = 0;
        let totalAmt100 = 0;
        let totalAmtStage1 = 0;
        mats.forEach(m => {
            if (!m.isSection && !m.isSpan) {
                const q = this.getPoleScheduleItemTotalQty(m.origIndex);
                totalQty += q;
                const amt100 = this.getPoleScheduleItemAmount100(m, m.origIndex);
                totalAmt100 += amt100;
                totalAmtStage1 += this.getPoleScheduleItemAmountStage1(m, m.origIndex);
            }
        });
        return {
            totalQty: Math.round(totalQty * 100) / 100,
            totalAmt100: Math.round(totalAmt100 * 100) / 100,
            totalAmtStage1: Math.round(totalAmtStage1 * 100) / 100,
            count: mats.filter(m => !m.isSection).length
        };
    },

    getPoleScheduleUniqueUnits() {
        const mats = this.getPoleScheduleMaterials();
        const set = new Set();
        mats.forEach(m => {
            if (!m.isSection && m.unit && String(m.unit).trim()) {
                set.add(String(m.unit).trim().toUpperCase());
            }
        });
        return ['ALL', ...Array.from(set).sort()];
    },

    resetPoleScheduleFilters() {
        this.poleScheduleSearchQuery = '';
        this.poleScheduleFilterQty = 'ALL';
        this.poleScheduleFilterSap = 'ALL';
        this.poleScheduleFilterUnit = 'ALL';
        this.poleScheduleColumnFilters = {};
        this.poleScheduleActiveFilterCol = null;
        this.poleScheduleSortCol = null;
        this.poleScheduleSortDir = 'asc';
        this.showToast('All filters reset (showing full schedule) 🔄', 'info');
    },

    togglePoleScheduleFilterCol(col) {
        if (this.poleScheduleActiveFilterCol === col) {
            this.poleScheduleActiveFilterCol = null;
        } else {
            this.poleScheduleActiveFilterCol = col;
        }
    },

    closePoleScheduleColFilter() {
        this.poleScheduleActiveFilterCol = null;
    },

    setPoleScheduleSort(col, dir) {
        this.poleScheduleSortCol = col;
        this.poleScheduleSortDir = dir || 'asc';
        this.poleScheduleActiveFilterCol = null;
    },

    clearPoleScheduleSort() {
        this.poleScheduleSortCol = null;
        this.poleScheduleSortDir = 'asc';
        this.poleScheduleActiveFilterCol = null;
    },

    setPoleScheduleColFilter(col, val) {
        if (!this.poleScheduleColumnFilters) this.poleScheduleColumnFilters = {};
        this.poleScheduleColumnFilters = Object.assign({}, this.poleScheduleColumnFilters, { [col]: val });
        this.poleScheduleActiveFilterCol = null;
    },

    clearPoleScheduleColFilter(col) {
        if (this.poleScheduleColumnFilters) {
            const updated = Object.assign({}, this.poleScheduleColumnFilters);
            delete updated[col];
            this.poleScheduleColumnFilters = updated;
        }
        this.poleScheduleActiveFilterCol = null;
    },

    // 🛡️ TSV formula-injection guard: Excel paste par "=..." jaisi string formula
    // ban jati hai. Leading =/+/-/@ ko space prefix se neutralize + tabs/newlines strip.
    tsvSafeCell(v) {
        if (typeof v !== 'string') return v;
        let s = v.replace(/[\t\r\n]+/g, ' ');
        if (/^[=+\-@]/.test(s)) s = ' ' + s;
        return s;
    },

    copyFilteredPoleScheduleToClipboard() {
        const ttsv = (v) => this.tsvSafeCell(v);
        const mats = (typeof this.getFilteredPoleScheduleMaterials === 'function' ? this.getFilteredPoleScheduleMaterials() : []).filter(m => !m.isSection);
        if (mats.length === 0) {
            this.showToast('No items to copy', '⚠️');
            return;
        }
        const locs = this.getPoleScheduleLocations();
        const header = ['Item No', 'SAP Code', 'Material Description', 'Unit'];
        locs.forEach(loc => header.push(ttsv(loc.name || 'Location')));
        header.push('Total Qty', 'Unit Rate', '100% Amount', (this.pctStage1 || 85) + '% Amount');

        const rows = [header.join('\t')];
        mats.forEach(m => {
            const r = [
                ttsv(m.no || ''),
                ttsv(m.itemCode || ''),
                ttsv(m.desc || ''),
                ttsv(m.unit || '')
            ];
            locs.forEach((_, lIdx) => {
                const q = this.getPoleScheduleCellQty(lIdx, m.origIndex);
                r.push(q !== '' && q !== null && q !== undefined ? q : '');
            });
            const totQty = this.getPoleScheduleItemTotalQty(m.origIndex);
            const amt100 = this.getPoleScheduleItemAmount100(m, m.origIndex);
            const amtStage1 = this.getPoleScheduleItemAmountStage1(m, m.origIndex);
            r.push(totQty > 0 ? totQty : '');
            r.push(this.getPoleScheduleRateValue(m));
            r.push(amt100 > 0 ? amt100 : '');
            r.push(amtStage1 > 0 ? amtStage1 : '');
            rows.push(r.join('\t'));
        });

        const text = rows.join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => {
                this.showToast('📋 ' + mats.length + ' Filtered items copied! Paste directly into Excel (Ctrl+V)', '✅');
            }).catch(() => {
                this.fallbackCopyToClipboard(text, mats.length);
            });
        } else {
            this.fallbackCopyToClipboard(text, mats.length);
        }
    },

    fallbackCopyToClipboard(text, count) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            this.showToast('📋 ' + count + ' Filtered items copied! Paste directly into Excel (Ctrl+V)', '✅');
        } catch (e) {
            this.showToast('Could not copy to clipboard', '❌');
        }
    },

    getPoleScheduleLocations(key) {
        const k = key || this.selectedPoleScheduleKey || '907';
        if (!this.poleScheduleLocations) this.poleScheduleLocations = {};
        if (!Array.isArray(this.poleScheduleLocations[k]) || this.poleScheduleLocations[k].length === 0) {
            if (!window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, k) && this.activityLocations && Array.isArray(this.activityLocations[k]) && this.activityLocations[k].length > 0) {
                this.poleScheduleLocations[k] = JSON.parse(JSON.stringify(this.activityLocations[k]));
            } else if (!window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, k) && this.locations && this.locations.length > 0) {
                this.poleScheduleLocations[k] = JSON.parse(JSON.stringify(this.locations));
            } else {
                this.poleScheduleLocations[k] = [{ name: 'Location 1' }];
            }
        }
        if (Array.isArray(this.poleScheduleLocations[k]) && this.poleScheduleLocations[k].length === 3) {
            const isDummyTrio = this.poleScheduleLocations[k][0].name === 'Ra-09 Bodhali' &&
                this.poleScheduleLocations[k][1].name === 'Ra-09 Gogaon' &&
                this.poleScheduleLocations[k][2].name === 'Ra-09 Nawegaon';
            if (isDummyTrio && !this.hasPoleScheduleQuantities(k)) {
                this.poleScheduleLocations[k] = [{ name: 'Location 1' }];
            }
        }
        return this.poleScheduleLocations[k];
    },

    ensurePoleScheduleQuantities(key) {
        const k = key || this.selectedPoleScheduleKey || '907';
        if (!this.poleScheduleQuantities) this.poleScheduleQuantities = {};
        if (!this.poleScheduleQuantities[k]) this.poleScheduleQuantities[k] = {};
        const locs = this.getPoleScheduleLocations(k);
        locs.forEach((loc, lIdx) => {
            if (!this.poleScheduleQuantities[k][lIdx]) {
                this.poleScheduleQuantities[k][lIdx] = {};
            }
        });
        return this.poleScheduleQuantities[k];
    },

    getPoleScheduleCellQty(lIdx, mIdx) {
        const k = this.selectedPoleScheduleKey || '907';
        if (!this.poleScheduleQuantities || !this.poleScheduleQuantities[k] || !this.poleScheduleQuantities[k][lIdx]) return '';
        const v = this.poleScheduleQuantities[k][lIdx][mIdx];
        return (v === undefined || v === null) ? '' : v;
    },

    setPoleScheduleCellQty(lIdx, mIdx, val, skipAutoConcrete = false) {
        const k = this.selectedPoleScheduleKey || '907';
        this.ensurePoleScheduleQuantities(k);
        this.poleScheduleQuantities[k][lIdx][mIdx] = val;

        // Auto-recalculate concreting if pole or stay item was changed
        const concreteCfg = (typeof this.getPoleScheduleConcretingConfig === 'function') ? this.getPoleScheduleConcretingConfig(k) : { autoPole: this.psAutoPole !== false, autoStay: this.psAutoStay !== false, autoMuffing: this.psAutoMuffing !== false };
        if (!skipAutoConcrete && (concreteCfg.autoPole || concreteCfg.autoStay || concreteCfg.autoMuffing)) {
            const sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
            if (sched && sched.materials && sched.materials[mIdx]) {
                const item = sched.materials[mIdx];
                if (typeof this.isPoleSchedulePoleItem === 'function' && typeof this.isPoleScheduleStayItem === 'function') {
                    if (this.isPoleSchedulePoleItem(item) || this.isPoleScheduleStayItem(item)) {
                        this.recalculatePoleScheduleLocationConcreting(k, lIdx);
                    }
                }
            }
        }

        // Vue 3 reactivity triggers
        this.poleScheduleQuantities[k] = { ...this.poleScheduleQuantities[k] };
        this.poleScheduleQuantities = { ...this.poleScheduleQuantities };
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(k);
        }
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.debouncedSave();
    },

    commitPoleScheduleCell(lIdx, mIdx, rawVal) {
        if (this.isFinalized) return;
        if (rawVal === '' || rawVal === null || rawVal === undefined) {
            this.setPoleScheduleCellQty(lIdx, mIdx, '');
            return '';
        }
        const str = String(rawVal).trim();
        let evaluated = str;
        if (typeof this.evalFormula === 'function') {
            evaluated = this.evalFormula(str);
        } else if (typeof this.evalGridFormula === 'function') {
            evaluated = this.evalGridFormula(str);
        }
        const num = Number(evaluated);
        const finalVal = (evaluated === '' || isNaN(num)) ? (isNaN(Number(str)) ? str : Number(str)) : (Math.round(num * 10000) / 10000);
        this.setPoleScheduleCellQty(lIdx, mIdx, finalVal);
        return finalVal;
    },

    onPoleScheduleQtyInput(lIdx, mIdx, event) {
        if (this.isFinalized) return;
        const val = event.target.value;
        this.setPoleScheduleCellQty(lIdx, mIdx, val);
    },

    onPoleScheduleQtyBlur(lIdx, mIdx, event) {
        if (!event || !event.target) return;
        const finalVal = this.commitPoleScheduleCell(lIdx, mIdx, event.target.value);
        if (finalVal !== undefined) {
            event.target.value = finalVal;
        }
        this.saveToStorage();
    },

    onPoleScheduleQtyChange(lIdx, mIdx, event) {
        this.onPoleScheduleQtyBlur(lIdx, mIdx, event);
    },

    handlePoleScheduleKeyNav(event, mIdx, lIdx, direction) {
        if (event && event.target) {
            this.onPoleScheduleQtyBlur(lIdx, mIdx, event);
        }
        let targetMIdx = mIdx;
        let targetLIdx = lIdx;
        const mats = this.getPoleScheduleMaterials();
        const locs = this.getPoleScheduleLocations();

        if (direction === 'down') {
            targetMIdx = mIdx + 1;
            while (targetMIdx < mats.length && mats[targetMIdx].isSection) targetMIdx++;
        } else if (direction === 'up') {
            targetMIdx = mIdx - 1;
            while (targetMIdx >= 0 && mats[targetMIdx].isSection) targetMIdx--;
        } else if (direction === 'right') {
            targetLIdx = lIdx + 1;
            if (targetLIdx >= locs.length) {
                targetLIdx = 0;
                targetMIdx = mIdx + 1;
                while (targetMIdx < mats.length && mats[targetMIdx].isSection) targetMIdx++;
            }
        } else if (direction === 'left') {
            targetLIdx = lIdx - 1;
            if (targetLIdx < 0) {
                targetLIdx = locs.length - 1;
                targetMIdx = mIdx - 1;
                while (targetMIdx >= 0 && mats[targetMIdx].isSection) targetMIdx--;
            }
        }

        if (targetLIdx < 0) targetLIdx = 0;
        if (targetLIdx >= locs.length) targetLIdx = locs.length - 1;
        if (targetMIdx < 0) targetMIdx = 0;
        if (targetMIdx >= mats.length) targetMIdx = mats.length - 1;

        this.$nextTick(() => {
            const targetEl = document.querySelector(`input[data-ps-row="${targetMIdx}"][data-ps-loc="${targetLIdx}"]`);
            if (targetEl) {
                targetEl.focus();
                targetEl.select();
            }
        });
    },

    handlePoleSchedulePaste(event, startMIdx, startLIdx) {
        if (this.isFinalized) {
            this.showToast('Bill locked — unlock to edit', '🔒');
            return;
        }
        const text = (event.clipboardData || window.clipboardData).getData('text');
        if (!text) return;
        event.preventDefault();
        const rows = text.split(/\r?\n/).filter(r => r.length > 0);
        const mats = this.getPoleScheduleMaterials();
        const locs = this.getPoleScheduleLocations();
        if (!mats.length || !locs.length) return;

        let pasted = 0;
        let curMIdx = startMIdx;

        for (let r = 0; r < rows.length; r++) {
            while (curMIdx < mats.length && mats[curMIdx].isSection) {
                curMIdx++;
            }
            if (curMIdx >= mats.length) break;

            const cells = rows[r].split('\t');
            for (let c = 0; c < cells.length; c++) {
                const curLIdx = startLIdx + c;
                if (curLIdx >= locs.length) break;

                const raw = cells[c].trim().replace(/,/g, '');
                let evaluated = raw;
                if (typeof this.evalFormula === 'function') {
                    evaluated = this.evalFormula(raw);
                }
                const num = Number(evaluated);
                const val = (raw === '' || isNaN(num)) ? '' : (Math.round(num * 100) / 100);
                this.setPoleScheduleCellQty(curLIdx, curMIdx, val);
                pasted++;
            }
            curMIdx++;
        }

        if (pasted > 0) {
            this.showToast(`Pasted ${pasted} values into Pole Schedule`, '📋');
            const k = this.selectedPoleScheduleKey || '907';
            if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
                this.syncPoleScheduleToBillingAndReconciliation(k);
            }
            this.saveToStorage();
        }
    },

    getPoleScheduleItemTotalQty(mIdx) {
        const k = this.selectedPoleScheduleKey || '907';
        const locs = this.getPoleScheduleLocations();
        let total = 0;
        locs.forEach((_, lIdx) => {
            const raw = this.getPoleScheduleCellQty(lIdx, mIdx);
            if (raw !== '' && raw !== null && raw !== undefined) {
                const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
                if (!isNaN(n)) total += n;
            }
        });
        return Math.round(total * 100) / 100;
    },

    getPoleScheduleItemAmount100(item, mIdx) {
        if (!item || item.isSection || item.isSpan) return 0;
        const qty = this.getPoleScheduleItemTotalQty(mIdx);
        const rate = this.getPoleScheduleRateValue(item);
        return qty * rate;
    },

    getPoleScheduleItemAmountStage1(item, mIdx) {
        const amt100 = this.getPoleScheduleItemAmount100(item, mIdx);
        const pct = (Number(this.pctStage1) || 85) / 100;
        return amt100 * pct;
    },

    getPoleScheduleTotalsByKey(key) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
        if (!sched || !Array.isArray(sched.materials)) return { totalQty: 0, totalAmt100: 0, totalAmtStage1: 0 };
        const qMatrix = (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) || {};
        let totalQty = 0;
        let totalAmt100 = 0;
        let totalAmtStage1 = 0;
        const pct1 = (Number(this.pctStage1) || 85) / 100;
        sched.materials.forEach((m, mIdx) => {
            if (m.isSection || m.isSpan) return;
            let mQty = 0;
            Object.keys(qMatrix).forEach(lIdx => {
                const raw = qMatrix[lIdx] && qMatrix[lIdx][mIdx];
                if (raw !== '' && raw !== null && raw !== undefined) {
                    const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
                    if (!isNaN(n)) mQty += n;
                }
            });
            const rate = this.getPoleScheduleRateValue(m, k);
            const itemAmt = mQty * rate;
            totalQty += mQty;
            totalAmt100 += itemAmt;
            totalAmtStage1 += itemAmt * pct1;
        });
        return {
            totalQty: Math.round(totalQty * 100) / 100,
            totalAmt100: Math.round(totalAmt100 * 100) / 100,
            totalAmtStage1: Math.round(totalAmtStage1 * 100) / 100
        };
    },

    getPoleScheduleTotals() {
        const mats = this.getPoleScheduleMaterials();
        let totalQty = 0;
        let totalAmt100 = 0;
        let totalAmtStage1 = 0;
        mats.forEach((m, idx) => {
            if (!m.isSection && !m.isSpan) {
                const q = this.getPoleScheduleItemTotalQty(idx);
                totalQty += q;
                const amt100 = q * this.getPoleScheduleRateValue(m);
                totalAmt100 += amt100;
                totalAmtStage1 += amt100 * ((Number(this.pctStage1) || 85) / 100);
            }
        });
        return {
            totalQty: Math.round(totalQty * 100) / 100,
            totalAmt100: Math.round(totalAmt100 * 100) / 100,
            totalAmtStage1: Math.round(totalAmtStage1 * 100) / 100
        };
    },

    poleScheduleUnitOptions(item) {
        return [...new Set([item?.unit, 'No.', 'Pair', 'Set', 'Kg.', 'MT', 'Mtr.', 'Km.', 'Cmt.', 'Sqm.', 'Lot'].filter(Boolean))];
    },

    changePoleScheduleUnit(index, event) {
        const key = this.selectedPoleScheduleKey || '907';
        const item = this.poleSchedules?.[key]?.materials?.[index];
        if (!item) return;
        const unit = String(event?.target?.value || '').trim();
        const reset = () => { if (event?.target) event.target.value = item.unit; };
        if (this.isFinalized || !this.poleScheduleUnitOptions(item).includes(unit)) { reset(); return; }
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.changePoleScheduleUnit(index, { target: { value: unit } }))) { reset(); return; }
        if (unit === item.unit) return;
        item.unit = unit;
        this.syncPoleScheduleToBillingAndReconciliation(key);
        this.saveToStorage();
        if (typeof this.persistPoleSchedulesToMasterFile === 'function') this.persistPoleSchedulesToMasterFile(true);
        this.showToast('Pole Schedule unit updated: ' + unit, '✅');
    },

    addPoleScheduleLocation() {
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.addPoleScheduleLocation())) return;
        if (this.isFinalized) {
            this.showToast('⚠️ This bill is finalized. Unlock it first.', '🔒');
            return;
        }
        const k = this.selectedPoleScheduleKey || '907';
        const locs = this.getPoleScheduleLocations(k);
        const nextNum = locs.length + 1;
        let name = '';
        try {
            name = prompt(`Enter Location Name for Schedule ${k}:`, `Loc ${nextNum}`);
        } catch (e) {
            name = `Loc ${nextNum}`;
        }
        if (name === null) return;
        name = (name && name.trim()) ? name.trim() : `Loc ${nextNum}`;

        locs.push({ name });

        // Ensure poleScheduleQuantities has an entry for the new location
        if (!this.poleScheduleQuantities) this.poleScheduleQuantities = {};
        if (!this.poleScheduleQuantities[k]) this.poleScheduleQuantities[k] = {};
        const newLIdx = locs.length - 1;
        if (!this.poleScheduleQuantities[k][newLIdx]) {
            this.poleScheduleQuantities[k][newLIdx] = {};
        }

        if (!window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, k)) {
            // Synchronize with activityLocations
            if (!this.activityLocations) this.activityLocations = {};
            this.activityLocations[k] = JSON.parse(JSON.stringify(locs));

            // Ensure activityQuantities has a row for this new location
            if (!this.activityQuantities) this.activityQuantities = {};
            if (!this.activityQuantities[k] || !Array.isArray(this.activityQuantities[k])) {
                this.activityQuantities[k] = [];
            }
            const matCount = (this.activities && this.activities[k] && this.activities[k].materials) ? this.activities[k].materials.length : 0;
            while (this.activityQuantities[k].length < locs.length) {
                this.activityQuantities[k].push(new Array(matCount).fill(''));
            }
        }

        // Trigger reactivity
        this.poleScheduleLocations = { ...this.poleScheduleLocations };
        this.activityLocations = { ...this.activityLocations };
        this.poleScheduleQuantities = { ...this.poleScheduleQuantities };
        this.activityQuantities = { ...this.activityQuantities };

        // Recalculate concreting if active
        const concreteCfg = (typeof this.getPoleScheduleConcretingConfig === 'function') ? this.getPoleScheduleConcretingConfig(k) : { autoPole: this.psAutoPole !== false, autoStay: this.psAutoStay !== false, autoMuffing: this.psAutoMuffing !== false };
        if ((concreteCfg.autoPole || concreteCfg.autoStay || concreteCfg.autoMuffing) && typeof this.recalculatePoleScheduleLocationConcreting === 'function') {
            this.recalculatePoleScheduleLocationConcreting(k, newLIdx);
        }

        this.syncPoleScheduleToBillingAndReconciliation(k);
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.saveToStorage();
        this.showToast(`Location "${name.trim()}" added to Pole Schedule ${k}${window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, k) ? '' : ' & Activity Billing'}`, '📍');
        if (typeof this.$nextTick === 'function') this.$nextTick(() => {
            if ((this.selectedPoleScheduleKey || '907') !== k || typeof document === 'undefined') return;
            const header = document.querySelector('.ps-table-scroll th[data-ps-location-header="' + newLIdx + '"]');
            if (header && typeof header.scrollIntoView === 'function') header.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
    },

    renamePoleScheduleLocation(lIdx) {
        if (this.isFinalized) return;
        const k = this.selectedPoleScheduleKey || '907';
        const locs = this.getPoleScheduleLocations(k);
        if (!locs[lIdx]) return;
        const currentName = locs[lIdx].name || `Loc ${lIdx + 1}`;
        const newName = prompt(`Rename Location:`, currentName);
        if (newName && newName.trim() && newName.trim() !== currentName) {
            locs[lIdx].name = newName.trim();
            if (!window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, k)) {
                if (!this.activityLocations) this.activityLocations = {};
                this.activityLocations[k] = JSON.parse(JSON.stringify(locs));
            }
            this.poleScheduleLocations = { ...this.poleScheduleLocations };
            this.activityLocations = { ...this.activityLocations };
            this.syncPoleScheduleToBillingAndReconciliation(k);
            this.saveToStorage();
            this.showToast(`Renamed to "${newName.trim()}"`, '✏️');
        }
    },

    removePoleScheduleLocation(lIdx) {
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.removePoleScheduleLocation(lIdx))) return;
        if (this.isFinalized) return;
        const k = this.selectedPoleScheduleKey || '907';
        const locs = this.getPoleScheduleLocations(k);
        if (locs.length <= 1) {
            alert('Kam se kam 1 location honi chahiye.');
            return;
        }
        const name = locs[lIdx].name || `Loc ${lIdx + 1}`;
        if (!confirm(`Delete location "${name}" from Pole Schedule ${k}?`)) return;

        locs.splice(lIdx, 1);
        if (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) {
            delete this.poleScheduleQuantities[k][lIdx];
            const newObj = {};
            locs.forEach((_, idx) => {
                const oldIdx = idx >= lIdx ? idx + 1 : idx;
                newObj[idx] = this.poleScheduleQuantities[k][oldIdx] || {};
            });
            this.poleScheduleQuantities[k] = newObj;
        }

        if (!window.PoleScheduleModule.isDepartmentalPoleSchedule.call(this, k)) {
            if (!this.activityLocations) this.activityLocations = {};
            this.activityLocations[k] = JSON.parse(JSON.stringify(locs));
            if (this.activityQuantities && this.activityQuantities[k] && Array.isArray(this.activityQuantities[k])) {
                this.activityQuantities[k].splice(lIdx, 1);
            }
        }

        this.poleScheduleLocations = { ...this.poleScheduleLocations };
        this.activityLocations = { ...this.activityLocations };
        this.poleScheduleQuantities = { ...this.poleScheduleQuantities };
        this.activityQuantities = { ...this.activityQuantities };

        this.syncPoleScheduleToBillingAndReconciliation(k);
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.saveToStorage();
        this.showToast(`Location "${name}" removed`, '🗑️');
    },

    onPoleScheduleChange(key) {
        this.selectedPoleScheduleKey = key;
        this.poleScheduleSubTab = 'schedule';
        this.ensurePoleScheduleQuantities(key);
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(key);
        }
        try { localStorage.setItem('billing_selected_pole_schedule_key', key); } catch (e) { }
    },

    getPoleScheduleItemTotalQtyByKey(key, mIdx) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const locs = (this.poleScheduleLocations && this.poleScheduleLocations[k]) || (typeof this.getPoleScheduleLocations === 'function' ? this.getPoleScheduleLocations() : []);
        let total = 0;
        const qMatrix = (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) || {};
        locs.forEach((_, lIdx) => {
            const raw = qMatrix[lIdx] && qMatrix[lIdx][mIdx];
            if (raw !== '' && raw !== null && raw !== undefined) {
                const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
                if (!isNaN(n)) total += n;
            }
        });
        return Math.round(total * 100) / 100;
    },

    hasPoleScheduleQuantities(key) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const qMatrix = this.poleScheduleQuantities && this.poleScheduleQuantities[k];
        if (!qMatrix) return false;
        for (const lIdx in qMatrix) {
            const row = qMatrix[lIdx];
            if (row) {
                for (const mIdx in row) {
                    const raw = row[mIdx];
                    if (raw !== '' && raw !== null && raw !== undefined) {
                        const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
                        if (!isNaN(n) && n > 0) return true;
                    }
                }
            }
        }
        return false;
    },

    syncPoleScheduleToBillingAndReconciliation(key) {
        const k = key || this.selectedPoleScheduleKey || '907';
        let sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);

        // 🛡️ Departmental Bill is strictly unlinked as requested by user:
        // "isko kisi se bhi link nahi karna hai bas item issue ke acording mapping check karna hai"
        if (k && (String(k).startsWith('dept_') || (sched && sched.isDepartmental))) {
            return;
        }

        const activityKey = window.PoleScheduleModule.getPoleScheduleActivityKey.call(this, k);
        const sourceLocs = (this.poleScheduleLocations && this.poleScheduleLocations[k]) || (typeof this.getPoleScheduleLocations === 'function' ? this.getPoleScheduleLocations(k) : [{ name: 'Location 1' }]);
        if (!sched || !Array.isArray(sched.materials)) return;
        const transfer = window.PoleScheduleModule.getPoleScheduleTransferData.call(this, k, sched, sourceLocs);
        sched = transfer.schedule;
        const locs = transfer.locations;
        if (!this.activityLocations) this.activityLocations = {};
        this.activityLocations[activityKey] = JSON.parse(JSON.stringify(locs));
        if (!this.poleScheduleLocations) this.poleScheduleLocations = {};
        this.poleScheduleLocations[k] = JSON.parse(JSON.stringify(sourceLocs));

        // Ensure this.activities[activityKey] exists
        if (!this.activities) this.activities = {};
        if (!this.activities[activityKey]) {
            if (typeof defaultActivities !== 'undefined' && defaultActivities[activityKey]) {
                this.activities[activityKey] = JSON.parse(JSON.stringify(defaultActivities[activityKey]));
            } else {
                this.activities[activityKey] = { title: sched.title || ('Activity ' + k), materials: [] };
            }
        }
        const act = this.activities[activityKey];
        if (!Array.isArray(act.materials)) act.materials = [];

        // 🛡️ Preserve all user materials and user-added rows in act.materials

        // 2. Synchronize quantities into this.activityQuantities[activityKey]
        if (!this.activityQuantities) this.activityQuantities = {};
        if (!this.activityQuantities[activityKey] || !Array.isArray(this.activityQuantities[activityKey])) {
            this.activityQuantities[activityKey] = Array.from({ length: locs.length }, () => new Array(act.materials.length).fill(''));
        }
        while (this.activityQuantities[activityKey].length < locs.length) {
            this.activityQuantities[activityKey].push(new Array(act.materials.length).fill(''));
        }
        // Pad all rows
        this.activityQuantities[activityKey].forEach(row => {
            while (row.length < act.materials.length) row.push('');
        });

        const qMatrix = transfer.quantities;
        const transferred = this._poleScheduleTransferredRows || (this._poleScheduleTransferredRows = {});
        const previousRows = transferred[activityKey] || [];
        const nextRows = [];
        const matchedMaterials = new Set();
        if (qMatrix) {
            const expandSapCodes = value => String(value || '').split(/[,|]/).map(code => {
                let clean = code.trim().replace(/^\[([^\]]+)\].*$/, '$1').toUpperCase();
                return clean;
            }).filter(code => code && !['—', 'N/A', 'NA', '-'].includes(code));
            const checkSmNutBolt = m => {
                if (typeof this.isPoleScheduleNutBoltItem === 'function') return this.isPoleScheduleNutBoltItem(m);
                const mod = (typeof window !== 'undefined' && window.PoleScheduleModule) || (typeof global !== 'undefined' && global.PoleScheduleModule);
                return mod && typeof mod.isPoleScheduleNutBoltItem === 'function' ? mod.isPoleScheduleNutBoltItem(m) : false;
            };
            const checkAmNutBolt = m => {
                if (typeof this.isActivityNutBoltItem === 'function') return this.isActivityNutBoltItem(m);
                const mod = (typeof window !== 'undefined' && window.PoleScheduleModule) || (typeof global !== 'undefined' && global.PoleScheduleModule);
                return mod && typeof mod.isActivityNutBoltItem === 'function' ? mod.isActivityNutBoltItem(m) : false;
            };
            const getSmNutBoltWeight = m => {
                if (typeof this.poleScheduleNutBoltUnitWeight === 'function') return this.poleScheduleNutBoltUnitWeight(m);
                const mod = (typeof window !== 'undefined' && window.PoleScheduleModule) || (typeof global !== 'undefined' && global.PoleScheduleModule);
                return mod && typeof mod.poleScheduleNutBoltUnitWeight === 'function' ? mod.poleScheduleNutBoltUnitWeight(m) : 0;
            };

            // Helper to get conversion ratio for sm -> actMat
            const getRatio = (smMat, actMat) => {
                // 🔩 Nut-bolt special: Pole Schedule me entry Nos me hoti hai, activity sheet (unit kg/MT)
                // me direct weight (kg) chahiye — unit wazan per piece se auto convert
                if (actMat && smMat && checkSmNutBolt(smMat) && checkAmNutBolt(actMat)) {
                    const w = getSmNutBoltWeight(smMat);
                    if (w > 0) {
                        const u = String(actMat.unit || '').toLowerCase().trim();
                        return (u === 'mt' || u === 'mts' || u === 'mt.' || u === 'tonne' || u === 'tonnes') ? (w / 1000) : w;
                    }
                }
                // ✂️ Cut Point / SPCP special: Pole Schedule me jab bhi cut point ya SPCP me entry hogi,
                // activity me cut point me uska half quantity (0.5 ratio / divisor 2) hi add hoga
                const isSmCutPoint = smMat && (/\b(cut\s*point|spcp)\b/i.test(String(smMat.desc || '')) || /\b(cut\s*point|spcp)\b/i.test(String(smMat.sapDescription || '')));
                const isAmCutPoint = actMat && (/\b(cut\s*point|spcp)\b/i.test(String(actMat.desc || '')) || /\b(cut\s*point|spcp)\b/i.test(String(actMat.sapDescription || '')));

                if (isAmCutPoint) {
                    // Check if explicit custom ratio (other than 1) was manually configured by user
                    const smRatio = smMat && smMat.poleRatio !== undefined && smMat.poleRatio !== null && !isNaN(Number(smMat.poleRatio)) && Number(smMat.poleRatio) > 0 ? Number(smMat.poleRatio) : null;
                    const smDiv = smMat && smMat.poleRatioDivisor && Number(smMat.poleRatioDivisor) > 0 ? Number(smMat.poleRatioDivisor) : null;
                    const amRatio = actMat && actMat.poleRatio !== undefined && actMat.poleRatio !== null && !isNaN(Number(actMat.poleRatio)) && Number(actMat.poleRatio) > 0 ? Number(actMat.poleRatio) : null;
                    const amDiv = actMat && actMat.poleRatioDivisor && Number(actMat.poleRatioDivisor) > 0 ? Number(actMat.poleRatioDivisor) : null;

                    if (smRatio && smRatio !== 1) return smRatio;
                    if (smDiv && smDiv !== 1) return 1 / smDiv;
                    if (amRatio && amRatio !== 1) return amRatio;
                    if (amDiv && amDiv !== 1) return 1 / amDiv;

                    actMat.poleRatio = 0.5;
                    actMat.poleRatioDivisor = 2;
                    actMat.poleRatioMode = 'divisor';
                    return 0.5;
                }

                if (smMat && smMat.poleRatio !== undefined && smMat.poleRatio !== null && !isNaN(Number(smMat.poleRatio)) && Number(smMat.poleRatio) > 0) {
                    return Number(smMat.poleRatio);
                }
                if (smMat && smMat.poleRatioDivisor && Number(smMat.poleRatioDivisor) > 0) {
                    return 1 / Number(smMat.poleRatioDivisor);
                }
                if (actMat && actMat.poleRatio !== undefined && actMat.poleRatio !== null && !isNaN(Number(actMat.poleRatio)) && Number(actMat.poleRatio) > 0) {
                    return Number(actMat.poleRatio);
                }
                if (actMat && actMat.poleRatioDivisor && Number(actMat.poleRatioDivisor) > 0) {
                    return 1 / Number(actMat.poleRatioDivisor);
                }
                return 1;
            };

            // Parse material metadata once per input, rather than once for every
            // Activity x Schedule pair and again for duplicate-code detection.
            const codesFor = material => new Set([
                ...expandSapCodes(material.itemCode),
                ...(Array.isArray(material.sapItems) ? material.sapItems.map(s => s && s.code) : [])
            ].flatMap(expandSapCodes));
            const activityCodes = act.materials.map(codesFor);
            const codeCounts = new Map();
            activityCodes.forEach(codes => codes.forEach(code => codeCounts.set(code, (codeCounts.get(code) || 0) + 1)));
            const scheduleMetadata = sched.materials.map((sm, smIdx) => ({
                sm, smIdx, codes: codesFor(sm), desc: String(sm.desc || '').trim().toLowerCase(),
                nutBolt: checkSmNutBolt(sm), link: window.PoleScheduleModule.getPoleScheduleActivityLink.call(this, sm, k)
            })).filter(({ sm }) => !sm.isSection && !sm.isSpan && !window.PoleScheduleModule.isPoleScheduleConcreteBreakdownItem.call(this, sm));

            act.materials.forEach((am, actMatIdx) => {
                const rowIdentity = JSON.stringify([am.no, am.desc]);
                const amCodes = activityCodes[actMatIdx];
                const amDesc = String(am.desc || '').trim().toLowerCase();
                const amIsNutBolt = checkAmNutBolt(am);
                const matchingSmList = [];
                scheduleMetadata.forEach(({ sm, smIdx, codes: smCodes, desc: smDesc, nutBolt: smIsNutBolt, link: activityLink }) => {
                    let isMatch = false;
                    const hasExplicitActivityLink = activityLink.trim() !== '';
                    if (hasExplicitActivityLink) {
                        // The explicit mapping is authoritative. A multi-SAP Activity
                        // material can therefore collect quantities from each linked
                        // Pole Schedule component, even when its primary code differs.
                        isMatch = activityLink === String(am.no);
                    } else if (amIsNutBolt) {
                        // 🔩 NUT-BOLT SPECIAL ACCUMULATION:
                        // Activity sheet me Nut-Bolt (unit Kg) Pole Schedule ke SAARE Nut-Bolt rows (Nos) ko
                        // unit weight se multiply karke sum karega!
                        isMatch = smIsNutBolt;
                    } else if (smIsNutBolt) {
                        // Pole Schedule ka Nut-Bolt gair-nutbolt activity item se kabhi match nahi hoga
                        isMatch = false;
                    } else if ([...smCodes].some(code => amCodes.has(code))) {
                        // 🛡️ Category safety guard: A pole can only match a pole, cross arm only a cross arm
                        const smIsPole = /\b(rsj|pole|psc)\b/i.test(smDesc);
                        const amIsPole = /\b(rsj|pole|psc)\b/i.test(amDesc);
                        const smIsCrossArm = /\b(cross\s*arm|v-cross)\b/i.test(smDesc);
                        const amIsCrossArm = /\b(cross\s*arm|v-cross)\b/i.test(amDesc);

                        if (smIsPole !== amIsPole || smIsCrossArm !== amIsCrossArm) {
                            isMatch = false;
                        } else {
                            // If multiple am in act.materials share this exact matching code, use description to disambiguate
                            const smMatchingCodes = [...smCodes].filter(code => amCodes.has(code));
                            const duplicateAmCode = smMatchingCodes.some(code => codeCounts.get(code) > 1);
                            if (duplicateAmCode) {
                                const isTopCleatSynonym = /\btop\s*(?:cleat|fitting)\b/i.test(amDesc) && /\btop\s*(?:cleat|fitting)\b/i.test(smDesc);
                                const isCutPointSynonym = /\b(cut\s*point|spcp)\b/i.test(amDesc) && /\b(cut\s*point|spcp)\b/i.test(smDesc);
                                const cleanAm = amDesc.replace(/[^a-z0-9]/g, '');
                                const cleanSm = smDesc.replace(/[^a-z0-9]/g, '');
                                if (isTopCleatSynonym || isCutPointSynonym || (cleanAm && cleanSm && (cleanAm === cleanSm || cleanAm.includes(cleanSm) || cleanSm.includes(cleanAm)))) {
                                    isMatch = true;
                                }
                            } else {
                                isMatch = true;
                            }
                        }
                    } else if (amDesc && smDesc) {
                        const cleanAm = amDesc.replace(/[^a-z0-9]/g, '');
                        const cleanSm = smDesc.replace(/[^a-z0-9]/g, '');
                        if (cleanAm && cleanSm && (cleanAm === cleanSm || cleanAm.includes(cleanSm) || cleanSm.includes(cleanAm))) {
                            const smIsPole = /\b(rsj|pole|psc)\b/i.test(smDesc);
                            const amIsPole = /\b(rsj|pole|psc)\b/i.test(amDesc);
                            const smIsCrossArm = /\b(cross\s*arm|v-cross)\b/i.test(smDesc);
                            const amIsCrossArm = /\b(cross\s*arm|v-cross)\b/i.test(amDesc);
                            if (smIsPole === amIsPole && smIsCrossArm === amIsCrossArm) {
                                isMatch = true;
                            }
                        }
                    }

                    if (isMatch) {
                        matchingSmList.push({ sm, smIdx });
                    }
                });

                if (matchingSmList.length === 0) {
                    // Clear quantities previously supplied by a link that changed;
                    // leave manually entered, unrelated activity rows untouched.
                    if (previousRows.includes(rowIdentity)) this.activityQuantities[activityKey].forEach(row => { row[actMatIdx] = ''; });
                    return;
                }
                matchingSmList.forEach(({ sm }) => matchedMaterials.add(sm));

                let itemHasAnyNum = false;
                // For each location, SUM all matching pole schedule rows
                locs.forEach((_, lIdx) => {
                    let totalSum = 0;
                    let hasAnyNum = false;

                    matchingSmList.forEach(({ sm, smIdx }) => {
                        const val = (qMatrix[lIdx] && qMatrix[lIdx][smIdx] !== undefined) ? qMatrix[lIdx][smIdx] : '';
                        if (val !== '' && val !== null && val !== undefined) {
                            const num = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(val))) : (typeof this.evalFormula === 'function' ? Number(this.evalFormula(String(val))) : parseFloat(val));
                            if (!isNaN(num)) {
                                const ratio = getRatio(sm, am);
                                totalSum += num * ratio;
                                hasAnyNum = true;
                                itemHasAnyNum = true;
                            }
                        }
                    });

                    if (this.activityQuantities[activityKey] && this.activityQuantities[activityKey][lIdx]) {
                        if (hasAnyNum) {
                            this.activityQuantities[activityKey][lIdx][actMatIdx] = Math.round(totalSum * 1000) / 1000;
                        } else if (previousRows.includes(rowIdentity)) {
                            this.activityQuantities[activityKey][lIdx][actMatIdx] = '';
                        }
                    }
                });
                if (itemHasAnyNum) {
                    nextRows.push(rowIdentity);
                }
            });
            transferred[activityKey] = nextRows;
            const warnings = { ...(this.poleScheduleTransferWarnings || {}) };
            for (const source of Object.keys(this.poleSchedules || {}).filter(source => source.toLowerCase() === k.toLowerCase())) {
                warnings[source] = (this.poleSchedules[source].materials || []).flatMap((item, index) => {
                    if (item.isSection || item.isSpan || matchedMaterials.has(item) || window.PoleScheduleModule.isPoleScheduleConcreteBreakdownItem.call(this, item)) return [];
                    return [index];
                });
            }
            this.poleScheduleTransferWarnings = warnings;
        }

        // Vue 3 reactivity trigger
        this.activityLocations = { ...this.activityLocations };
        this.poleScheduleLocations = { ...this.poleScheduleLocations };
        this.activityQuantities[activityKey] = this.activityQuantities[activityKey].map(row => [...row]);
        this.activityQuantities = { ...this.activityQuantities };
        // Vue 3 tracks nested quantities. Replacing the materials catalogue here
        // invalidates every cached rate and mapping on each keystroke.

        // 3. Update Master Abstract if present
        try {
            if (this.masterAbstractList && Array.isArray(this.masterAbstractList) && typeof this.getPoleScheduleTotalsByKey === 'function') {
                const absItem = this.masterAbstractList.find(a => a.code === k);
                if (absItem) {
                    const psTotals = this.getPoleScheduleTotalsByKey(k);
                    if (psTotals && psTotals.totalAmt100 > 0) {
                        if (k === '907' && typeof this.getActivity907InvoiceQty === 'function') {
                            const q907 = this.getActivity907InvoiceQty();
                            if (q907 > 0) absItem.qty = q907;
                        } else if (k.toUpperCase() === '934A' && typeof this.getActivity934AInvoiceQty === 'function') {
                            const q934A = this.getActivity934AInvoiceQty();
                            if (q934A > 0) absItem.qty = q934A;
                        }
                    }
                }
            }
        } catch (e) { }

        // 4. Update Tax Invoice immediately
        try {
            if (typeof this.syncInvoiceLocationNames === 'function') this.syncInvoiceLocationNames();
            if (typeof this.updateSyncTaxInvoiceFromActivities === 'function') {
                this.updateSyncTaxInvoiceFromActivities();
            }
        } catch (e) { }

        // 5. Trigger Reconciliation Sheet re-calculation
        this.recoRevision = (this.recoRevision || 0) + 1;
    },

    syncActivityBillingToPoleSchedule(key) {
        // 🔒 STRICT ONE-WAY FLOW: Pole Schedule entries flow into Activity Billing & Reconciliation.
        // Manual entries in Activity Billing sheet NEVER flow back into Pole Schedule.
        return;
    },

    // =========================================================================
    // 📐 POLE SCHEDULE ➔ ACTIVITY RATIO MAPPING SUITE (User requested)
    // =========================================================================

    getItemPoleRatio(item) {
        if (!item) return 1;
        if (item.poleRatio !== undefined && item.poleRatio !== null && !isNaN(Number(item.poleRatio)) && Number(item.poleRatio) > 0) {
            return Number(item.poleRatio);
        }
        if (item.poleRatioDivisor && Number(item.poleRatioDivisor) > 0) {
            return 1 / Number(item.poleRatioDivisor);
        }
        const d = (String(item.desc || '') + ' ' + String(item.sapDescription || '')).toLowerCase();
        const u = String(item.unit || '').toLowerCase();
        if (/\bcut\s*point\b/i.test(d) || (u.includes('set') && /\bspcp\b/i.test(d))) {
            return 0.5;
        }
        return 1;
    },

    getItemPoleRatioDivisor(item) {
        if (!item) return 1;
        if (item.poleRatioDivisor && Number(item.poleRatioDivisor) > 0) {
            return Number(item.poleRatioDivisor);
        }
        if (item.poleRatio && Number(item.poleRatio) > 0 && Number(item.poleRatio) !== 1) {
            return Math.round((1 / Number(item.poleRatio)) * 1000) / 1000;
        }
        const d = (String(item.desc || '') + ' ' + String(item.sapDescription || '')).toLowerCase();
        const u = String(item.unit || '').toLowerCase();
        if (/\bcut\s*point\b/i.test(d) || (u.includes('set') && /\bspcp\b/i.test(d))) {
            return 2;
        }
        return 1;
    },

    formatPoleRatioBadge(item) {
        if (!item) return '';
        const ratio = this.getItemPoleRatio(item);
        if (ratio === 1) return '';
        const div = this.getItemPoleRatioDivisor(item);
        if (div > 1) {
            return `1 ${item.unit || 'Set'} = ${div} Nos (÷${div})`;
        }
        return `Ratio ×${ratio}`;
    },

    getMatchedPoleMaterial(actKey, actMat) {
        if (!actMat) return null;
        const list = this.getMatchedPoleMaterials(actKey, actMat);
        return list && list.length > 0 ? list[0] : null;
    },

    getMatchedPoleMaterials(actKey, actMat) {
        if (!actMat) return [];
        const k = actKey || this.selectedActivityKey || '907';
        const sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
        if (!sched || !Array.isArray(sched.materials)) return [];
        const amCode = String(actMat.itemCode || '').trim();
        const amDesc = String(actMat.desc || '').trim().toLowerCase();
        return sched.materials.filter(sm => {
            if (sm.isSection || sm.isSpan) return false;
            const smCode = String(sm.itemCode || '').trim();
            const smDesc = String(sm.desc || '').trim().toLowerCase();
            if (amCode && smCode && amCode !== '—' && amCode !== 'N/A' && smCode !== '—' && smCode !== 'N/A' && amCode === smCode) {
                const smIsPole = /\b(rsj|pole|psc)\b/i.test(smDesc);
                const amIsPole = /\b(rsj|pole|psc)\b/i.test(amDesc);
                const smIsCrossArm = /\b(cross\s*arm|v-cross)\b/i.test(smDesc);
                const amIsCrossArm = /\b(cross\s*arm|v-cross)\b/i.test(amDesc);
                if (smIsPole !== amIsPole || smIsCrossArm !== amIsCrossArm) return false;
                return true;
            }
            if (amDesc && smDesc && amDesc === smDesc) {
                return true;
            }
            return false;
        });
    },

    openPoleRatioModal(actKey) {
        this.selectedPoleRatioActKey = actKey || this.selectedActivityKey || '907';
        this.poleRatioSearchQuery = '';
        this.showPoleRatioModal = true;
    },

    openItemPoleRatioPrompt(item, origIndex) {
        if (this.isFinalized) {
            this.showToast('Bill locked — unlock to edit ratio', '🔒');
            return;
        }
        const k = this.selectedActivityKey || '907';
        const curDiv = this.getItemPoleRatioDivisor(item);
        const promptMsg = `Set Pole Schedule Ratio for "${item.desc}"\n\nEnter how many Pole Schedule units equal 1 Activity ${item.unit || 'Unit'}:\n(e.g., enter 2 for '2 Nos = 1 Set' so Activity Qty = Pole Qty / 2, or 1 for 1:1 direct):`;
        const input = prompt(promptMsg, String(curDiv || 1));
        if (input === null) return;
        const num = parseFloat(input);
        if (!isNaN(num) && num > 0) {
            item.poleRatioDivisor = num;
            item.poleRatio = Math.round((1 / num) * 10000) / 10000;
            item.poleRatioMode = 'divisor';
            this.syncPoleScheduleToBillingAndReconciliation(k);
            this.saveToStorage();
            this.showToast(`Ratio updated: 1 ${item.unit || 'Unit'} = ${num} Pole Units`, '📐');
        } else {
            this.showToast('Invalid ratio number entered', '⚠️');
        }
    },

    updateItemPoleRatioMode(item, mode) {
        if (!item) return;
        item.poleRatioMode = mode;
        if (mode === 'multiplier') {
            item.poleRatio = item.poleRatio || (item.poleRatioDivisor ? (Math.round((1 / item.poleRatioDivisor) * 10000) / 10000) : 1);
        } else {
            item.poleRatioDivisor = item.poleRatioDivisor || (item.poleRatio ? (Math.round((1 / item.poleRatio) * 10000) / 10000) : 1);
        }
    },

    updateItemPoleRatioValue(item, rawVal) {
        if (!item) return;
        const val = parseFloat(rawVal);
        if (isNaN(val) || val <= 0) return;
        if (item.poleRatioMode === 'multiplier') {
            item.poleRatio = val;
            item.poleRatioDivisor = Math.round((1 / val) * 10000) / 10000;
        } else {
            item.poleRatioDivisor = val;
            item.poleRatio = Math.round((1 / val) * 10000) / 10000;
        }
    },

    setItemPoleRatioPreset(item, mode, val) {
        if (!item) return;
        item.poleRatioMode = mode;
        if (mode === 'divisor') {
            item.poleRatioDivisor = val;
            item.poleRatio = Math.round((1 / val) * 10000) / 10000;
        } else {
            item.poleRatio = val;
            item.poleRatioDivisor = Math.round((1 / val) * 10000) / 10000;
        }
        const k = this.selectedPoleRatioActKey || this.selectedActivityKey || '907';
        this.syncPoleScheduleToBillingAndReconciliation(k);
        this.saveToStorage();
    },

    getPoleRatioPreviewText(item) {
        if (!item) return '1 ➔ 1';
        const div = this.getItemPoleRatioDivisor(item);
        if (div > 1) {
            return `Pole: ${div} ➔ Act: 1`;
        }
        const mult = this.getItemPoleRatio(item);
        if (mult !== 1) {
            return `Pole: 1 ➔ Act: ${mult}`;
        }
        return 'Direct 1:1';
    },

    getFilteredPoleRatioMaterials() {
        const k = this.selectedPoleRatioActKey || this.selectedActivityKey || '907';
        const act = this.activities && this.activities[k];
        if (!act || !Array.isArray(act.materials)) return [];
        const q = (this.poleRatioSearchQuery || '').trim().toLowerCase();
        return act.materials.filter((m, idx) => {
            if (m.isSection || m.isSpan) return false;
            m.origIndex = idx;
            if (!q) return true;
            return (m.desc && m.desc.toLowerCase().includes(q)) || (m.itemCode && String(m.itemCode).toLowerCase().includes(q));
        });
    },

    applyItemPoleRatioChange(actKey) {
        const k = actKey || this.selectedPoleRatioActKey || this.selectedActivityKey || '907';
        this.syncPoleScheduleToBillingAndReconciliation(k);
        this.saveToStorage();
    },

    saveAndApplyPoleRatios(actKey) {
        const k = actKey || this.selectedPoleRatioActKey || this.selectedActivityKey || '907';
        this.syncPoleScheduleToBillingAndReconciliation(k);
        this.saveToStorage();
        this.showPoleRatioModal = false;
        this.showToast('Pole Schedule mapping ratios applied & quantities updated!', '📐');
    },

    // =========================================================================
    // 🧱 AUTO-CONCRETING & AUGER CALCULATION SUITE (User requested)
    // =========================================================================

    getPoleScheduleAugerRadius(size) {
        const s = Number(size) || Number(this.selectedAugerSize) || 22;
        return parseFloat((s * 0.0254 / 2).toFixed(4));
    },

    getPoleFoundationDepth(desc) {
        const d = String(desc || '').toLowerCase();
        if (d.includes('13 m') || d.includes('13m') || d.includes('13 mtr')) return 2.17;
        if (d.includes('11 m') || d.includes('11m') || d.includes('11 mtr')) return 1.83;
        if (d.includes('10 m') || d.includes('10m') || d.includes('10 mtr')) return 1.67;
        if (d.includes('9 m') || d.includes('9m') || d.includes('9 mtr')) return 1.50;
        if (d.includes('8 m') || d.includes('8m') || d.includes('8 mtr')) return 1.33;
        return 1.83;
    },

    isPoleScheduleVolumeItem(item) {
        return /^(?:cmt|cum|m3|m³|cubicmet(?:er|re)s?)$/i.test(String(item && (item.unit || item.uom) || '').replace(/[.\s]/g, ''));
    },

    isPoleScheduleConcreteBreakdownItem(item) {
        if (!item || item.isSection || item.isSpan || !window.PoleScheduleModule.isPoleScheduleVolumeItem(item)) return false;
        const physical = { ...item, unit: 'No' };
        return window.PoleScheduleModule.isPoleSchedulePoleItem.call(this, physical) || window.PoleScheduleModule.isPoleScheduleStayItem.call(this, physical);
    },

    isPoleSchedulePoleItem(item) {
        if (!item || item.isSection || item.isSpan) return false;
        if (window.PoleScheduleModule.isPoleScheduleVolumeItem(item)) return false;
        const d = String(item.desc || '').toLowerCase();
        // A reference to a pole in an accessory name is not a foundation.
        if (/\b(?:clamps?|cl|earthing|earth|top|brackets?|caps?|cross\s*arms?|guarding|painting|hardware|support|numbering|switch(?:es)?|transformer|mounted|erection|dismantling|transport|labou?r|testing|stringing|insulators?|stay|wire|muffing|concreting|foundation|bolts?|plates?|fittings?)\b/i.test(d)) return false;
        const hasPoleSize = /\b\d+(?:\.\d+)?\s*(?:m|mtr|mtrs|meters?|metres?)\b/i.test(d);
        if (/\b(?:rsj|psc|pcc|rcc)\b/i.test(d)) return /\bpoles?\b/i.test(d) || hasPoleSize;
        return /^(?:\d+(?:\.\d+)?\s*(?:m|mtr|meters?|metres?)\s+)?(?:(?:steel|tubular|wooden|concrete|cement|spun|prestressed)\s+)*poles?\b/i.test(d);
    },

    isPoleSchedulePoleConcretingItem(item) {
        // PSC is still a pole for quantities and muffing, but has no
        // pole-foundation concreting, regardless of its contractor SAP code.
        return this.isPoleSchedulePoleItem(item) &&
            !/\bp\s*\.?\s*s\s*\.?\s*c\b|\bprestressed\s+(?:cement\s+)?concrete\b/i.test(String(item.desc || ''));
    },

    isPoleScheduleStayItem(item) {
        if (!item || item.isSection || item.isSpan) return false;
        if (window.PoleScheduleModule.isPoleScheduleVolumeItem(item)) return false;
        const d = String(item.desc || '').toLowerCase();
        // Only the HT stay assembly needs stay concreting. Exclude accessories
        // before matching: "HT Stay Set clamp" must never pass as a Stay Set.
        if (/\b(?:clamps?|cl|wire|insulators?|bow|rod|plate|bolt|eye|concreting|concrete|muffing)\b/i.test(d)) return false;
        const normalized = d.replace(/\bh\s*[.\-/]?\s*t\.?/gi, 'ht').replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
        return /\bht\s*stay\s*sets?\b|\bstay\s*sets?\s*ht\b/i.test(normalized);
    },

    isPoleScheduleConcreteItem(item) {
        if (!item || item.isSection || item.isSpan) return false;
        const d = String(item.desc || '').toLowerCase();
        // Separate Muffing item is NOT the general concrete item
        if (d.includes('muffing') && !d.includes('ration') && !d.includes('ratio')) return false;
        // Separate Stay item is NOT the general concrete item
        if (d === 'stay' && item.itemCode === '11000336') return false;
        if (item.itemCode === '11000336') return true;
        if (d.includes('concreting') || d.includes('cement concrete') || d.includes('concrete ratio') || d.includes('concreting ration')) {
            return true;
        }
        return false;
    },

    isPoleScheduleMuffingItem(item) {
        if (!item || item.isSection || item.isSpan) return false;
        const d = String(item.desc || '').toLowerCase();
        if (d.includes('muffing') && !d.includes('ration') && !d.includes('ratio')) return true;
        return false;
    },

    isPoleScheduleNutBoltItem(item) {
        if (!item || item.isSection || item.isSpan) return false;
        const d = String(item.desc || '').toLowerCase();
        // Exclude eye bolt / I bolt / foundation bolt / anchor bolt
        if (/\b(?:i[-\s]*bolt|eye[-\s]*bolt)\b/i.test(d)) return false;
        const sapDesc = (Array.isArray(item.sapItems) && item.sapItems.length)
            ? item.sapItems.map(s => String((s && s.desc) || '')).join(' ').toLowerCase()
            : String(item.sapDescription || '').toLowerCase();
        if (/\b(?:i[-\s]*bolt|eye[-\s]*bolt)\b/i.test(sapDesc)) return false;

        // 1. Matches N/B or NB (e.g. N/B 16*75, NB 16*75)
        if (/\b(?:n\/b|n\s*\/\s*b|nb)\b/i.test(d)) return true;
        // 2. Matches nut bolt / nut boult / nut & bolt
        if (/\bnut\s*&?\s*bou?lts?\b/i.test(d) || /\bnut\s*&?\s*bou?lts?\b/i.test(sapDesc)) return true;
        // 3. SAP descriptions e.g. "HDG BOLT ... NUT" or "BOLT ... NUT"
        if (/\bbolt\b/i.test(sapDesc) && /\bnut\b/i.test(sapDesc)) return true;
        // 4. Check known nut-bolt SAP codes
        const code = String(item.itemCode || '').trim();
        const knownNutBoltCodes = new Set(['17000613', '17000614', '17000617', '17000619', '17000620', '17000625', '17000627', '17000632', '17000636', '17000637', '17005513']);
        if (code && knownNutBoltCodes.has(code)) return true;

        return false;
    },

    isActivityNutBoltItem(item) {
        if (!item || item.isSection) return false;
        const d = String(item.desc || '').toLowerCase();
        if (/\b(?:i[-\s]*bolt|eye[-\s]*bolt)\b/i.test(d)) return false;
        const sapDesc = (Array.isArray(item.sapItems) && item.sapItems.length)
            ? item.sapItems.map(s => String((s && s.desc) || '')).join(' ').toLowerCase()
            : String(item.sapDescription || '').toLowerCase();
        if (/\b(?:i[-\s]*bolt|eye[-\s]*bolt)\b/i.test(sapDesc)) return false;
        if (/\b(?:n\/b|n\s*\/\s*b|nb)\b/i.test(d)) return true;
        if (/\bnut\s*&?\s*bou?lts?\b/i.test(d) || /\bnut\s*&?\s*bou?lts?\b/i.test(sapDesc)) return true;
        if (/\bbolt\b/i.test(sapDesc) && /\bnut\b/i.test(sapDesc)) return true;
        const code = String(item.itemCode || '').trim();
        if (code === '17000613') return true;
        return false;
    },

    isPoleScheduleNutBoltSection(item) {
        if (!item || !item.isSection) return false;
        const d = String(item.desc || '').toLowerCase();
        return /\bnut\s*&?\s*bou?lts?\b/i.test(d) || /\b(?:n\/b|n\s*\/\s*b|nb)\b/i.test(d);
    },

    poleScheduleNutBoltUnitWeight(item) {
        if (!item) return 0;
        if (item.unitWeight && Number(item.unitWeight) > 0) return Number(item.unitWeight);
        if (item.weight && Number(item.weight) > 0) return Number(item.weight);

        const text = String(item.desc || '') + ' ' + String(item.sapDescription || '') + ' ' + (Array.isArray(item.sapItems) ? item.sapItems.map(s => (s && s.desc) || '').join(' ') : '');
        const mm = text.match(/(?:M\s*)?(\d{1,2})\s*[*xX×/]\s*(\d{2,3})/i);
        let key = '';
        if (mm) {
            key = parseInt(mm[1], 10) + 'x' + parseInt(mm[2], 10);
        }

        // 1. Check in this.nutBoltData if available
        if (key && Array.isArray(this.nutBoltData)) {
            const hit = this.nutBoltData.find(n => String(n.size || '').toLowerCase().replace(/×/g, 'x').replace(/\s+/g, '') === key);
            if (hit && Number(hit.weight) > 0) return Number(hit.weight);
        }

        // 2. Standard Indian electricity board Nut & Bolt weights (kg/piece with nut & washer)
        const STANDARD_NUT_BOLT_WEIGHTS = {
            '16x200': 0.380,
            '16x150': 0.299,
            '16x100': 0.220,
            '16x75':  0.180,
            '16x65':  0.164,
            '16x50':  0.140,
            '16x35':  0.119,
            '12x225': 0.225,
            '12x190': 0.170,
            '12x175': 0.203,
            '12x150': 0.173,
            '12x140': 0.173,
            '12x125': 0.148,
            '12x100': 0.120,
            '12x65':  0.085,
            '12x35':  0.049,
            '8x50':   0.060,
            '6x75':   0.022,
            '6x50':   0.014
        };
        if (key && STANDARD_NUT_BOLT_WEIGHTS[key]) {
            return STANDARD_NUT_BOLT_WEIGHTS[key];
        }

        // 3. Fallback by SAP code
        const code = String(item.itemCode || '').trim();
        const codeWeights = {
            '17000637': 0.380, // 16x200
            '17000636': 0.299, // 16x150
            '17000619': 0.220, // 16x100
            '17000625': 0.180, // 16x75 / 16x65
            '17000620': 0.119, // 16x35 / 16x50
            '17000627': 0.014, // 6x50 / 8x50
            '17000614': 0.049, // 12x35
            '17000617': 0.085, // 12x65
            '17000613': 0.173, // 12x150
            '17000632': 0.203, // 12x175
            '17005513': 0.170  // 12x190
        };
        if (code && codeWeights[code]) return codeWeights[code];

        // 4. Generic Nut Bolt row with no size defaults to 0.180 kg (standard M16x75)
        if (/\bnut\s*&?\s*bou?lts?\b/i.test(String(item.desc || ''))) return 0.180;

        return 0;
    },

    calculateLocationNutBolt(key, lIdx) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
        if (!sched || !Array.isArray(sched.materials)) return { totalNos: 0, totalKg: 0 };
        const qMatrix = (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) || {};
        const locRow = qMatrix[lIdx] || {};

        let totalNos = 0;
        let totalKg = 0;
        sched.materials.forEach((m, mIdx) => {
            if (!this.isPoleScheduleNutBoltItem(m)) return;
            const raw = locRow[mIdx];
            if (raw === '' || raw === null || raw === undefined) return;
            const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
            if (!isNaN(n) && n > 0) {
                const w = this.poleScheduleNutBoltUnitWeight(m);
                totalNos += n;
                totalKg += n * w;
            }
        });
        return {
            totalNos: Math.round(totalNos * 1000) / 1000,
            totalKg: Math.round(totalKg * 1000) / 1000
        };
    },

    getPoleScheduleConcretingConfig(key) {
        const k = String(key || this.selectedPoleScheduleKey || '907');
        const map = this.poleScheduleConcretingSettings;
        const entry = (map && typeof map === 'object' && map[k]) ? map[k] : null;
        return {
            augerSize: Number(entry && entry.augerSize) || Number(this.selectedAugerSize) || 22,
            autoPole: (entry && entry.autoPole !== undefined) ? entry.autoPole !== false : (this.psAutoPole !== false),
            autoStay: (entry && entry.autoStay !== undefined) ? entry.autoStay !== false : (this.psAutoStay !== false),
            autoMuffing: (entry && entry.autoMuffing !== undefined) ? entry.autoMuffing !== false : (this.psAutoMuffing !== false),
            muffingSize: (entry && entry.muffingSize !== undefined && entry.muffingSize !== '') ? String(entry.muffingSize) : String(this.psMuffingSize || 'auto')
        };
    },

    setPoleScheduleConcretingField(key, field, value) {
        const k = String(key || this.selectedPoleScheduleKey || '907');
        if (!this.poleScheduleConcretingSettings || typeof this.poleScheduleConcretingSettings !== 'object') {
            this.poleScheduleConcretingSettings = {};
        }
        if (!this.poleScheduleConcretingSettings[k]) {
            this.poleScheduleConcretingSettings[k] = { ...this.getPoleScheduleConcretingConfig(k) };
        }
        this.poleScheduleConcretingSettings[k][field] = value;
        this.poleScheduleConcretingSettings = { ...this.poleScheduleConcretingSettings };
    },

    poleScheduleMuffUnitVol(sched, key) {
        // User ne is schedule ke liye muffing size khud select kiya hai to wahi use hota hai
        const cfg = this.getPoleScheduleConcretingConfig(key);
        const manual = String(cfg.muffingSize || 'auto');
        if (manual === '300') return 0.027; // 300x300
        if (manual === '400') return 0.048; // 400x400
        if (manual === '450') return 0.091; // 450x450 DP/DTC
        if (manual !== 'auto' && manual !== '') return Number(manual) > 0 ? Number(manual) : 0.027;
        // Auto: pole height aur schedule type ke hisab se
        const schedTitle = String((sched && sched.title) || '').toLowerCase();
        if (/\bdtc\b|\btransformer\b|\bdp\b/.test(schedTitle)) return 0.091; // 450x450
        let maxH = 0;
        if (sched && Array.isArray(sched.materials)) {
            sched.materials.forEach(m => {
                if (this.isPoleSchedulePoleItem(m) && typeof this.getPoleFoundationDepth === 'function') {
                    const depth = Number(this.getPoleFoundationDepth(m.desc)) || 0;
                    if (depth > maxH) maxH = depth;
                }
            });
        }
        return (maxH >= 1.5) ? 0.048 : 0.027; // 400x400 for >=9m pole, baaki 300x300
    },

    getPoleScheduleNutBoltSummary(key) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
        const qMatrix = (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) || {};
        let totalNos = 0;
        let totalKg = 0;
        if (sched && Array.isArray(sched.materials)) {
            sched.materials.forEach((m, mIdx) => {
                if (!this.isPoleScheduleNutBoltItem(m)) return;
                const w = this.poleScheduleNutBoltUnitWeight(m);
                Object.values(qMatrix).forEach(row => {
                    const raw = (row && row[mIdx] !== undefined) ? row[mIdx] : '';
                    if (raw === '' || raw === null || raw === undefined) return;
                    const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
                    if (!isNaN(n)) { totalNos += n; totalKg += n * w; }
                });
            });
        }
        return { totalNos: Math.round(totalNos * 1000) / 1000, totalKg: Math.round(totalKg * 1000) / 1000, hasWeight: totalKg > 0 };
    },

    calculateLocationConcreting(key, lIdx) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
        if (!sched || !Array.isArray(sched.materials)) return { totalPoles: 0, poleVol: 0, totalStays: 0, stayVol: 0, totalMuff: 0, muffUnitVol: 0, totalVol: 0 };

        const qMatrix = (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) || {};
        const locRow = qMatrix[lIdx] || {};

        const cfg = this.getPoleScheduleConcretingConfig(k);
        const augerSize = Number(cfg.augerSize) || 22;
        const r = parseFloat((augerSize * 0.0254 / 2).toFixed(4));
        const stayUnitVol = Number(this.stayConcretingUnitVol) || 0.125;
        const wantPole = cfg.autoPole !== false;
        const wantStay = cfg.autoStay !== false;
        const wantMuff = cfg.autoMuffing !== false;
        const muffUnitVol = wantMuff ? this.poleScheduleMuffUnitVol(sched, k) : 0;

        let totalPoles = 0;
        let poleVol = 0;
        let totalStays = 0;
        let stayVol = 0;

        sched.materials.forEach((m, mIdx) => {
            if (m.isSection || m.isSpan) return;
            const raw = locRow[mIdx];
            let q = 0;
            if (raw !== '' && raw !== null && raw !== undefined) {
                const n = typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(raw))) : parseFloat(raw);
                if (!isNaN(n)) q = n;
            }
            if (q <= 0) return;

            if (this.isPoleSchedulePoleItem(m)) {
                totalPoles += q;
                if (wantPole && this.isPoleSchedulePoleConcretingItem(m)) {
                    const h = this.getPoleFoundationDepth(m.desc);
                    poleVol += q * Math.PI * r * r * h;
                }
            } else if (this.isPoleScheduleStayItem(m)) {
                totalStays += q;
                if (wantStay) stayVol += q * stayUnitVol;
            }
        });

        // 🧱 Muffing — checkbox selected hone pe hi count hota hai (har pole pe 1, user-selected size ya auto)
        const totalMuff = wantMuff ? totalPoles * muffUnitVol : 0;
        const hasSeparateMuff = sched.materials.some(m => this.isPoleScheduleMuffingItem(m));
        // Agar schedule me alag Muffing row nahi hai (e.g. 907), to Concreting row me hi totalMuff judegi
        const combinedVol = (wantPole ? poleVol : 0) + (wantStay ? stayVol : 0) + (!hasSeparateMuff ? totalMuff : 0);
        const totalVol = Math.round(combinedVol * 1000) / 1000;
        return {
            totalPoles,
            poleVol: Math.round(poleVol * 1000) / 1000,
            totalStays,
            stayVol: Math.round(stayVol * 1000) / 1000,
            totalMuff: Math.round(totalMuff * 1000) / 1000,
            muffUnitVol,
            muffOn: wantMuff,
            hasSeparateMuff,
            totalVol,
            augerSize,
            r
        };
    },

    updatePoleScheduleConcreteBreakdown(key, lIdx, result) {
        const schedule = this.poleSchedules && this.poleSchedules[key];
        const values = this.poleScheduleQuantities && this.poleScheduleQuantities[key] && this.poleScheduleQuantities[key][lIdx];
        if (!schedule || !values) return;
        (schedule.materials || []).forEach((row, index) => {
            if (!window.PoleScheduleModule.isPoleScheduleConcreteBreakdownItem.call(this, row)) return;
            const pole = window.PoleScheduleModule.isPoleSchedulePoleItem.call(this, { ...row, unit: 'No' });
            const value = pole ? result.poleVol : result.stayVol;
            values[index] = value > 0 ? value : '';
        });
    },

    recalculatePoleScheduleLocationConcreting(key, lIdx) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const cfg = this.getPoleScheduleConcretingConfig(k);
        const wantPole = cfg.autoPole !== false;
        const wantStay = cfg.autoStay !== false;
        const wantMuff = cfg.autoMuffing !== false;
        if (!wantPole && !wantStay && !wantMuff) return;

        const sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
        if (!sched || !Array.isArray(sched.materials)) return;

        const concreteIdx = sched.materials.findIndex(m => this.isPoleScheduleConcreteItem(m));
        const muffIdx = sched.materials.findIndex(m => this.isPoleScheduleMuffingItem(m));
        if (concreteIdx === -1 && muffIdx === -1) return;

        this.ensurePoleScheduleQuantities(k);
        const res = this.calculateLocationConcreting(k, lIdx);
        window.PoleScheduleModule.updatePoleScheduleConcreteBreakdown.call(this, k, lIdx, res);

        if (concreteIdx !== -1) {
            const shouldFillConcrete = (wantPole || wantStay || (wantMuff && muffIdx === -1));
            this.poleScheduleQuantities[k][lIdx][concreteIdx] = (shouldFillConcrete && res.totalVol > 0) ? res.totalVol : '';
        }

        // 🧱 Muffing row auto-fill (sirf Muffing checkbox checked tab)
        if (muffIdx !== -1) {
            if (wantMuff && res.totalMuff > 0) {
                this.poleScheduleQuantities[k][lIdx][muffIdx] = Math.round(res.totalMuff * 1000) / 1000;
            } else {
                this.poleScheduleQuantities[k][lIdx][muffIdx] = '';
            }
        }
    },

    recalculatePoleScheduleConcreting(key, force = false) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const sched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
        if (!sched || !Array.isArray(sched.materials)) return;

        const concreteIdx = sched.materials.findIndex(m => this.isPoleScheduleConcreteItem(m));
        const muffIdx = sched.materials.findIndex(m => this.isPoleScheduleMuffingItem(m));

        const cfg = this.getPoleScheduleConcretingConfig(k);
        const wantPole = cfg.autoPole !== false;
        const wantStay = cfg.autoStay !== false;
        const wantMuff = cfg.autoMuffing !== false;

        if (concreteIdx === -1 && muffIdx === -1) {
            if (force) this.showToast('Schedule ' + k + ' has no concreting or muffing line item.', 'ℹ️');
            return;
        }

        const locs = this.getPoleScheduleLocations(k);
        this.ensurePoleScheduleQuantities(k);

        let grandVol = 0;
        let grandMuffVol = 0;
        const shouldFillConcrete = (wantPole || wantStay || (wantMuff && muffIdx === -1));

        locs.forEach((_, lIdx) => {
            const res = this.calculateLocationConcreting(k, lIdx);
            window.PoleScheduleModule.updatePoleScheduleConcreteBreakdown.call(this, k, lIdx, res);
            if (concreteIdx !== -1) {
                if (shouldFillConcrete) {
                    this.poleScheduleQuantities[k][lIdx][concreteIdx] = res.totalVol > 0 ? res.totalVol : '';
                } else if (!shouldFillConcrete) {
                    this.poleScheduleQuantities[k][lIdx][concreteIdx] = '';
                }
            }
            grandVol += res.totalVol;
            grandMuffVol += res.totalMuff || 0;

            // 🧱 Separate Muffing row auto-fill
            if (muffIdx !== -1) {
                if (wantMuff && res.totalMuff > 0) {
                    this.poleScheduleQuantities[k][lIdx][muffIdx] = res.totalMuff > 0 ? Math.round(res.totalMuff * 1000) / 1000 : '';
                } else {
                    this.poleScheduleQuantities[k][lIdx][muffIdx] = '';
                }
            }
        });

        this.poleScheduleQuantities[k] = { ...this.poleScheduleQuantities[k] };
        this.poleScheduleQuantities = { ...this.poleScheduleQuantities };
        this.syncPoleScheduleToBillingAndReconciliation(k);
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.saveToStorage();

        if (force) {
            const parts = [];
            if (wantPole || wantStay) parts.push(`Concreting: ${Math.round(grandVol * 1000) / 1000} m³`);
            if (wantMuff) parts.push(`Muffing: ${Math.round(grandMuffVol * 1000) / 1000} m³`);
            this.showToast(`🧱 [${k}] Auger ${cfg.augerSize}" ${parts.join(' + ')} auto-calculated across ${locs.length} locations`, '✅');
        }
    },

    getPoleScheduleConcretingSummary(key) {
        const k = key || this.selectedPoleScheduleKey || '907';
        const locs = (this.poleScheduleLocations && this.poleScheduleLocations[k]) || (typeof this.getPoleScheduleLocations === 'function' ? this.getPoleScheduleLocations(k) : []);
        let totalPoles = 0;
        let poleVol = 0;
        let totalStays = 0;
        let stayVol = 0;
        let totalVol = 0;
        let totalMuff = 0;
        locs.forEach((_, lIdx) => {
            const res = this.calculateLocationConcreting(k, lIdx);
            totalPoles += res.totalPoles;
            poleVol += res.poleVol;
            totalStays += res.totalStays;
            stayVol += res.stayVol;
            totalVol += res.totalVol;
            totalMuff += res.totalMuff || 0;
        });
        const nb = this.getPoleScheduleNutBoltSummary ? this.getPoleScheduleNutBoltSummary(k) : { totalNos: 0, totalKg: 0, hasWeight: false };
        return {
            totalPoles,
            poleVol: Math.round(poleVol * 1000) / 1000,
            totalStays,
            stayVol: Math.round(stayVol * 1000) / 1000,
            totalMuff: Math.round(totalMuff * 1000) / 1000,
            totalVol: Math.round(totalVol * 1000) / 1000,
            nbNos: nb.totalNos,
            nbKg: nb.totalKg,
            nbHasWeight: nb.hasWeight,
            augerSize: Number(this.getPoleScheduleConcretingConfig(k).augerSize) || 22,
            locCount: locs.length
        };
    },

    getRecoCellTitle(row, col) {
        if (!row || !row.activities || !row.activities[col]) return `Activity ${col}: 0 ${row.uom || ''}`;
        const tot = typeof this.format2Dec === 'function' ? this.format2Dec(row.activities[col]) : row.activities[col];
        return `Activity ${col}: ${tot} ${row.uom || ''}`;
    },


    openPoleScheduleAddMaterialModal(insertAfterIdx = -1) {
        if (typeof this.checkAdminElevated === 'function' && !this.isAdminElevated) {
            this.checkAdminElevated(() => this.openPoleScheduleAddMaterialModal(insertAfterIdx));
            return;
        }
        if (this.isFinalized) {
            this.showToast('Bill is finalized & locked. Unlock first.', '🔒');
            return;
        }
        const k = this.selectedPoleScheduleKey || '907';
        const sched = this.getCurrentPoleSchedule();
        let suggestedNo = '';
        if (insertAfterIdx >= 0 && sched && sched.materials && sched.materials[insertAfterIdx]) {
            const prev = sched.materials[insertAfterIdx];
            if (prev.no) {
                suggestedNo = this.suggestNextPsItemNo(prev.no);
            }
        } else if (sched && sched.materials) {
            suggestedNo = (sched.materials.length + 1).toString();
        }
        this.psNewMaterial = {
            no: suggestedNo,
            desc: '',
            unit: 'No.',
            rate: 0,
            codeSearch: '',
            sapCode: '',
            sapDescription: '',
            sapUom: 'No',
            insertAfterIdx: insertAfterIdx !== undefined ? insertAfterIdx : -1
        };
        this.psExtraItemSuggestions = [];
        this.showPsExtraItemSuggest = false;
        this.showPsAddMaterialModal = true;
    },

    onPsExtraItemCodeSearch() {
        const query = (this.psNewMaterial && this.psNewMaterial.codeSearch || '').trim().toLowerCase();
        if (!query) {
            this.psExtraItemSuggestions = (this.sapMaterialsMaster || []).slice(0, 15);
            this.showPsExtraItemSuggest = true;
            return;
        }
        const list = this.sapMaterialsMaster || [];
        this.psExtraItemSuggestions = list.filter(s => {
            const c = String(s.code || '').toLowerCase();
            const d = String(s.desc || '').toLowerCase();
            return c.includes(query) || d.includes(query);
        }).slice(0, 20);
        this.showPsExtraItemSuggest = true;
    },

    selectPsExtraItemCode(mat) {
        if (!mat) return;
        const code = mat.code || mat.itemCode || '';
        const desc = mat.desc || mat.sapDescription || '';
        const uom = mat.uom || mat.sapUom || 'No.';
        this.psNewMaterial.sapCode = code;
        this.psNewMaterial.codeSearch = code ? `[${code}] ${desc}` : desc;
        if (!this.psNewMaterial.desc || this.psNewMaterial.desc === '') {
            this.psNewMaterial.desc = desc;
        }
        this.psNewMaterial.sapDescription = desc;
        this.psNewMaterial.unit = uom;
        this.psNewMaterial.sapUom = uom;
        this.showPsExtraItemSuggest = false;
    },


    suggestNextPsItemNo(currentNo) {
        if (!currentNo) return '';
        currentNo = String(currentNo).trim();
        const matchLetter = currentNo.match(/^(\d+)([a-zA-Z])$/);
        if (matchLetter) {
            const prefix = matchLetter[1];
            const nextChar = String.fromCharCode(matchLetter[2].charCodeAt(0) + 1);
            return prefix + nextChar;
        }
        const matchNum = currentNo.match(/^(\d+)$/);
        if (matchNum) {
            return matchNum[1] + 'a';
        }
        return currentNo + 'a';
    },

    movePoleScheduleMaterialUp(mIdx) {
        if (this.isFinalized || mIdx <= 0) return;
        const k = this.selectedPoleScheduleKey || '907';
        const sched = this.getCurrentPoleSchedule();
        if (!sched || !Array.isArray(sched.materials)) return;

        const prevIdx = mIdx - 1;
        const tmp = sched.materials[mIdx];
        sched.materials[mIdx] = sched.materials[prevIdx];
        sched.materials[prevIdx] = tmp;

        // Swap quantities
        if (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) {
            const qMat = this.poleScheduleQuantities[k];
            Object.keys(qMat).forEach(lIdx => {
                const row = qMat[lIdx];
                if (row) {
                    const v1 = row[mIdx];
                    const v2 = row[prevIdx];
                    if (v2 !== undefined) row[mIdx] = v2; else delete row[mIdx];
                    if (v1 !== undefined) row[prevIdx] = v1; else delete row[prevIdx];
                }
            });
        }

        if (this.poleSchedules) {
            this.poleSchedules[k] = sched;
            this.poleSchedules = { ...this.poleSchedules };
        }
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(k);
        }
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.saveToStorage();
    },

    movePoleScheduleMaterialDown(mIdx) {
        const k = this.selectedPoleScheduleKey || '907';
        const sched = this.getCurrentPoleSchedule();
        if (!sched || !Array.isArray(sched.materials)) return;
        if (this.isFinalized || mIdx >= sched.materials.length - 1) return;

        const nextIdx = mIdx + 1;
        const tmp = sched.materials[mIdx];
        sched.materials[mIdx] = sched.materials[nextIdx];
        sched.materials[nextIdx] = tmp;

        // Swap quantities
        if (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) {
            const qMat = this.poleScheduleQuantities[k];
            Object.keys(qMat).forEach(lIdx => {
                const row = qMat[lIdx];
                if (row) {
                    const v1 = row[mIdx];
                    const v2 = row[nextIdx];
                    if (v2 !== undefined) row[mIdx] = v2; else delete row[mIdx];
                    if (v1 !== undefined) row[nextIdx] = v1; else delete row[nextIdx];
                }
            });
        }

        if (this.poleSchedules) {
            this.poleSchedules[k] = sched;
            this.poleSchedules = { ...this.poleSchedules };
        }
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(k);
        }
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.saveToStorage();
    },

    duplicatePoleScheduleMaterial(mIdx) {
        if (typeof this.checkAdminElevated === 'function' && !this.isAdminElevated) {
            this.checkAdminElevated(() => this.duplicatePoleScheduleMaterial(mIdx));
            return;
        }
        if (this.isFinalized) {
            this.showToast('Bill is finalized & locked. Unlock first.', '🔒');
            return;
        }
        const k = this.selectedPoleScheduleKey || '907';
        const sched = this.getCurrentPoleSchedule();
        if (!sched || !Array.isArray(sched.materials)) return;
        const origMat = sched.materials[mIdx];
        if (!origMat) return;

        const newMat = JSON.parse(JSON.stringify(origMat));
        newMat.no = this.suggestNextPsItemNo(origMat.no) || (origMat.no ? (origMat.no + 'a') : '');
        newMat.isCustom = true;
        newMat.isExtra = true;

        const insertIdx = mIdx + 1;
        sched.materials.splice(insertIdx, 0, newMat);

        // Shift quantities keys
        if (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) {
            const qMat = this.poleScheduleQuantities[k];
            Object.keys(qMat).forEach(lIdx => {
                const row = qMat[lIdx];
                if (row) {
                    const newRow = {};
                    Object.keys(row).forEach(mStr => {
                        const m = Number(mStr);
                        if (m < insertIdx) {
                            newRow[m] = row[m];
                        } else {
                            newRow[m + 1] = row[m];
                        }
                    });
                    qMat[lIdx] = newRow;
                }
            });
        }

        if (this.poleSchedules) {
            this.poleSchedules[k] = sched;
            this.poleSchedules = { ...this.poleSchedules };
        }
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(k);
        }
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.saveToStorage();
        if (typeof this.persistPoleSchedulesToMasterFile === "function") this.persistPoleSchedulesToMasterFile(true);
        if (typeof this.syncToMongoNow === "function") this.syncToMongoNow({ manual: true }); // added duplicate trigger
        this.showToast(`Item "${newMat.desc}" duplicated below! 📋`, '✅');
    },

    submitAddPoleScheduleMaterial() {
        if (this.isFinalized) {
            this.showToast('Bill is finalized & locked. Unlock first.', '🔒');
            return;
        }
        if (!this.psNewMaterial || !this.psNewMaterial.desc || !this.psNewMaterial.desc.trim()) {
            alert('Please enter Material Description');
            return;
        }

        const k = this.selectedPoleScheduleKey || '907';
        const sched = this.getCurrentPoleSchedule();
        if (!sched || !Array.isArray(sched.materials)) return;

        let code = (this.psNewMaterial.sapCode || '').trim();
        if (!code && this.psNewMaterial.codeSearch) {
            const match = this.psNewMaterial.codeSearch.match(/^\[(.*?)\]/);
            if (match) {
                code = match[1].trim();
            } else if (/^\d{6,10}$/.test(this.psNewMaterial.codeSearch.trim())) {
                code = this.psNewMaterial.codeSearch.trim();
            }
        }

        let sapItem = null;
        if (code && this.sapMaterialsMaster) {
            sapItem = this.sapMaterialsMaster.find(s => s.code === code);
        }
        if (!sapItem && this.psNewMaterial.desc && this.sapMaterialsMaster) {
            const descNorm = this.psNewMaterial.desc.trim().toLowerCase();
            sapItem = this.sapMaterialsMaster.find(s => s.desc && s.desc.trim().toLowerCase() === descNorm);
            if (sapItem && !code) code = sapItem.code;
        }

        const sDesc = (sapItem && sapItem.desc) || this.psNewMaterial.sapDescription || this.psNewMaterial.desc.trim();
        const sUom = (sapItem && sapItem.uom) || this.psNewMaterial.sapUom || this.psNewMaterial.unit || 'No.';
        const itemNo = this.psNewMaterial.no || (sched.materials.length + 1).toString();

        const isSection = this.psNewMaterial.rowType === 'section';
        const newMat = isSection ? {
            no: '',
            desc: this.psNewMaterial.desc.trim(),
            unit: this.psNewMaterial.unit ? this.psNewMaterial.unit.trim() : 'Kg.',
            rate: 0,
            itemCode: '',
            isSection: true,
            isCustom: true
        } : {
            no: itemNo,
            desc: this.psNewMaterial.desc.trim(),
            unit: this.psNewMaterial.unit || sUom || 'No.',
            rate: parseFloat(this.psNewMaterial.rate) || 0,
            itemCode: code,
            sapDescription: sDesc,
            sapUom: sUom,
            docHeader: '0031006347',
            sapItems: code ? [{
                code: code,
                desc: sDesc,
                uom: sUom,
                qty: 1,
                docHeader: '0031006347'
            }] : [],
            isExtra: true,
            isCustom: true
        };

        const insertAfterIdx = Number(this.psNewMaterial.insertAfterIdx);
        if (insertAfterIdx >= 0 && insertAfterIdx < sched.materials.length) {
            const insertIdx = insertAfterIdx + 1;
            sched.materials.splice(insertIdx, 0, newMat);

            // Shift poleScheduleQuantities index keys
            if (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) {
                const qMat = this.poleScheduleQuantities[k];
                Object.keys(qMat).forEach(lIdx => {
                    const row = qMat[lIdx];
                    if (row) {
                        const newRow = {};
                        Object.keys(row).forEach(mStr => {
                            const m = Number(mStr);
                            if (m < insertIdx) {
                                newRow[m] = row[m];
                            } else {
                                newRow[m + 1] = row[m];
                            }
                        });
                        qMat[lIdx] = newRow;
                    }
                });
            }
        } else {
            sched.materials.push(newMat);
        }

        // Reactive updates
        if (this.poleSchedules) {
            this.poleSchedules[k] = sched;
            this.poleSchedules = { ...this.poleSchedules };
        }
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(k);
        }
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.showPsAddMaterialModal = false;
        this.saveToStorage();
        if (typeof this.persistPoleSchedulesToMasterFile === 'function') {
            this.persistPoleSchedulesToMasterFile(true);
        }
        if (typeof this.syncToMongoNow === 'function') {
            this.syncToMongoNow({ manual: true });
        }
        this.showToast(`Item "${newMat.desc}" added with SAP Code [${code || 'N/A'}]! 🎉`, '✅');
    },

    removePoleScheduleMaterial(mIdx) {
        if (typeof this.checkAdminElevated === 'function' && !this.isAdminElevated) {
            this.checkAdminElevated(() => this.removePoleScheduleMaterial(mIdx));
            return;
        }
        if (this.isFinalized) {
            this.showToast('Bill is finalized & locked. Unlock first.', '🔒');
            return;
        }
        const k = this.selectedPoleScheduleKey || '907';
        const sched = this.getCurrentPoleSchedule();
        if (!sched || !Array.isArray(sched.materials)) return;
        const mat = sched.materials[mIdx];
        if (!mat) return;

        const name = mat.desc || (`Item ${mIdx + 1}`);
        if (!confirm(`Delete "${name}" from Pole Schedule ${k}?`)) return;

        sched.materials.splice(mIdx, 1);

        // Adjust quantities index keys
        if (this.poleScheduleQuantities && this.poleScheduleQuantities[k]) {
            const qMat = this.poleScheduleQuantities[k];
            Object.keys(qMat).forEach(lIdx => {
                const row = qMat[lIdx];
                if (row) {
                    const newRow = {};
                    Object.keys(row).forEach(mStr => {
                        const m = Number(mStr);
                        if (m < mIdx) {
                            newRow[m] = row[m];
                        } else if (m > mIdx) {
                            newRow[m - 1] = row[m];
                        }
                    });
                    qMat[lIdx] = newRow;
                }
            });
        }

        if (this.poleSchedules) {
            this.poleSchedules[k] = sched;
            this.poleSchedules = { ...this.poleSchedules };
        }
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(k);
        }
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.saveToStorage();
        if (typeof this.persistPoleSchedulesToMasterFile === "function") this.persistPoleSchedulesToMasterFile(true);
        if (typeof this.syncToMongoNow === 'function') this.syncToMongoNow({ manual: true });
        this.showToast(`Item "${name}" removed from Pole Schedule ${k}`, '🗑️');
    },

    async persistPoleSchedulesToMasterFile(silent = false) {
        if (typeof this.persistContractorMapping === 'function') {
            return this.persistContractorMapping(silent);
        }
        try {
            if (!this.poleSchedules || typeof this.poleSchedules !== "object" || Object.keys(this.poleSchedules).length === 0) {
                if (!silent && typeof this.showToast === "function") this.showToast("No pole schedules found to save", "⚠️");
                return false;
            }

            // 1. Keep localStorage updated
            try {
                localStorage.setItem("lk_billing_pole_schedules_v1", JSON.stringify(this.poleSchedules));
            } catch (e) { }

            // 2. Keep in-memory window.defaultPoleSchedules updated
            if (typeof window !== "undefined") {
                window.defaultPoleSchedules = JSON.parse(JSON.stringify(this.poleSchedules));
            }

            // 3. Send to API to hardcode directly to js/data/default-pole-schedules.js on disk & Cloud
            let savedToFile = false;
            const payload = JSON.stringify({ poleSchedules: this.poleSchedules });
            const headers = { "Content-Type": "application/json" };
            try {
                const k = localStorage.getItem("billing_api_key");
                if (k) headers["x-api-key"] = k;
            } catch (e) { }

            const endpoints = [
                "/api/save-default-pole-schedules",
                "http://localhost:3000/api/save-default-pole-schedules"
            ];

            for (const ep of endpoints) {
                try {
                    const res = await fetch(ep, {
                        method: "POST",
                        headers,
                        body: payload
                    });
                    if (res.ok) {
                        const json = await res.json().catch(() => null);
                        if (json && json.success) {
                            savedToFile = true;
                            break;
                        }
                    }
                } catch (netErr) { }
            }

            // 4. Also trigger background sync to MongoDB Cloud so all PCs get it immediately
            if (typeof this.syncToMongoNow === "function") {
                try { this.syncToMongoNow({ manual: false }); } catch (e) { }
            }

            if (savedToFile) {
                if (!silent && typeof this.showToast === "function") {
                    this.showToast("💾 Default master pole schedules hard-coded to disk & cloud successfully!", "✅");
                }
                return true;
            } else {
                if (!silent) {
                    this.downloadDefaultPoleSchedulesFile();
                    if (typeof this.showToast === "function") {
                        this.showToast("💾 Downloaded default-pole-schedules.js. Replace file in js/data/ to hard-code.", "ℹ️");
                    }
                }
                return false;
            }
        } catch (err) {
            console.error("persistPoleSchedulesToMasterFile error:", err);
            if (!silent && typeof this.showToast === "function") {
                this.showToast("Save failed: " + (err.message || "Unknown error"), "❌");
            }
            return false;
        }
    },

    downloadDefaultPoleSchedulesFile() {
        try {
            if (!this.poleSchedules || typeof this.poleSchedules !== "object") {
                if (typeof this.showToast === "function") this.showToast("No pole schedules to download", "⚠️");
                return;
            }
            const content = "/**\n * @file Default Pole Schedules Master Data\n * @description Standard bill-of-materials pole schedules for 11 KV RSJ/PSC line activities.\n * Hard-coded Master Defaults (Auto-updated from UI Mapping).\n */\n\nconst defaultPoleSchedules = " + JSON.stringify(this.poleSchedules, null, 2) + ";\n\nif (typeof window !== \"undefined\") {\n    window.defaultPoleSchedules = defaultPoleSchedules;\n}\nif (typeof module !== \"undefined\" && module.exports) {\n    module.exports = defaultPoleSchedules;\n}\n";
            const blob = new Blob([content], { type: "application/javascript;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "default-pole-schedules.js";
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 5000);
        } catch (err) {
            console.error("downloadDefaultPoleSchedulesFile error:", err);
            if (typeof this.showToast === "function") this.showToast("Download failed: " + (err.message || "Unknown"), "❌");
        }
    },

    resetPoleScheduleToDefault(key) {
        const k = key || this.selectedPoleScheduleKey || '907';
        if (typeof defaultPoleSchedules === 'undefined' || !defaultPoleSchedules[k]) {
            if (typeof this.showToast === 'function') this.showToast('Default schedule for ' + k + ' not found', '⚠️');
            return;
        }
        const count = defaultPoleSchedules[k].materials ? defaultPoleSchedules[k].materials.length : 0;
        if (!confirm('Reset Pole Schedule ' + k + ' to the official default master data?\n\n(Total ' + count + ' items will be loaded.)')) return;
        if (!this.poleSchedules) this.poleSchedules = {};
        this.poleSchedules[k] = JSON.parse(JSON.stringify(defaultPoleSchedules[k]));
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(k);
        }
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.saveToStorage();
        if (typeof this.persistPoleSchedulesToMasterFile === 'function') {
            this.persistPoleSchedulesToMasterFile(true);
        }
        if (typeof this.showToast === 'function') this.showToast('Pole Schedule ' + k + ' successfully reset to official default master (' + count + ' items)!', '✅');
    },

    async exportPoleScheduleExcel(onlyFiltered = false) {
        const k = this.selectedPoleScheduleKey || '907';
        const sched = this.getCurrentPoleSchedule();
        const mats = (onlyFiltered && typeof this.getFilteredPoleScheduleMaterials === 'function')
            ? this.getFilteredPoleScheduleMaterials()
            : this.getPoleScheduleMaterials();
        const locs = (typeof this.getPoleScheduleLocations === 'function' ? this.getPoleScheduleLocations(k) : [{ name: 'Location 1' }]);
        const contractorName = (typeof this.getContractorDisplayName === 'function') ? this.getContractorDisplayName() : (this.selectedContractorName || 'CONTRACTOR');
        const billNo = this.effectiveBillNo || (this.invoiceData && this.invoiceData.invoiceNo) || 'BILL';
        const woNo = (this.invoiceData && this.invoiceData.workOrderNo) || '—';
        const feederName = (this.invoiceData && this.invoiceData.feederName) || '—';
        const pctStage1 = Number(this.pctStage1) || 85;
        const stage1Ratio = pctStage1 / 100;
        const cleanK = String(k).replace(/[^a-zA-Z0-9_-]/g, '_');
        const cleanContractor = contractorName.replace(/[^a-zA-Z0-9]/g, '_');
        const cleanBillNo = String(billNo).replace(/[^a-zA-Z0-9_-]/g, '_');
        const filterSuffix = onlyFiltered ? `_Filtered_${mats.filter(m => !m.isSection).length}_Items` : '';
        const filename = `Pole_Schedule_${cleanK}_${cleanContractor}_${cleanBillNo}${filterSuffix}.xlsx`;

        // 🌟 Helper for 1-based column number to letter ('A', 'B', ... 'Z', 'AA', etc.)
        const colNumToLetter = (colNum) => {
            let temp, letter = '';
            let n = colNum;
            while (n > 0) {
                temp = (n - 1) % 26;
                letter = String.fromCharCode(temp + 65) + letter;
                n = Math.floor((n - temp - 1) / 26);
            }
            return letter;
        };

        const totalCols = 8 + locs.length;
        const lastColLetter = colNumToLetter(totalCols);
        const firstLocCol = colNumToLetter(5);
        const lastLocCol = colNumToLetter(4 + locs.length);
        const totQtyCol = colNumToLetter(5 + locs.length);
        const rateCol = colNumToLetter(6 + locs.length);
        const amt100Col = colNumToLetter(7 + locs.length);
        const amtStage1Col = colNumToLetter(8 + locs.length);

        // 🌟 1. Primary: Use ExcelJS for rich, beautiful, formula-driven Excel export
        if (typeof ExcelJS !== 'undefined') {
            if (typeof this.showToast === 'function') this.showToast('Generating formatted Pole Schedule Excel...', '⏳');
            const workbook = new ExcelJS.Workbook();
            workbook.creator = 'Billing Pro Studio';
            workbook.created = new Date();

            const sheetName = (onlyFiltered ? `Filtered_${cleanK}` : `Pole_Schedule_${cleanK}`).substring(0, 31);
            const ws = workbook.addWorksheet(sheetName, {
                views: [{ showGridLines: false }],
                pageSetup: {
                    paperSize: 9, // A4
                    orientation: 'landscape',
                    fitToPage: true,
                    fitToWidth: 1,
                    fitToHeight: 0,
                    horizontalCentered: true,
                    margins: { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }
                }
            });

            const thinBorder = {
                top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
            };
            const headerBorder = {
                top: { style: 'medium', color: { argb: 'FF0F172A' } },
                left: { style: 'thin', color: { argb: 'FF334155' } },
                bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
                right: { style: 'thin', color: { argb: 'FF334155' } }
            };
            const doubleBottomBorder = {
                top: { style: 'thin', color: { argb: 'FF0F172A' } },
                left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                bottom: { style: 'double', color: { argb: 'FF0F172A' } },
                right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
            };

            // 🏢 Row 1: Company Header Banner
            ws.mergeCells(`A1:${lastColLetter}1`);
            const r1 = ws.getCell('A1');
            r1.value = 'ASHOKA BUILDCON LIMITED — RDSS T-10 GADCHIROLI';
            r1.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
            r1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
            r1.alignment = { horizontal: 'center', vertical: 'middle' };
            ws.getRow(1).height = 30;

            // 📐 Row 2: Schedule Title Banner
            ws.mergeCells(`A2:${lastColLetter}2`);
            const r2 = ws.getCell('A2');
            r2.value = `${(sched.title || ('POLE SCHEDULE — ' + k)).toUpperCase()} ${onlyFiltered ? '(FILTERED ITEMS)' : ''}`;
            r2.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
            r2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
            r2.alignment = { horizontal: 'center', vertical: 'middle' };
            ws.getRow(2).height = 24;

            // 📋 Row 3: Meta Information Banner
            ws.mergeCells(`A3:${lastColLetter}3`);
            const r3 = ws.getCell('A3');
            const dateStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
            r3.value = `Contractor: ${contractorName}    |    Bill / RA No: ${billNo}    |    Work Order: ${woNo}    |    Feeder: ${feederName}    |    Date: ${dateStr}`;
            r3.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
            r3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
            r3.alignment = { horizontal: 'center', vertical: 'middle' };
            r3.border = thinBorder;
            ws.getRow(3).height = 22;

            // Row 4: Spacer
            ws.getRow(4).height = 8;

            // 🏷️ Row 5: Table Header
            const headerRow = ws.getRow(5);
            const headers = ['Item No', 'SAP Code', 'Material Description', 'Unit'];
            locs.forEach(loc => headers.push(loc.name || 'Location'));
            headers.push('Total Qty', 'Unit Rate (₹)', '100% Amount (₹)', `${pctStage1}% Amount (₹)`);
            headerRow.values = headers;
            headerRow.height = 32;

            headerRow.eachCell((cell, colIdx) => {
                cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
                if (colIdx >= 5 && colIdx <= 4 + locs.length) {
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
                } else if (colIdx > 4 + locs.length) {
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
                } else {
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
                }
                cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
                cell.border = headerBorder;
            });

            let curRow = 6;
            const startDataRow = 6;
            const dataRowIndices = [];

            // 📝 Data Rows
            mats.forEach((m, mIdx) => {
                const origIdx = m.origIndex !== undefined ? m.origIndex : mIdx;
                const row = ws.getRow(curRow);

                if (m.isSection) {
                    ws.mergeCells(`A${curRow}:${lastColLetter}${curRow}`);
                    const secCell = row.getCell(1);
                    secCell.value = window.sanitizeExcelText ? window.sanitizeExcelText(m.desc || '') : (m.desc || '');
                    secCell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF1E1B4B' } };
                    secCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E7FF' } };
                    secCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
                    row.height = 24;
                    for (let c = 1; c <= totalCols; c++) {
                        row.getCell(c).border = thinBorder;
                    }
                    curRow++;
                    return;
                }

                dataRowIndices.push(curRow);
                row.height = 21;

                // Alternating zebra striping
                const isEven = (dataRowIndices.length % 2 === 0);
                const rowBg = isEven ? 'FFFFFFFF' : 'FFF8FAFC';

                // Col A: Item No
                const cNo = row.getCell(1);
                cNo.value = window.sanitizeExcelText ? window.sanitizeExcelText(m.no || '') : (m.no || '');
                cNo.alignment = { horizontal: 'center', vertical: 'middle' };
                cNo.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };

                // Col B: SAP Code
                const cSap = row.getCell(2);
                cSap.value = m.itemCode ? String(m.itemCode).trim() : '—';
                cSap.alignment = { horizontal: 'center', vertical: 'middle' };
                cSap.font = { name: 'Calibri', size: 9.5, bold: !!m.itemCode, color: { argb: m.itemCode ? 'FF0F172A' : 'FF94A3B8' } };
                cSap.numFmt = '@';

                // Col C: Description
                const cDesc = row.getCell(3);
                cDesc.value = window.sanitizeExcelText ? window.sanitizeExcelText(m.desc || '') : (m.desc || '');
                cDesc.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true, indent: 1 };
                cDesc.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };

                // Col D: Unit
                const cUnit = row.getCell(4);
                cUnit.value = window.sanitizeExcelText ? window.sanitizeExcelText(m.unit || '') : (m.unit || '');
                cUnit.alignment = { horizontal: 'center', vertical: 'middle' };
                cUnit.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF475569' } };

                // Dynamic Location Columns (Col E .. lastLocCol)
                locs.forEach((_, lIdx) => {
                    const cLoc = row.getCell(5 + lIdx);
                    const q = this.getPoleScheduleCellQty(lIdx, origIdx);
                    const num = (q !== '' && q !== null && q !== undefined)
                        ? (typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(q))) : parseFloat(q))
                        : '';
                    if (num !== '' && !isNaN(num) && num > 0) {
                        cLoc.value = num;
                        cLoc.numFmt = Number.isInteger(num) ? '#,##0' : '#,##0.00';
                    } else {
                        cLoc.value = '';
                    }
                    cLoc.alignment = { horizontal: 'right', vertical: 'middle' };
                    cLoc.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
                });

                // Total Qty (Col totQtyCol)
                const cTotQty = row.getCell(5 + locs.length);
                const totQtyVal = this.getPoleScheduleItemTotalQty(origIdx);
                const sumFormula = locs.length === 1
                    ? `${firstLocCol}${curRow}`
                    : `SUM(${firstLocCol}${curRow}:${lastLocCol}${curRow})`;
                cTotQty.value = { formula: sumFormula, result: totQtyVal > 0 ? totQtyVal : 0 };
                cTotQty.numFmt = '#,##0.00';
                cTotQty.alignment = { horizontal: 'right', vertical: 'middle' };
                cTotQty.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };

                // Unit Rate (Col rateCol)
                const cRate = row.getCell(6 + locs.length);
                const rateVal = this.getPoleScheduleRateValue(m, k);
                cRate.value = rateVal > 0 ? rateVal : 0;
                cRate.numFmt = '#,##0.00';
                cRate.alignment = { horizontal: 'right', vertical: 'middle' };
                cRate.font = { name: 'Calibri', size: 10, color: { argb: 'FF334155' } };

                // 100% Amount (Col amt100Col)
                const cAmt100 = row.getCell(7 + locs.length);
                const amt100Val = this.getPoleScheduleItemAmount100(m, origIdx);
                cAmt100.value = { formula: `${totQtyCol}${curRow}*${rateCol}${curRow}`, result: amt100Val > 0 ? amt100Val : 0 };
                cAmt100.numFmt = '#,##0.00';
                cAmt100.alignment = { horizontal: 'right', vertical: 'middle' };
                cAmt100.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };

                // Stage 1 (85%) Amount (Col amtStage1Col)
                const cAmtS1 = row.getCell(8 + locs.length);
                const amtS1Val = this.getPoleScheduleItemAmountStage1(m, origIdx);
                cAmtS1.value = { formula: `${amt100Col}${curRow}*${stage1Ratio}`, result: amtS1Val > 0 ? amtS1Val : 0 };
                cAmtS1.numFmt = '#,##0.00';
                cAmtS1.alignment = { horizontal: 'right', vertical: 'middle' };
                cAmtS1.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFB45309' } };

                // Apply borders & zebra fill
                for (let c = 1; c <= totalCols; c++) {
                    const cell = row.getCell(c);
                    cell.border = thinBorder;
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
                }

                curRow++;
            });

            const endDataRow = curRow - 1;

            // 🌟 Grand Total Footer Row
            const totRow = ws.getRow(curRow);
            totRow.height = 28;

            ws.mergeCells(`A${curRow}:D${curRow}`);
            const totLabelCell = totRow.getCell(1);
            totLabelCell.value = String(k).startsWith('dept_') ? 'TOTAL (DEPARTMENTAL BILL)' : `TOTAL (ACTIVITY ${k})`;
            totLabelCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
            totLabelCell.alignment = { horizontal: 'right', vertical: 'middle' };

            // Location Totals
            locs.forEach((_, lIdx) => {
                const cLocTot = totRow.getCell(5 + lIdx);
                const colLet = colNumToLetter(5 + lIdx);
                cLocTot.value = (endDataRow >= startDataRow) ? { formula: `SUM(${colLet}${startDataRow}:${colLet}${endDataRow})` } : 0;
                cLocTot.numFmt = '#,##0.00';
                cLocTot.alignment = { horizontal: 'right', vertical: 'middle' };
                cLocTot.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0F172A' } };
            });

            // Total Qty
            const totQtyCell = totRow.getCell(5 + locs.length);
            totQtyCell.value = (endDataRow >= startDataRow) ? { formula: `SUM(${totQtyCol}${startDataRow}:${totQtyCol}${endDataRow})` } : 0;
            totQtyCell.numFmt = '#,##0.00';
            totQtyCell.alignment = { horizontal: 'right', vertical: 'middle' };
            totQtyCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF047857' } };

            // Unit Rate
            const totRateCell = totRow.getCell(6 + locs.length);
            totRateCell.value = '—';
            totRateCell.alignment = { horizontal: 'center', vertical: 'middle' };
            totRateCell.font = { name: 'Calibri', size: 10, color: { argb: 'FF94A3B8' } };

            // Total 100% Amount
            const totAmt100Cell = totRow.getCell(7 + locs.length);
            totAmt100Cell.value = (endDataRow >= startDataRow) ? { formula: `SUM(${amt100Col}${startDataRow}:${amt100Col}${endDataRow})` } : 0;
            totAmt100Cell.numFmt = '₹#,##0.00';
            totAmt100Cell.alignment = { horizontal: 'right', vertical: 'middle' };
            totAmt100Cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };

            // Total Stage 1 Amount
            const totAmtS1Cell = totRow.getCell(8 + locs.length);
            totAmtS1Cell.value = (endDataRow >= startDataRow) ? { formula: `SUM(${amtStage1Col}${startDataRow}:${amtStage1Col}${endDataRow})` } : 0;
            totAmtS1Cell.numFmt = '₹#,##0.00';
            totAmtS1Cell.alignment = { horizontal: 'right', vertical: 'middle' };
            totAmtS1Cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFB45309' } };

            for (let c = 1; c <= totalCols; c++) {
                const cell = totRow.getCell(c);
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } }; // Warm Champagne
                cell.border = doubleBottomBorder;
            }

            // 📏 Set Generous & Exact Column Widths
            ws.getColumn(1).width = 10; // Item No
            ws.getColumn(2).width = 16; // SAP Code
            ws.getColumn(3).width = 46; // Description
            ws.getColumn(4).width = 10; // Unit
            locs.forEach((_, lIdx) => {
                ws.getColumn(5 + lIdx).width = 16; // Location columns
            });
            ws.getColumn(5 + locs.length).width = 16; // Total Qty
            ws.getColumn(6 + locs.length).width = 15; // Unit Rate
            ws.getColumn(7 + locs.length).width = 18; // 100% Amount
            ws.getColumn(8 + locs.length).width = 18; // Stage 1 Amount

            // ✍️ 5-Box Authorized Signatory Sign-off Block (with 5 lines gap above)
            (this.addStandardSignOffBlock || (window.ExportModule && window.ExportModule.addStandardSignOffBlock))(ws, curRow + 1, totalCols);

            // Download file in browser
            const buffer = await workbook.xlsx.writeBuffer();
            const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
            if (typeof this.showToast === 'function') this.showToast(`Excel downloaded: ${filename} 🎉`, '📗');
            return;
        }

        // 🌟 2. Fallback to XLSX if ExcelJS is not present
        if (typeof XLSX === 'undefined') {
            if (typeof this.showToast === 'function') this.showToast('Excel export library not available', '❌');
            return;
        }

        const rows = [];
        rows.push([`ASHOKA BUILDCON LIMITED — RDSS T-10 GADCHIROLI`]);
        rows.push([`${sched.title || ('Pole Schedule ' + k)} ${onlyFiltered ? '(FILTERED ITEMS)' : ''}`]);
        rows.push([`Contractor: ${contractorName} | Bill No: ${billNo} | Work Order: ${woNo} | Date: ${new Date().toLocaleDateString('en-IN')}`]);
        rows.push([]);

        // Header row
        const header = ['Item No', 'SAP Code', 'Material Description', 'Unit'];
        locs.forEach(loc => header.push(loc.name || 'Location'));
        header.push('Total Qty', 'Unit Rate', '100% Amount', `${pctStage1}% Amount`);
        rows.push(header);

        let runningTotQty = 0;
        let runningAmt100 = 0;
        let runningAmtStage1 = 0;

        // Data rows
        mats.forEach((m, mIdx) => {
            const origIdx = m.origIndex !== undefined ? m.origIndex : mIdx;
            if (m.isSection) {
                const secRow = ['', '', m.desc || '', m.unit || ''];
                locs.forEach(() => secRow.push(''));
                secRow.push('', '', '', '');
                rows.push(secRow);
                return;
            }
            const row = [
                m.no || '',
                m.itemCode || '',
                m.desc || '',
                m.unit || ''
            ];
            locs.forEach((_, lIdx) => {
                const q = this.getPoleScheduleCellQty(lIdx, origIdx);
                const num = q !== '' ? (typeof this.evalGridFormula === 'function' ? Number(this.evalGridFormula(String(q))) : parseFloat(q)) : '';
                row.push(num !== '' && !isNaN(num) ? num : '');
            });
            const totQty = this.getPoleScheduleItemTotalQty(origIdx);
            const amt100 = this.getPoleScheduleItemAmount100(m, origIdx);
            const amtStage1 = this.getPoleScheduleItemAmountStage1(m, origIdx);
            row.push(totQty > 0 ? totQty : '');
            row.push(this.getPoleScheduleRateValue(m, k));
            row.push(amt100 > 0 ? amt100 : '');
            row.push(amtStage1 > 0 ? amtStage1 : '');
            rows.push(row);

            if (!m.isSection && !m.isSpan) {
                runningTotQty += totQty;
                runningAmt100 += amt100;
                runningAmtStage1 += amtStage1;
            }
        });

        // Total row
        const totalRow = [onlyFiltered ? 'TOTAL (FILTERED)' : 'TOTAL', '', '', ''];
        locs.forEach(() => totalRow.push(''));
        totalRow.push(Math.round(runningTotQty * 100) / 100, '', Math.round(runningAmt100 * 100) / 100, Math.round(runningAmtStage1 * 100) / 100);
        rows.push(totalRow);

        const ws = XLSX.utils.aoa_to_sheet(rows);
        const colWidths = [{ wch: 10 }, { wch: 16 }, { wch: 45 }, { wch: 10 }];
        locs.forEach(() => colWidths.push({ wch: 15 }));
        colWidths.push({ wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 16 });
        ws['!cols'] = colWidths;

        const wb = XLSX.utils.book_new();
        const sheetName = (onlyFiltered ? `Filtered_${cleanK}` : `Pole_Schedule_${cleanK}`).substring(0, 31);
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
        XLSX.writeFile(wb, filename);
        if (typeof this.showToast === 'function') this.showToast(`Excel exported: ${filename}`, '📗');
    },

    // ─── CONTRACTOR SAP STOCK VERIFICATION & RED ALERT (User Requested) ───
    getActiveContractorSapStock() {
        const shared = this.getReconciliationIssueStock || (window.BillingModule && window.BillingModule.getReconciliationIssueStock);
        if (typeof shared === 'function') return shared.call(this);
        if (typeof this.getContractorSapIssues === 'function') {
            return this.getContractorSapIssues();
        }
        return this.currentContractorSap || null;
    },

    isSapCodeIssuedToActiveContractor(code) {
        if (!code || code === 'N/A' || code === 'NA' || String(code).startsWith('EXTRA-')) return null;
        const s = this.getActiveContractorSapStock();
        if (!s || !s.materials) return null;
        const item = s.materials[String(code).trim()];
        if (!item) return false;
        const net = Number(item.netIssue !== undefined ? item.netIssue : (item.issuedQty || 0));
        const gross = Number(item.grossIssue !== undefined ? item.grossIssue : 0);
        return (net > 0 || gross > 0);
    },

    isPoleScheduleItemUnissued(item) {
        if (!item || item.isSection || item.isSpan) return false;
        const s = this.getActiveContractorSapStock();
        if (!s || !s.materials) return false; // Agar koi contractor select nahi hai to alert na dikhayein

        const codes = [];
        if (item.itemCode && item.itemCode !== 'N/A' && item.itemCode !== 'NA' && !String(item.itemCode).startsWith('EXTRA-')) {
            String(item.itemCode).split(/[,|\/]/).forEach(c => {
                let clean = c.replace(/\(Store\)/i, '').trim();
                if (clean && clean !== 'N/A' && clean !== 'NA' && !codes.includes(clean)) codes.push(clean);
            });
        }
        if (Array.isArray(item.sapItems)) {
            item.sapItems.forEach(si => {
                let clean = String(si && si.code || '').replace(/\(Store\)/i, '').trim();
                if (clean && clean !== 'N/A' && clean !== 'NA' && !String(clean).startsWith('EXTRA-') && !codes.includes(clean)) {
                    codes.push(clean);
                }
            });
        }
        if (codes.length === 0) return false; // Abhi code map nahi hua

        // Agar kisi bhi mapped SAP code par contractor ko issue hai to unissued nahi hai
        const anyIssued = codes.some(c => this.isSapCodeIssuedToActiveContractor(c) === true);
        return !anyIssued;
    },

    getPoleScheduleItemStockTooltip(item) {
        if (!item || item.isSection || item.isSpan) return '';
        const s = this.getActiveContractorSapStock();
        const cName = (s && s.contractorName) || this.selectedContractorName || 'Contractor';
        if (!item.itemCode || item.itemCode === 'N/A') return 'Click to map SAP code';
        if (this.isPoleScheduleItemUnissued(item)) {
            return `⚠️ No stock issued to contractor '${cName}' for code [${item.itemCode}] (Reconciliation Net Issue: 0). Click to edit the SAP code.`;
        }
        const codes = [];
        String(item.itemCode).split(/[,|\/]/).forEach(c => {
            let clean = c.replace(/\(Store\)/i, '').trim();
            if (clean && clean !== 'N/A' && clean !== 'NA' && !codes.includes(clean)) codes.push(clean);
        });
        if (Array.isArray(item.sapItems)) {
            item.sapItems.forEach(si => {
                let clean = String(si && si.code || '').replace(/\(Store\)/i, '').trim();
                if (clean && clean !== 'N/A' && clean !== 'NA' && !codes.includes(clean)) codes.push(clean);
            });
        }
        if (s && s.materials) {
            const found = [];
            codes.forEach(c => {
                if (s.materials[c]) {
                    const m = s.materials[c];
                    const net = Number(m.netIssue !== undefined ? m.netIssue : (m.issuedQty || 0));
                    if (net > 0) found.push(`[${c}] ${net} ${m.uom || item.unit || ''}`);
                }
            });
            if (found.length > 0) {
                return `📦 Stock OK (${cName}): ${found.join(', ')} (Reco Net Issue). Click to edit.`;
            }
        }
        return item.sapDescription ? (item.sapDescription + ' (Click to edit SAP Code)') : 'Click to edit SAP Code';
    },

    getPoleScheduleCellTooltip(item, lIdx) {
        if (!item) return '';
        const qty = this.getPoleScheduleCellQty(lIdx, item.origIndex);
        if (this.isPoleScheduleItemUnissued(item) && Number(qty) > 0) {
            const s = this.getActiveContractorSapStock();
            const cName = (s && s.contractorName) || this.selectedContractorName || 'Contractor';
            return `⚠️ No stock issued to contractor '${cName}' for item ${item.itemCode || ''} (Reconciliation Net Issue: 0).`;
        }
        if (this.isPoleScheduleConcreteItem(item)) {
            const auger = (typeof this.getPoleScheduleConcretingConfig === 'function') ? this.getPoleScheduleConcretingConfig(this.selectedPoleScheduleKey).augerSize : this.selectedAugerSize;
            return '🧱 Auto-calculated Concreting from poles + HT Stay Sets (clamps excluded), Auger ' + auger + ' inch: ' + (qty || '0') + ' ' + (item.unit || '');
        }
        if (this.isPoleScheduleNutBoltItem(item)) {
            const w = this.poleScheduleNutBoltUnitWeight(item);
            const n = parseFloat(qty) || 0;
            const kg = Math.round(n * w * 1000) / 1000;
            return `🔩 Nut Bolt: ${n} Nos × ${w} kg/pc = ${kg} Kg (Weight transfers to the Activity Sheet automatically)`;
        }
        return '';
    }
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = window.PoleScheduleModule;
}

