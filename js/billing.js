/**
 * @file Billing, Invoice & Contractor Module
 * @description Handles all billing calculations, tax invoice generation,
 * GST management, and contractor database CRUD operations.
 *
 * @module BillingModule
 * @since v2.0
 */

const reconciliationIssueCache = new WeakMap();
window.BillingModule = {
    // Reconciliation and schedule warnings must use the same issue baseline.
    getReconciliationIssueStock() {
        const stock = typeof this.getContractorSapIssues === 'function' ? this.getContractorSapIssues() : this.currentContractorSap;
        const old = typeof this.getContractorOldReco === 'function' ? this.getContractorOldReco() : null;
        if (!stock && !old) return null;
        const cached = reconciliationIssueCache.get(this);
        if (cached && cached.stock === stock && cached.old === old && cached.customStock === !!this.hasCustomStock && cached.revision === this.recoRevision &&
            cached.date === this.stockAsOnDate && cached.contractor === this.selectedContractorId && cached.name === this.selectedContractorName) return cached.value;
        const materials = { ...(stock && stock.materials || {}) };
        Object.entries(old && old.materials || {}).forEach(([code, item]) => {
            // A confirmed/imported full stock snapshot is authoritative. Old reco
            // keeps its consumption history but must not revive missing issues.
            if (this.hasCustomStock) return;
            // An explicit SAP zero, including a posting-date cutoff, wins.
            if (Object.prototype.hasOwnProperty.call(materials, code)) return;
            const net = this.stockAsOnDate ? 0 : Number(item.netIssue !== undefined ? item.netIssue : (item.issuedQty || 0));
            materials[code] = {
                ...item, uom: item.uom || item.unit || 'No',
                netIssue: net, issuedQty: net,
                grossIssue: this.stockAsOnDate ? 0 : Number(item.grossIssue !== undefined ? item.grossIssue : net),
                mrnReturn: this.stockAsOnDate ? 0 : Number(item.mrnReturn || 0)
            };
        });
        const value = { ...(old || {}), ...(stock || {}), materials };
        reconciliationIssueCache.set(this, { stock, old, customStock: !!this.hasCustomStock, revision: this.recoRevision, date: this.stockAsOnDate, contractor: this.selectedContractorId, name: this.selectedContractorName, value });
        return value;
    },
    // ─── SAP STOCK MATERIAL ISSUES AUTO-SYNC ────
    getContractorSapIssues() {
        const _rev = this.recoRevision;
        const _cust = this.hasCustomStock;
        const _asOn = this.stockAsOnDate;
        const stock = window.ContractorSapStock;
        if (!stock) return null;

        const cacheKey = (this.selectedContractorId || '') + '__' + (this.selectedContractorName || '') + '__' + (_rev || 0) + '__' + (_cust ? '1' : '0') + '__' + (_asOn || '');
        if (this._memoContractorSap && this._memoContractorSapKey === cacheKey && this._memoContractorSapSource === stock) {
            return this._memoContractorSap;
        }

        const filterRecordByDate = (rec, asOnDate) => {
            if (!rec || !asOnDate) return rec;
            const filteredMats = {};
            let totalGross = 0;
            let totalMrn = 0;
            let totalNet = 0;

            for (const [code, mat] of Object.entries(rec.materials || {})) {
                let mGross = 0;
                let mMrn = 0;
                for (const [dt, g, m] of (mat.txns || [])) {
                    if (dt && dt <= asOnDate) {
                        mGross += Number(g || 0);
                        mMrn += Number(m || 0);
                    }
                }
                mGross = Math.round(mGross * 1000) / 1000;
                mMrn = Math.round(mMrn * 1000) / 1000;
                const netRound = Math.round((mGross - mMrn) * 1000) / 1000;

                // Keep zero rows so old reconciliation cannot replace filtered stock.
                filteredMats[code] = {
                    code: mat.code,
                    desc: mat.desc,
                    uom: mat.uom,
                    grossIssue: mGross,
                    mrnReturn: mMrn,
                    netIssue: netRound,
                    issuedQty: netRound,
                    txns: mat.txns
                };
                totalGross += mGross;
                totalMrn += mMrn;
                totalNet += netRound;
            }

            return {
                ...rec,
                materialCount: Object.keys(filteredMats).length,
                totalGrossIssue: Math.round(totalGross * 1000) / 1000,
                totalMrnReturn: Math.round(totalMrn * 1000) / 1000,
                totalNetIssue: Math.round(totalNet * 1000) / 1000,
                materials: filteredMats,
                isAsOnFiltered: true,
                asOnDate: asOnDate
            };
        };

        const setMemo = (val) => {
            const finalVal = filterRecordByDate(val, _asOn);
            this._memoContractorSapKey = cacheKey;
            this._memoContractorSap = finalVal;
            this._memoContractorSapSource = stock;
            return finalVal;
        };

        if (this.hasCustomStock && window.BillingStockIdentity) {
            const result = window.BillingStockIdentity.resolve(stock, {
                id: this.selectedContractorId, name: this.selectedContractorName || this.invoiceData?.contractorName || this.projectMeta?.contractorName,
                workOrderNo: this.invoiceData?.workOrderNo || this.projectMeta?.workOrderNo
            }, this.contractorsList || []);
            return setMemo(result.status === 'matched' ? result.matches[0].block : null);
        }

        // 0. Direct match by selectedContractorId
        if (this.selectedContractorId && this.selectedContractorId !== 'custom') {
            const rawId = String(this.selectedContractorId).toLowerCase().replace(/[^a-z0-9]/g, '');
            if (rawId && stock.byContractorNorm && stock.byContractorNorm[rawId]) {
                return setMemo(stock.byContractorNorm[rawId]);
            }
            // Firm object lookup in contractorsList
            const firm = (this.contractorsList || []).find(c => c.id === this.selectedContractorId || (c.id && c.id.startsWith(this.selectedContractorId)));
            if (firm) {
                if (firm.workOrderNo) {
                    const fWo = String(firm.workOrderNo).trim();
                    if (stock.byDocHeader && stock.byDocHeader[fWo]) return setMemo(stock.byDocHeader[fWo]);
                    const m = fWo.match(/\b\d{8}\b/);
                    if (m && stock.byDocHeader && stock.byDocHeader[m[0]]) return setMemo(stock.byDocHeader[m[0]]);
                }
                const fNorm = String(firm.name || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
                if (fNorm && stock.byContractorNorm && stock.byContractorNorm[fNorm]) return setMemo(stock.byContractorNorm[fNorm]);
            }
        }

        // 1. Try work order number from invoiceData / projectMeta
        const rawWo = (this.invoiceData && this.invoiceData.workOrderNo) || (this.projectMeta && this.projectMeta.workOrderNo) || '';
        const wo = String(rawWo).trim();
        if (wo) {
            if (stock.byDocHeader && stock.byDocHeader[wo]) {
                return setMemo(stock.byDocHeader[wo]);
            }
            const m = wo.match(/\b\d{8}\b/);
            if (m && stock.byDocHeader && stock.byDocHeader[m[0]]) {
                return setMemo(stock.byDocHeader[m[0]]);
            }
        }

        // 2. Try contractor name from selectedContractorName / invoiceData / projectMeta
        let cName = this.selectedContractorName;
        if (!cName || cName === 'Select Contractor...' || cName.includes('Custom')) {
            cName = (this.invoiceData && this.invoiceData.contractorName) || (this.projectMeta && this.projectMeta.contractorName) || '';
        }
        if (!cName) return null;

        const cleanName = String(cName).toLowerCase().replace(/^m\/s\.?\s*/i, '');
        const norm = cleanName.replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
        const rawNorm = cleanName.replace(/[^a-z0-9]/g, '');
        if ((!norm && !rawNorm) || !stock.byContractorNorm) return null;

        if (norm && stock.byContractorNorm[norm]) {
            return setMemo(stock.byContractorNorm[norm]);
        }
        if (rawNorm && stock.byContractorNorm[rawNorm]) {
            return setMemo(stock.byContractorNorm[rawNorm]);
        }

        function normStem(s) {
            if (!s) return '';
            return String(s)
                .toLowerCase()
                .replace(/^m\/s\.?\s*/i, '')
                .replace(/\(.*?\)/g, '')
                .replace(/aa+/g, 'a')
                .replace(/ee+/g, 'e')
                .replace(/oo+/g, 'o')
                .replace(/ii+/g, 'i')
                .replace(/gate\b/g, 'gade')
                .replace(/s\b/g, '')
                .replace(/[^a-z0-9]/g, '')
                .trim();
        }

        const stem = normStem(cName);
        if (stem && stock.byContractorNorm[stem]) {
            return setMemo(stock.byContractorNorm[stem]);
        }

        for (const [k, v] of Object.entries(stock.byContractorNorm)) {
            if (k.length >= 4) {
                const kStem = normStem(k);
                if (
                    (norm && (k.includes(norm) || norm.includes(k))) ||
                    (rawNorm && (k.includes(rawNorm) || rawNorm.includes(k))) ||
                    (stem && (k.includes(stem) || stem.includes(k) || kStem === stem))
                ) {
                    return setMemo(v);
                }
            }
        }

        const words = cleanName.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 4);
        if (words.length > 0) {
            for (const [k, v] of Object.entries(stock.byContractorNorm)) {
                const allWordsInK = words.every(w => {
                    const wStem = normStem(w);
                    return k.includes(w) || (wStem && k.includes(wStem));
                });
                if (allWordsInK) return setMemo(v);
            }
        }

        // 3. Fallback: If stock only has 1 contractor or contains 'uploadedstock'
        if (stock.byContractorNorm) {
            if (stock.byContractorNorm['uploadedstock']) {
                return setMemo(stock.byContractorNorm['uploadedstock']);
            }
            const distinctRecords = Array.from(new Set(Object.values(stock.byContractorNorm)));
            if (distinctRecords.length === 1 && distinctRecords[0]) {
                return setMemo(distinctRecords[0]);
            }
        }
        return setMemo(null);
    },


    // ─── INVOICE METHODS ───────────────────────────────────────────

    keyOfInvoiceItem(it) {
        if (!it) return '';
        if (it.actKey) return it.actKey;
        if (!it.desc) return '';
        const m = it.desc.match(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:/i);
        return m ? m[1] : '';
    },

    isBlankInvoiceItem(it) {
        if (!it) return true;
        if (it.actKey) return false;
        const desc = String(it.desc || '').trim().toLowerCase();
        const isPlaceholderDesc = !desc || desc === 'activity or work description';
        const numAmt = Number(it.amount || 0);
        const isZeroAmount = !it.amount || isNaN(numAmt) || numAmt === 0;
        return isPlaceholderDesc && isZeroAmount;
    },

    cleanInvoicePlaceholderRows() {
        if (!this.invoiceData || !Array.isArray(this.invoiceData.items)) return;
        const hasReal = this.invoiceData.items.some(it => !this.isBlankInvoiceItem(it));
        if (hasReal) {
            this.invoiceData.items = this.invoiceData.items.filter(it => !this.isBlankInvoiceItem(it));
            this.invoiceData.items.forEach((it, idx) => {
                it.srNo = (idx + 1).toString();
            });
        }
    },

    getActivityInvoiceDescription(k) {
        const act = (this.activities && this.activities[k]) || {};
        let rawTitle = (act.title || '').trim();
        let clean = rawTitle;
        // Strip repeated prefixes (e.g. "907: 907: ", "907: ", "Activity 907 : ")
        clean = clean.replace(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:\s*/i, '');
        clean = clean.replace(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:\s*/i, '');
        clean = clean.trim();
        return `Activity ${k} : ${clean}`;
    },

    addSpecificActivityToInvoice(actKey) {
        if (this.isFinalized) {
            this.showToast('Bill is locked. Please unlock first.', 'Lock');
            return;
        }
        if (!this.activities[actKey]) return;

        // Un-exclude if it was previously excluded
        if (this.invoiceData.excludedActKeys) {
            const idx = this.invoiceData.excludedActKeys.indexOf(actKey);
            if (idx > -1) this.invoiceData.excludedActKeys.splice(idx, 1);
        }

        const amt85 = this.getActivityBilled85Amount(actKey);
        const uom = this.getActivityUom(actKey);
        let actQty = 1.00;
        if (actKey === '907') {
            const q907 = this.getActivity907InvoiceQty();
            actQty = q907 > 0 ? q907 : 1.00;
        } else if (actKey === '934A' && typeof this.getActivity934AInvoiceQty === 'function') {
            const q934A = this.getActivity934AInvoiceQty();
            actQty = q934A > 0 ? q934A : 1.00;
        }

        if (!Array.isArray(this.invoiceData.items)) {
            this.invoiceData.items = [];
        }

        // Auto-remove any blank/dummy placeholder rows
        this.cleanInvoicePlaceholderRows();

        // Check if already in items
        const existing = this.invoiceData.items.find(it => it.actKey === actKey || this.keyOfInvoiceItem(it) === actKey);
        if (existing) {
            existing.actKey = actKey;
            existing.desc = this.getActivityInvoiceDescription(actKey);
            existing.amount = Math.round(amt85 * 100) / 100;
            existing.unit = uom;
            if (actKey === '907') {
                const q907 = this.getActivity907InvoiceQty();
                if (q907 > 0) existing.qty = q907;
            } else if (actKey === '934A' && typeof this.getActivity934AInvoiceQty === 'function') {
                const q934A = this.getActivity934AInvoiceQty();
                if (q934A > 0) existing.qty = q934A;
            }
            this.showToast(`Activity ${actKey} already in invoice! Amount updated: ${this.formatCurrency(existing.amount)}`, 'Refresh');
        } else {
            this.invoiceData.items.push({
                srNo: (this.invoiceData.items.length + 1).toString(),
                actKey: actKey,
                desc: this.getActivityInvoiceDescription(actKey),
                unit: uom,
                qty: actQty,
                amount: Math.round(amt85 * 100) / 100,
                manual: false
            });
            this.showToast(`Activity ${actKey} added to invoice (${this.formatCurrency(amt85)})!`, 'Check');
        }

        // Clean re-index Sr. No.
        this.invoiceData.items.forEach((it, idx) => {
            it.srNo = (idx + 1).toString();
        });
        this.syncInvoiceLocationNames();
        this.saveToStorage();
    },

    onQuickAddActivitySelect() {
        if (this.quickSelectedActivityKey) {
            this.addSpecificActivityToInvoice(this.quickSelectedActivityKey);
            this.quickSelectedActivityKey = '';
        }
    },

    syncInvoiceLocationNames() {
        if (!this.invoiceData) return;
        const excluded = this.invoiceData.excludedActKeys || [];
        const allLocNames = new Set();
        const addLocation = loc => {
            const name = String(loc?.name || '').trim();
            if (name && !/^(?:location|loc)\s*\d+$/i.test(name)) allLocNames.add(name);
        };
        Object.entries(this.poleScheduleLocations || {}).forEach(([key, locations]) => {
            const schedule = this.poleSchedules?.[key];
            const activityKey = typeof this.getPoleScheduleActivityKey === 'function' ? this.getPoleScheduleActivityKey(key) : key;
            if (key.startsWith('dept_') || schedule?.isDepartmental || excluded.includes(activityKey)) return;
            (locations || []).forEach(addLocation);
        });
        (this.invoiceData.items || []).forEach(it => {
            if (it.actKey && this.activities[it.actKey] && !excluded.includes(it.actKey)) {
                this.getActLocations(it.actKey).forEach(addLocation);
            }
        });
        if (allLocNames.size > 0) {
            this.invoiceData.locationName = [...allLocNames].join(', ');
            this.invoiceData.feederName = this.invoiceData.locationName;
        }
    },

    onInvoiceFieldBlur(it, field, event) {
        this.handleItemFormulaBlur(it, field, event);
        if (this.editingInvoiceRow === it) this.editingInvoiceRow = null;
    },

    onInvoiceRowEdit(it) {
        if (this.isFinalized) { this.showToast('Bill is locked. Please unlock first.', 'Lock'); return; }
        if (this.editingInvoiceRow === it) this.editingInvoiceRow = null;
        if (it && it.actKey && !it.manual) {
            it.manual = true;
            this.showToast('Row set to manual - auto-sync won\'t overwrite', 'Edit');
        }
        this.saveToStorage();
    },

    toggleInvoiceRowMode(it) {
        if (this.isFinalized) { this.showToast('Bill is locked. Please unlock first.', 'Lock'); return; }
        it.manual = !it.manual;
        if (!it.manual && it.actKey) {
            this.updateSyncTaxInvoiceFromActivities();
        }
        this.saveToStorage();
        this.showToast(it.manual ? 'Manual lock - this row is fixed' : 'Auto sync on - refreshed from billing', it.manual ? 'Edit' : 'Refresh');
    },

    updateSyncTaxInvoiceFromActivities() {
        if (!this.invoiceData || !this.invoiceData.autoSync) return;
        if (!this.invoiceData.excludedActKeys) {
            this.invoiceData.excludedActKeys = [];
        }

        const keyOf = (it) => this.keyOfInvoiceItem(it);
        const excluded = this.invoiceData.excludedActKeys || [];
        const billedKeys = Object.keys(this.activities).filter(k => !excluded.includes(k) && this.getActivityBilled85Amount(k) > 0);
        // New Bill intentionally starts with no tax-invoice rows. The legacy
        // fallback below adds zero-value rows for default activities whenever
        // auto-sync saves an empty invoice; wait until this bill has billed
        // activity, while keeping any rows the user explicitly added.
        if (this.invoiceData.newBillBlank && billedKeys.length === 0) {
            const currentItems = Array.isArray(this.invoiceData.items) ? this.invoiceData.items : [];
            this.invoiceData.items = currentItems.filter(it => it && (
                it.actKey || it.manual || !this.isBlankInvoiceItem(it)
            ));
            this.invoiceData.items.forEach((it, idx) => { it.srNo = (idx + 1).toString(); });
            if (typeof this.syncInvoiceLocationNames === 'function') this.syncInvoiceLocationNames();
            return;
        }
        if (billedKeys.length > 0) this.invoiceData.newBillBlank = false;
        const billedSet = new Set(billedKeys);
        const qtyFor = (k) => {
            if (k === '907') { const q = this.getActivity907InvoiceQty(); return q > 0 ? q : 1.00; }
            if (k === '934A' && typeof this.getActivity934AInvoiceQty === 'function') { const q = this.getActivity934AInvoiceQty(); return q > 0 ? q : 1.00; }
            return 1.00;
        };
        const seen = new Set();
        const newItems = [];
        this.invoiceData.items.forEach(it => {
            const k = keyOf(it);
            if (k && billedSet.has(k) && !seen.has(k)) {
                seen.add(k);
                if (it === this.editingInvoiceRow) { newItems.push(it); return; }
                if (it.manual) { newItems.push(it); return; } // Honor user\'s manual edits
                it.actKey = k;
                // Auto sync: always ensure correct format "Activity [k] : ..."
                it.desc = this.getActivityInvoiceDescription(k);
                it.unit = this.getActivityUom(k);
                it.qty = qtyFor(k);
                it.amount = Math.round(this.getActivityBilled85Amount(k) * 100) / 100;
                newItems.push(it);
            } else if (k && this.activities[k] && !seen.has(k)) {
                seen.add(k);
                it.actKey = k;
                if (/^[A-Za-z0-9]+:\s*[A-Za-z0-9]+:/i.test(it.desc || '') || /^[A-Za-z0-9]+:\s*(?!\s)/i.test(it.desc || '')) {
                    it.desc = this.getActivityInvoiceDescription(k);
                }
                newItems.push(it);
            } else if (!k || !this.activities[k]) {
                // Check if this item is a blank placeholder
                if (!this.isBlankInvoiceItem(it)) {
                    newItems.push(it);
                }
            }
        });
        billedKeys.forEach(k => {
            if (!seen.has(k)) {
                seen.add(k);
                newItems.push({
                    srNo: '',
                    actKey: k,
                    desc: this.getActivityInvoiceDescription(k),
                    unit: this.getActivityUom(k),
                    qty: qtyFor(k),
                    amount: Math.round(this.getActivityBilled85Amount(k) * 100) / 100,
                    manual: false
                });
            }
        });
        newItems.forEach((it, idx) => { it.srNo = (idx + 1).toString(); });

        if (newItems.length > 0) {
            this.invoiceData.items = newItems;
            this.cleanInvoicePlaceholderRows();
        } else {
            // Protect existing items: only initialize if items list is completely empty
            const hasRealExisting = Array.isArray(this.invoiceData.items) && this.invoiceData.items.some(it => it.actKey || (it.desc && it.desc.trim()) || (it.amount && Number(it.amount) > 0));
            if (!hasRealExisting) {
                const defaultActs = ['907', '922', '1425A', '1220', '6723', '919', '934A', '924', '1230'];
                const fallback = [];
                defaultActs.forEach((k, idx) => {
                    if (this.activities && this.activities[k]) {
                        fallback.push({
                            srNo: (idx + 1).toString(),
                            actKey: k,
                            desc: this.getActivityInvoiceDescription(k),
                            unit: this.getActivityUom(k),
                            qty: 1,
                            amount: Math.round(this.getActivityBilled85Amount(k) * 100) / 100,
                            manual: false
                        });
                    }
                });
                this.invoiceData.items = fallback.length > 0 ? fallback : [
                    {
                        srNo: '1',
                        desc: '',
                        unit: 'Nos',
                        qty: 1,
                        amount: 0,
                        manual: true
                    }
                ];
            }
        }
        this.syncInvoiceLocationNames();
    },

    addInvoiceItem() {
        if (this.isFinalized) {
            this.showToast('Bill is locked. Please unlock first.', 'Lock');
            return;
        }
        const nextSr = (this.invoiceData.items.length + 1).toString();
        this.invoiceData.items.push({
            srNo: nextSr,
            desc: '',
            unit: 'Nos',
            qty: 1,
            amount: 0,
            manual: true
        });
        this.saveToStorage();
        this.showToast('Added new blank item row to invoice', 'Plus');
    },

    removeInvoiceItem(idx) {
        if (this.isFinalized) {
            this.showToast('Bill is locked. Please unlock first.', 'Lock');
            return;
        }
        const item = this.invoiceData.items[idx];
        if (item && item.actKey) {
            const actKey = item.actKey;
            if (!this.invoiceData.excludedActKeys) {
                this.invoiceData.excludedActKeys = [];
            }
            if (!this.invoiceData.excludedActKeys.includes(actKey)) {
                this.invoiceData.excludedActKeys.push(actKey);
            }
            // Clear activity location quantities
            if (this.activityQuantities[actKey]) {
                const matCount = this.activities[actKey] ? this.activities[actKey].materials.length : 0;
                this.activityQuantities[actKey] = this.getActLocations(actKey).map(() => new Array(matCount).fill(''));
            }
            const absItem = this.masterAbstractList.find(a => a.code === actKey);
            if (absItem) absItem.qty = 1;
        }
        this.invoiceData.items.splice(idx, 1);
        if (this.invoiceData.items.length === 0) {
            this.invoiceData.items.push({
                srNo: '1',
                desc: '',
                unit: 'Nos',
                qty: 1,
                amount: 0
            });
        } else {
            this.invoiceData.items.forEach((it, i) => {
                it.srNo = (i + 1).toString();
            });
        }
        this.saveToStorage();
        this.showToast('Activity / Item removed from invoice', 'Trash');
    },

    syncInvoiceFromBilling() {
        if (this.invoiceData) this.invoiceData.newBillBlank = false;
        if (this.invoiceData.excludedActKeys) {
            this.invoiceData.excludedActKeys = [];
        }
        // Force sync - linked rows ka manual lock khol do taaki fresh billing se refresh ho
        this.invoiceData.items.forEach(it => { if (it.actKey) it.manual = false; });
        this.updateSyncTaxInvoiceFromActivities();
        this.cleanInvoicePlaceholderRows();
        this.saveToStorage();
        this.showToast('Tax Invoice updated with all active billed activities (85%)!', 'Invoice');
    },

    getMissingInvoiceMeta() {
        const missing = [];
        const v = this.invoiceData || {};
        if (!String(v.invoiceNo || '').trim()) missing.push('Invoice No');
        if (!String(v.workOrderNo || '').trim()) missing.push('Work Order No');
        if (!String(v.workOrderDate || '').trim()) missing.push('WO Dt');
        if (!String(v.invoiceDate || '').trim()) missing.push('Invoice Date');
        if (!String(v.divisionName || '').trim()) missing.push('Name of Division');
        if (!String(v.subDivName || '').trim()) missing.push('Name of Sub-Div');
        return missing;
    },

    // ─── GST METHODS ───────────────────────────────────────────────

    checkAndApplyAutoGstRule() {
        if (this.invoiceData.gstManual) return;
        if (this.isFinalized) return;
        const contractorGstin = (this.invoiceData.contractorGstin || '').trim().toUpperCase();
        const clientGstin = (this.invoiceData.clientGstin || '').trim().toUpperCase();
        // Contractor ka GSTIN nahi/sahi nahi -> GST zero (NONE). GSTIN format: 22AAAAA0000A1Z5
        if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9][Z][0-9A-Z]$/.test(contractorGstin)) {
            if (this.invoiceData.gstType !== 'NONE') {
                this.invoiceData.gstType = 'NONE';
            }
            return;
        }
        const contractorState = contractorGstin.substring(0, 2);
        const clientState = clientGstin.substring(0, 2);

        if (contractorState.length === 2 && clientState.length === 2) {
            if (contractorState === clientState) {
                // Same state (e.g. 27 to 27 or 08 to 08) -> Intra-state -> CGST 9% + SGST 9%
                this.invoiceData.gstType = 'CGST_SGST';
            } else {
                // Different states (e.g. 08 Rajasthan contractor to 27 Maharashtra client) -> Inter-state -> IGST 18%
                this.invoiceData.gstType = 'IGST';
            }
        } else if (contractorState.length === 2 && contractorState !== '27') {
            if (clientState.length >= 2 && clientState !== contractorState) {
                this.invoiceData.gstType = 'IGST';
            }
        } else if (clientState.length >= 2) {
            if (clientState === '27') {
                this.invoiceData.gstType = 'CGST_SGST';
            } else {
                this.invoiceData.gstType = 'IGST';
            }
        }
    },

    onGstTypeManualChange() {
        if (this.isFinalized) { this.showToast('Bill is locked. Please unlock first.', 'Lock'); return; }
        this.invoiceData.gstManual = true;
        this.saveToStorage();
        this.showToast('GST type manual lock - auto-rule won\'t change', 'Edit');
    },

    toggleGstMode() {
        if (this.isFinalized) { this.showToast('Bill is locked. Please unlock first.', 'Lock'); return; }
        this.invoiceData.gstManual = !this.invoiceData.gstManual;
        if (!this.invoiceData.gstManual) this.checkAndApplyAutoGstRule();
        this.saveToStorage();
        this.showToast(this.invoiceData.gstManual ? 'GST manual lock - fixed' : 'GST auto mode - set from GSTIN', this.invoiceData.gstManual ? 'Edit' : 'Refresh');
    },

    // ─── CONTRACTOR METHODS ────────────────────────────────────────

    openContractorManager() {
        this.contractorModalMode = 'list';
        this.contractorSearchQuery = '';
        this.showContractorModal = true;
    },

    openAddContractorForm() {
        this.contractorForm = {
            name: '',
            pan: '',
            gstin: '',
            bankAccountName: '',
            bankAccountNo: '',
            bankIfsc: '',
            bankName: '',
            workOrderNo: this.invoiceData.workOrderNo || '31006345',
            workOrderDate: this.invoiceData.workOrderDate || '29.08.25',
            divisionName: this.invoiceData.divisionName || 'ALLAPALLI',
            subDivName: this.invoiceData.subDivName || 'Chamorshi',
            feederName: this.invoiceData.feederName || ''
        };
        this.editingContractorId = null;
        this.contractorModalMode = 'form';
    },

    openEditContractor(firm) {
        this.contractorForm = JSON.parse(JSON.stringify(firm));
        this.editingContractorId = firm.id;
        this.contractorModalMode = 'form';
    },

    saveContractorProfile() {
        if (!this.contractorForm.name || !this.contractorForm.pan || !this.contractorForm.gstin) {
            alert('Please fill Name, PAN, and GSTIN.');
            return;
        }
        this.contractorForm.pan = (this.contractorForm.pan || '').trim().toUpperCase();
        this.contractorForm.gstin = (this.contractorForm.gstin || '').trim().toUpperCase();
        this.contractorForm.bankIfsc = (this.contractorForm.bankIfsc || '').trim().toUpperCase();

        const panPattern = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
        if (!panPattern.test(this.contractorForm.pan)) {
            alert('Invalid PAN format. Expected: AAAAA9999A (e.g. CTZPS1380P)');
            return;
        }

        const gstinPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9][Z][0-9A-Z]$/;
        if (!gstinPattern.test(this.contractorForm.gstin)) {
            alert('Invalid GSTIN format. Expected: 2 digits + PAN + 1 check digit + Z + 1 alphanumeric (15 chars total)');
            return;
        }

        if (this.editingContractorId) {
            const idx = this.contractorsList.findIndex(c => c.id === this.editingContractorId);
            if (idx !== -1) {
                this.contractorsList[idx] = { ...this.contractorForm, id: this.editingContractorId };
                this.showToast(`Updated firm: ${this.contractorForm.name}`, 'Edit');
                if (this.selectedContractorId === this.editingContractorId) {
                    this.applyContractorProfile(this.editingContractorId);
                }
            }
        } else {
            const newId = 'firm_' + Date.now();
            const newFirm = { ...this.contractorForm, id: newId };
            this.contractorsList.push(newFirm);
            this.showToast(`Added new firm: ${newFirm.name} to Database!`, 'Celebrate');
            this.applyContractorProfile(newId);
        }
        this.contractorModalMode = 'list';
        this.saveToStorage();
    },

    deleteContractorProfile(firmId) {
        if (this.contractorsList.length <= 1) {
            alert('Database must have at least one firm profile.');
            return;
        }
        const firm = this.contractorsList.find(c => c.id === firmId);
        if (confirm(`Are you sure you want to delete firm "${firm ? firm.name : firmId}" from Database?`)) {
            this.contractorsList = this.contractorsList.filter(c => c.id !== firmId);
            if (this.selectedContractorId === firmId) {
                this.selectedContractorId = this.contractorsList[0].id;
                this.applyContractorProfile(this.selectedContractorId);
            }
            this.saveToStorage();
            this.showToast('Firm profile removed from Database.', 'Trash');
        }
    },

    applyFirmObject(firm) {
        if (!firm) return;
        this.selectedContractorId = firm.id;
        const firmName = firm.name.startsWith('M/s') ? firm.name : `M/s ${firm.name}`;
        this.invoiceData.contractorName = firmName;
        this.invoiceData.contractorPan = firm.pan || '';
        this.invoiceData.contractorGstin = firm.gstin || '';
        this.invoiceData.bankAccountName = firm.bankAccountName || firmName;
        this.invoiceData.bankAccountNo = firm.bankAccountNo || '';
        this.invoiceData.bankIfsc = firm.bankIfsc || '';
        this.invoiceData.bankName = firm.bankName || '';
        this.invoiceData.workOrderNo = firm.workOrderNo ? String(firm.workOrderNo) : '';
        if (firm.workOrderDate) this.invoiceData.workOrderDate = firm.workOrderDate;
        if (firm.divisionName) this.invoiceData.divisionName = firm.divisionName;
        if (firm.subDivName) this.invoiceData.subDivName = firm.subDivName;
        if (firm.feederName) { this.invoiceData.feederName = firm.feederName; } else if (this.invoiceData.feederName === '11 KV Yenapur, Gogaon') { this.invoiceData.feederName = ''; }

        this.projectMeta.contractorName = firmName;
        this.projectMeta.workOrderNo = firm.workOrderNo ? String(firm.workOrderNo) : '';
        this.checkAndApplyAutoGstRule();
        this.saveToStorage();
        this.showToast(`Applied Firm: ${firm.name} (WO: ${firm.workOrderNo || 'N/A'}, PAN: ${firm.pan || 'N/A'})`, 'Check');
    },

    applyContractorProfile(firmId) {
        this.selectedContractorId = firmId;
        const firm = (this.contractorsList || []).find(c => c.id === firmId || (c.id && c.id.startsWith(firmId)));
        if (firm) {
            this.applyFirmObject(firm);
        }
        this.showContractorModal = false;
    },

    toggleContractorDropdown() {
        if (this.isFinalized) return;
        this.contractorDropdownOpen = !this.contractorDropdownOpen;
        if (this.contractorDropdownOpen) {
            this.reconContractorDropdownOpen = false;
            this.contractorDropdownSearch = '';
            this.$nextTick(() => {
                if (this.$refs.contractorSearchInput) this.$refs.contractorSearchInput.focus();
            });
        }
    },

    toggleReconContractorDropdown() {
        this.reconContractorDropdownOpen = !this.reconContractorDropdownOpen;
        if (this.reconContractorDropdownOpen) {
            this.contractorDropdownOpen = false;
            this.contractorDropdownSearch = '';
            this.$nextTick(() => {
                if (this.$refs.reconContractorSearchInput) this.$refs.reconContractorSearchInput.focus();
            });
        }
    },

    closeContractorDropdown() {
        this.contractorDropdownOpen = false;
        this.reconContractorDropdownOpen = false;
        this.contractorDropdownSearch = '';
    },

    selectContractorFirm(firm) {
        if (!firm || firm === 'custom') {
            this.selectedContractorId = 'custom';
            this.closeContractorDropdown();
            this.showToast('Custom Contractor Mode: Details directly editable.', 'Edit');
            return;
        }
        this.selectedContractorId = firm.id;
        this.closeContractorDropdown();
        this.applyFirmObject(firm);
    },

    selectContractor(firmId) {
        this.selectedContractorId = firmId;
        this.closeContractorDropdown();
        if (firmId === 'custom') {
            this.showToast('Custom Contractor Mode: Details directly editable.', 'Edit');
            return;
        }
        this.applyContractorProfile(firmId);
    },

    onContractorDropdownChange() {
        this.applyContractorProfile(this.selectedContractorId);
    },

    onCompanySelect() {
        if (this.selectedCompanyId === 'custom') {
            this.showToast('Custom Company Mode: Details directly editable.', 'Edit');
            return;
        }
        const comp = this.companiesList.find(c => c.id === this.selectedCompanyId);
        if (comp) {
            this.invoiceData.clientName = comp.name;
            this.invoiceData.clientAddress = comp.address;
            this.invoiceData.clientGstin = comp.gstin;
            this.checkAndApplyAutoGstRule();
            this.saveToStorage();
            this.showToast(`Company selected: ${comp.name}`, 'Building');
        }
    },

    normalizeAllContractorBanks() {
        if (!Array.isArray(this.contractorsList)) return;
        let fixed = 0;
        this.contractorsList.forEach(c => {
            if (!c || typeof c.bankName !== 'string' || c.bankName.indexOf('\n') === -1) return;
            const lines = c.bankName.split('\n').map(s => (s || '').trim()).filter(Boolean);
            let acc = '', ifsc = '';
            const nameParts = [];
            lines.forEach(ln => {
                const mIfsc = ln.match(/\b[A-Z]{4}0[A-Z0-9]{6}\b/);
                const digits = ln.replace(/\D/g, '');
                if (mIfsc && !c.bankIfsc) { ifsc = mIfsc[0]; return; }
                if (!mIfsc && digits.length >= 9 && digits.length <= 22 && !c.bankAccountNo) { acc = digits; return; }
                nameParts.push(ln);
            });
            if (acc) { c.bankAccountNo = acc; fixed++; }
            if (ifsc) { c.bankIfsc = ifsc; fixed++; }
            if (nameParts.length > 0) c.bankName = nameParts.join(' ');
        });
        if (fixed > 0) { this.saveToStorage(); this.showToast(`${fixed} bank fields cleaned`, 'Bank'); }
    },

    getContractorDisplayName() {
        let name = (this.invoiceData && this.invoiceData.contractorName && this.invoiceData.contractorName.trim()) || '';
        if (!name || name.toUpperCase() === 'CONTRACTOR' || name.toUpperCase() === 'M/S CONTRACTOR') {
            if (this.selectedContractorId && this.selectedContractorId !== 'custom') {
                const firm = (this.contractorsList || []).find(c => c.id === this.selectedContractorId);
                if (firm && firm.name) name = firm.name;
            }
        }
        if (!name && this.projectMeta && this.projectMeta.contractorName) {
            name = this.projectMeta.contractorName;
        }
        if (!name) name = 'CONTRACTOR';
        if (name.toLowerCase().startsWith('m/s') || name.toLowerCase().startsWith('ms')) return name;
        return 'M/s ' + name;
    },

    // ─── BILLING UTILITY METHODS ───────────────────────────────────

    saveActivityExplicit() {
        if (this.isFinalized) {
            this.showToast('Bill is locked. Please unlock first to make edits.', 'Lock');
            return;
        }
        this.saveToStorage();
        const amt85 = this.getActivityBilled85Amount(this.selectedActivityKey);
        this.showToast(`Activity ${this.selectedActivityKey} saved! 85% Amount (${this.formatCurrency(amt85)}) updated in Invoice.`, 'Disk');
    },

    finalizeBill() {
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.finalizeBill())) return;
        const billedActKeys = Object.keys(this.activities).filter(k => this.getActivityBilled85Amount(k) > 0);
        if (billedActKeys.length === 0) {
            if (!confirm('No activity has a quantity or amount. Finalize the bill anyway?')) {
                return;
            }
        } else {
            if (!confirm(`Finalize and lock the bill with all ${billedActKeys.length} activities?\n\nActivities: ${billedActKeys.join(', ')}\nTotal Invoice Basic (85%): ${this.formatCurrency(this.calculatedInvoiceBasic)}`)) {
                return;
            }
        }
        this.isFinalized = true;
        this.updateSyncTaxInvoiceFromActivities();
        this.saveToStorage();
        this.showToast(`Final Bill locked successfully with all ${billedActKeys.length} activities!`, 'Lock');
    },

    unlockBill() {
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.unlockBill())) return;
        if (confirm('Unlock this bill for editing?')) {
            this.isFinalized = false;
            this.saveToStorage();
            this.showToast('Bill unlocked for editing.', 'Edit');
        }
    },

    getActivityBilled85Amount(actKey) {
        const act = this.activities[actKey];
        let totalAmt100 = 0;
        if (act && act.materials && this.activityQuantities[actKey]) {
            const qMatrix = this.activityQuantities[actKey];
            for (let mIdx = 0; mIdx < act.materials.length; mIdx++) {
                let itemQty = 0;
                for (let locIdx = 0; locIdx < this.getActLocations(actKey).length; locIdx++) {
                    if (qMatrix[locIdx] && qMatrix[locIdx][mIdx] !== undefined && qMatrix[locIdx][mIdx] !== '') {
                        const v = parseFloat(qMatrix[locIdx][mIdx]);
                        if (!isNaN(v)) itemQty += v;
                    }
                }
                totalAmt100 += itemQty * (Number(act.materials[mIdx].rate) || 0);
            }
        }
        // Fallback 1: If no location quantity entered in detail, check if master abstract has quantity
        if (totalAmt100 === 0 && this.masterAbstractList) {
            const absItem = this.masterAbstractList.find(a => a.code === actKey);
            if (absItem && Number(absItem.qty) > 0) {
                totalAmt100 = (Number(absItem.qty) || 0) * (Number(absItem.rate) || 0);
            }
        }
        // Fallback 2: Check if Pole Schedule has quantities entered for this activity
        if (totalAmt100 === 0 && typeof this.getPoleScheduleTotalsByKey === 'function') {
            const psTotals = this.getPoleScheduleTotalsByKey(actKey);
            if (psTotals && psTotals.totalAmt100 > 0) {
                totalAmt100 = psTotals.totalAmt100;
            }
        }
        return totalAmt100 * (this.pctStage1 / 100);
    },

    getActivityTotals(actKey) {
        let amt100 = 0;
        if (typeof this.getPoleScheduleTotalsByKey === 'function') {
            const psTotals = this.getPoleScheduleTotalsByKey(actKey);
            if (psTotals && psTotals.totalAmt100 > 0) {
                amt100 = psTotals.totalAmt100;
            }
        }
        if (amt100 === 0) {
            const act = this.activities && this.activities[actKey];
            if (act && act.materials && this.activityQuantities && this.activityQuantities[actKey]) {
                const qMatrix = this.activityQuantities[actKey];
                for (let mIdx = 0; mIdx < act.materials.length; mIdx++) {
                    let itemQty = 0;
                    for (let locIdx = 0; locIdx < this.getActLocations(actKey).length; locIdx++) {
                        if (qMatrix[locIdx] && qMatrix[locIdx][mIdx] !== undefined && qMatrix[locIdx][mIdx] !== '') {
                            const v = parseFloat(qMatrix[locIdx][mIdx]);
                            if (!isNaN(v)) itemQty += v;
                        }
                    }
                    amt100 += itemQty * (Number(act.materials[mIdx].rate) || 0);
                }
            }
        }
        if (amt100 === 0 && this.masterAbstractList) {
            const absItem = this.masterAbstractList.find(a => a.code === actKey);
            if (absItem && Number(absItem.qty) > 0) {
                amt100 = (Number(absItem.qty) || 0) * (Number(absItem.rate) || 0);
            }
        }
        return {
            amt100: amt100,
            amtStage1: amt100 * (this.pctStage1 / 100),
            amtStage2: amt100 * (this.pctStage2 / 100),
            amtStage3: amt100 * (this.pctStage3 / 100)
        };
    },

    getActivityUom(actKey) {
        const list = this.masterAbstractList || (typeof defaultMasterAbstract !== 'undefined' ? defaultMasterAbstract : []);
        const found = Array.isArray(list) ? list.find(a => a.code === actKey) : null;
        return found ? found.uom : 'Nos';
    },

    getActivity907AaacTotalRmt() {
        if (typeof this.getPoleScheduleItemTotalQtyByKey === 'function') {
            const psSched = (this.poleSchedules && this.poleSchedules['907']) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules['907']);
            if (psSched && psSched.materials) {
                const aaacIdx = psSched.materials.findIndex(m => {
                    if (!m || !m.desc) return false;
                    const d = m.desc.toUpperCase();
                    if (d.includes('HARDWARE') || d.includes('STRAIN') || d.includes('JOINT') || d.includes('CONNECTOR') || d.includes('CLAMP')) return false;
                    return d.includes('AAAC') && (d.includes('55') || (m.unit || '').toUpperCase().includes('RMT') || (m.unit || '').toUpperCase().includes('MTR'));
                });
                if (aaacIdx !== -1) {
                    const psQty = this.getPoleScheduleItemTotalQtyByKey('907', aaacIdx);
                    if (psQty > 0) return psQty;
                }
            }
        }
        const act = this.activities && this.activities['907'];
        if (!act || !act.materials) return 0;
        let matIdx = act.materials.findIndex(m => {
            if (!m || !m.desc) return false;
            const d = m.desc.toUpperCase();
            const u = (m.unit || '').toUpperCase();
            return d.includes('AAAC') && (u.includes('RMT') || u.includes('MTR') || d.includes('55 MM2'));
        });
        if (matIdx === -1) {
            matIdx = act.materials.findIndex(m => {
                if (!m || !m.desc) return false;
                const d = m.desc.toUpperCase();
                return d.includes('AAAC') && !d.includes('HARDWARE') && !d.includes('JOINT') && !d.includes('CONNECTOR');
            });
        }
        if (matIdx === -1) return 0;

        let totalAaacRmt = 0;
        const qMatrix = this.activityQuantities ? this.activityQuantities['907'] : null;
        if (qMatrix && Array.isArray(qMatrix)) {
            for (let locIdx = 0; locIdx < this.getActLocations('907').length; locIdx++) {
                if (qMatrix[locIdx] && qMatrix[locIdx][matIdx] !== undefined && qMatrix[locIdx][matIdx] !== '') {
                    const val = parseFloat(qMatrix[locIdx][matIdx]);
                    if (!isNaN(val)) totalAaacRmt += val;
                }
            }
        }
        return totalAaacRmt;
    },

    getActivity907InvoiceQty() {
        const rmt = Math.max(0, Number(this.getActivity907AaacTotalRmt()) || 0);
        let div = Number(this.projectMeta && this.projectMeta.aaacDivisor);
        if (!div || isNaN(div) || div <= 0) div = 3150;
        if (rmt > 0 && div > 0) {
            return Math.round((rmt / div) * 1000) / 1000;
        }
        return 0;
    },

    getActivity934ACoveredTotalRmt() {
        const isCoveredConductor = (m) => {
            if (!m) return false;
            const d = String(m.desc || '').toUpperCase();
            if (d.includes('HARDWARE') || d.includes('STRAIN') || d.includes('JOINT') || d.includes('CONNECTOR') || d.includes('CLAMP')) return false;
            const code = String(m.itemCode || '');
            return code === '17005597' || (d.includes('COVER') && d.includes('CONDUCTOR'));
        };
        if (typeof this.getPoleScheduleItemTotalQtyByKey === 'function') {
            for (const k of ['934A', '934a']) {
                const psSched = (this.poleSchedules && this.poleSchedules[k]) || (typeof defaultPoleSchedules !== 'undefined' && defaultPoleSchedules[k]);
                if (psSched && psSched.materials) {
                    const idx = psSched.materials.findIndex(isCoveredConductor);
                    if (idx !== -1) {
                        const psQty = this.getPoleScheduleItemTotalQtyByKey(k, idx);
                        if (psQty > 0) return psQty;
                    }
                }
            }
        }
        const act = this.activities && this.activities['934A'];
        if (!act || !act.materials) return 0;
        const matIdx = act.materials.findIndex(isCoveredConductor);
        if (matIdx === -1) return 0;
        let totalRmt = 0;
        const qMatrix = this.activityQuantities ? this.activityQuantities['934A'] : null;
        if (qMatrix && Array.isArray(qMatrix)) {
            for (let locIdx = 0; locIdx < this.getActLocations('934A').length; locIdx++) {
                if (qMatrix[locIdx] && qMatrix[locIdx][matIdx] !== undefined && qMatrix[locIdx][matIdx] !== '') {
                    const val = parseFloat(qMatrix[locIdx][matIdx]);
                    if (!isNaN(val)) totalRmt += val;
                }
            }
        }
        return totalRmt;
    },

    getActivity934AInvoiceQty() {
        const rmt = Math.max(0, Number(this.getActivity934ACoveredTotalRmt()) || 0);
        const div = 3000;
        if (rmt > 0) {
            return Math.round((rmt / div) * 1000) / 1000;
        }
        return 0;
    },

    calculateTotalQty(itemIndex) {
        const qMatrix = this.activityQuantities[this.selectedActivityKey];
        const curLocs = this.getActLocations(this.selectedActivityKey);
        if (!qMatrix) return 0;
        let total = 0;
        for (let locIdx = 0; locIdx < curLocs.length; locIdx++) {
            if (qMatrix[locIdx] && qMatrix[locIdx][itemIndex] !== undefined) {
                const val = parseFloat(qMatrix[locIdx][itemIndex]);
                if (!isNaN(val)) total += val;
            }
        }
        return total;
    },

    calculateItemAmount(itemIndex, factor = 1) {
        const totalQty = this.calculateTotalQty(itemIndex);
        const mat = this.currentActivity.materials[itemIndex];
        if (!mat) return 0;
        return totalQty * (Number(mat.rate) || 0) * factor;
    },

    initQuantitiesForActivity(actKey) {
        const act = this.activities[actKey];
        const matCount = act && act.materials ? act.materials.length : 0;
        const numLocs = this.getActLocations(actKey).length;

        if (!this.activityQuantities[actKey] || !Array.isArray(this.activityQuantities[actKey])) {
            this.activityQuantities[actKey] = Array.from({ length: numLocs }, () => new Array(matCount).fill(''));
        } else {
            while (this.activityQuantities[actKey].length < numLocs) {
                this.activityQuantities[actKey].push(new Array(matCount).fill(''));
            }
            for (let locIdx = 0; locIdx < this.activityQuantities[actKey].length; locIdx++) {
                if (!Array.isArray(this.activityQuantities[actKey][locIdx])) {
                    this.activityQuantities[actKey][locIdx] = new Array(matCount).fill('');
                } else {
                    while (this.activityQuantities[actKey][locIdx].length < matCount) {
                        this.activityQuantities[actKey][locIdx].push('');
                    }
                }
            }
        }
    },

    // onActivityChange views.js me merged hai (location reset + initQuantities + saveToStorage)

    resetFilters() {
        this.searchQuery = '';
        this.selectedLocationIdx = 'ALL';
        // Remove extra items from current activity
        if (this.currentActivity && this.currentActivity.materials) {
            const extraIndices = [];
            this.currentActivity.materials.forEach((m, idx) => {
                if (m.isExtra) extraIndices.push(idx);
            });
            // Remove from end to preserve indices
            for (let i = extraIndices.length - 1; i >= 0; i--) {
                this.currentActivity.materials.splice(extraIndices[i], 1);
                if (this.activityQuantities[this.selectedActivityKey]) {
                    this.activityQuantities[this.selectedActivityKey].forEach(locArr => {
                        locArr.splice(extraIndices[i], 1);
                    });
                }
            }
        }
        // Reset all quantities to zero for current activity
        if (this.activityQuantities[this.selectedActivityKey]) {
            this.activityQuantities[this.selectedActivityKey].forEach(locArr => {
                for (let i = 0; i < locArr.length; i++) {
                    locArr[i] = '';
                }
            });
        }
        this.saveToStorage();
        this.showToast('Reset done - Extra items removed & quantities cleared', 'Check');
    },

    openActivityDetail(code) {
        if (this.activities[code]) {
            this.selectedActivityKey = code;
            this.currentView = 'detail';
            this.initQuantitiesForActivity(code);
        }
    }
};
