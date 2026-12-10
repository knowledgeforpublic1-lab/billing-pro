/**
 * @file View-specific Methods
 * @description Methods for reconciliation, reverse entry, locations, extra items, and calculators.
 *
 * @module ViewsModule
 * @since v2.0
 */

window.ViewsModule = {
    toggleReverseEntry() {
        if (this.isFinalized) { this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒'); return; }
        this.reverseEntry = !this.reverseEntry;
        try { localStorage.setItem('lk_billing_reverse_entry', this.reverseEntry ? '1' : '0'); } catch(e) {}
        this.showToast(this.reverseEntry ? 'Reverse ON — enter from reconciliation to activity' : 'Reverse OFF — old system (enter from activity)', '↩️');
    },
    closeReverseAddMenu() {
        this.showReverseAddMenu = false;
    },
    resolveExtraSapCode(m, mIdx) {
        if (!m) return '';
        if (m.itemCode && String(m.itemCode).trim()) return String(m.itemCode).trim();
        if (m.sapItems && m.sapItems.length && m.sapItems[0].code) return String(m.sapItems[0].code).trim();
        
        const desc = String(m.desc || '').trim().toLowerCase();
        if (!desc) return 'EXTRA-' + (m.no || (mIdx !== undefined ? mIdx + 1 : '1'));

        // 1. Search in all activities for matching item with valid SAP code
        const acts = this.activities || {};
        for (const ak in acts) {
            const act = acts[ak];
            if (act && act.materials) {
                for (const other of act.materials) {
                    if (other !== m && other.desc) {
                        const otherDesc = String(other.desc).trim().toLowerCase();
                        if (otherDesc === desc || (desc.length > 5 && (otherDesc.includes(desc) || desc.includes(otherDesc)))) {
                            if (other.itemCode && String(other.itemCode).trim()) {
                                return String(other.itemCode).trim();
                            }
                            if (other.sapItems && other.sapItems.length && other.sapItems[0].code) {
                                return String(other.sapItems[0].code).trim();
                            }
                        }
                    }
                }
            }
        }

        // 2. Search in sapMaterialsMaster
        const sMaster = this.sapMaterialsMaster || [];
        for (const sap of sMaster) {
            if (sap.desc) {
                const sDesc = sap.desc.trim().toLowerCase();
                if (sDesc === desc || (desc.length > 5 && (desc.includes(sDesc) || sDesc.includes(desc)))) {
                    return sap.code;
                }
            }
        }

        // 3. Fallback code for extra item
        return 'EXTRA-' + (m.no || (mIdx !== undefined ? mIdx + 1 : '1'));
    },
    ensureMaterialSap(m, mIdx) {
        if (!m) return;
        if (m.itemCode === 'N/A' || (m.sapItems && m.sapItems.length > 0 && m.sapItems[0].code === 'N/A')) {
            m.itemCode = 'N/A';
            if (!m.sapDescription) m.sapDescription = 'NOT APPLICABLE';
            if (!m.sapUom) m.sapUom = m.unit || 'No';
            if (!m.sapItems || !m.sapItems.length) {
                m.sapItems = [{
                    code: 'N/A',
                    desc: 'NOT APPLICABLE',
                    uom: m.sapUom || m.unit || 'No',
                    qty: 1,
                    docHeader: m.docHeader || '0031006347'
                }];
            }
            return;
        }
        if (m.sapItems && m.sapItems.length > 0 && m.sapItems[0].code) {
            if (!m.itemCode) m.itemCode = m.sapItems[0].code;
            if (!m.sapDescription) m.sapDescription = m.sapItems[0].desc;
            if (!m.sapUom) m.sapUom = m.sapItems[0].uom;
            return;
        }
        const code = this.resolveExtraSapCode(m, mIdx);
        if (!code) return;
        let desc = m.sapDescription || m.desc || code;
        let uom = m.sapUom || m.unit || 'No';
        let docHeader = m.docHeader || '0031006347';

        if (this.sapMaterialsMaster) {
            const found = this.sapMaterialsMaster.find(s => s.code === code);
            if (found) {
                desc = found.desc || desc;
                uom = found.uom || uom;
                if (found.docHeader) docHeader = found.docHeader;
            }
        }

        m.itemCode = code;
        m.sapDescription = desc;
        m.sapUom = uom;
        m.docHeader = docHeader;
        m.sapItems = [{
            code: code,
            desc: desc,
            uom: uom,
            qty: 1,
            docHeader: docHeader
        }];
    },
    reverseActsForCode(sapCode) {
        const out = [];
        this.reverseInvoiceActKeys.forEach(actKey => {
            const act = this.activities ? this.activities[actKey] : null;
            if (!act || !act.materials) return;
            const hit = act.materials.some((m, mIdx) => {
                if (!m.sapItems || !m.sapItems.length) this.ensureMaterialSap(m, mIdx);
                return (m.sapItems || []).some(s => {
                    if (!s.code || s.code !== sapCode) return false;
                    const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(s.qty) : s.qty;
                    const mq = Number(evalVal);
                    return isNaN(mq) ? true : mq !== 0;
                });
            });
            if (hit) out.push(actKey);
        });
        return out;
    },
    onReconItemSelect(event) {
        const val = event.target.value;
        if (!val) return;
        const found = this.reverseSapMenuList.find(r => r.code === val);
        if (found) {
            this.pickReverseSap(found.code);
        }
        event.target.value = '';
    },
    pickReverseSap(sapCode) {
        if (this.isFinalized) { this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒'); return; }
        const acts = this.reverseActsForCode(sapCode);
        this.reverseAddSelCode = sapCode;
        this.reverseAddQty = 1;
        if (!acts.length) {
            // Item activity me nahi hai → Extra Item mode (activity chun kar jodo)
            if (!this.reverseInvoiceActKeys.length) { this.showToast('Add activity to Tax Invoice first', 'ℹ️'); this.reverseAddSelCode = ''; return; }
            this.reverseAddExtraMode = true;
            this.reverseAddAct = this.reverseInvoiceActKeys[0];
        } else {
            this.reverseAddExtraMode = false;
            this.reverseAddAct = acts[0];
        }
        const locs = this.reverseSelCodeLocs;
        this.reverseAddLoc = locs.length ? locs[0] : 0;
        this.showReverseAddMenu = false;
    },
    submitReverseSapQty() {
        if (this.isFinalized) { return; }
        const code = this.reverseAddSelCode;
        if (!code) return;
        const q = Number(this.reverseAddQty);
        if (isNaN(q) || q <= 0) { return; }
        if (this.reverseAddLoc < 0 || this.reverseAddLoc >= this.getActLocations(this.reverseAddAct).length) { return; }
        // ✏️ EXTRA MODE: item activity me nahi hai → rate sheet ke Extra Item me jodo
        if (this.reverseAddExtraMode) {
            if (this.mappingLocks && this.mappingLocks.sap) { return; }
            if (this.reverseInvoiceActKeys.indexOf(this.reverseAddAct) === -1) { return; }
            const act = this.activities[this.reverseAddAct];
            if (!act || !act.materials) return;
            const row = this.pivotReconciliationData.rows.find(x => x.code === code) || {};
            const mf = (this.sapMaterialsMaster || []).find(x => x.code === code) || {};
            let maxNo = act.materials.length;
            act.materials.forEach(mm => { const n = parseInt(mm.no, 10); if (!isNaN(n) && n > maxNo) maxNo = n; });
            const newMat = {
                no: String(maxNo + 1),
                desc: row.desc || mf.desc || code,
                unit: row.uom || mf.uom || 'No',
                rate: 0,
                itemCode: code,
                sapDescription: row.desc || mf.desc || code,
                sapUom: row.uom || mf.uom || '',
                docHeader: mf.docHeader || '0031006347',
                sapItems: [{ code: code, desc: row.desc || mf.desc || code, uom: row.uom || mf.uom || '', qty: 1, docHeader: mf.docHeader || '0031006347' }],
                isExtra: true
            };
            act.materials.push(newMat);
            this.initQuantitiesForActivity(this.reverseAddAct);
            this.activityQuantities[this.reverseAddAct][this.reverseAddLoc][act.materials.length - 1] = q;
            this.saveToStorage();
            this.reverseAddSelCode = '';
            this.reverseAddExtraMode = false;
            return;
        }
        if (this.reverseActsForCode(code).indexOf(this.reverseAddAct) === -1) { return; }
        // Qty usi location me likho (row me value aate hi table me dikhegi)
        this.applyReverseEntryLoc(code, this.reverseAddAct, this.reverseAddLoc, q);
        this.reverseAddSelCode = '';
        this.reverseAddExtraMode = false;
    },
    nutBoltWeightForCode(sapCode) {
        if (!sapCode || !this.nutBoltData) return 0;
        let desc = '';
        const acts = this.activities || {};
        outer: for (const ak in acts) {
            const act = acts[ak];
            if (!act || !act.materials) continue;
            for (const m of act.materials) {
                if (!m.sapItems) continue;
                for (const s of m.sapItems) {
                    if (s.code === sapCode && s.desc) { desc = s.desc; break outer; }
                }
            }
        }
        if (!desc) {
            const f = (this.sapMaterialsMaster || []).find(x => x.code === sapCode);
            if (f) desc = f.desc;
        }
        if (!desc) return 0;
        const mm = String(desc).toUpperCase().match(/M(\d+)\s*X\s*(\d+)/);
        if (!mm) return 0;
        const key = parseInt(mm[1], 10) + 'x' + parseInt(mm[2], 10);
        const hit = this.nutBoltData.find(n => String(n.size || '').toLowerCase().replace(/×/g, 'x').replace(/\s+/g, '') === key);
        const w = hit ? Number(hit.weight) : 0;
        return (w > 0) ? w : 0;
    },
    nutBoltTargetUnitKg(mat) {
        return !!mat && /kg/i.test(String(mat.unit || ''));
    },
    reconCellLoc(sapCode, rcol) {
        const act = this.activities[rcol.actKey];
        if (!act || !act.materials) return 0;
        const qMatrix = this.activityQuantities[rcol.actKey] || [];
        const locArr = qMatrix[rcol.locIdx] || [];
        let total = 0;
        act.materials.forEach((m, mIdx) => {
            if (!m.sapItems || !m.sapItems.length) this.ensureMaterialSap(m, mIdx);
            if (!m.sapItems) return;
            // 🔩 kg-material + wazan mila to cell (kg) ko nos me dikhao
            const _bw = this.nutBoltWeightForCode(sapCode);
            const _conv = (_bw > 0 && this.nutBoltTargetUnitKg(m)) ? _bw : 0;
            m.sapItems.forEach(s => {
                if (!s.code || s.code !== sapCode) return;
                if (s.isManual) {
                    if (rcol.locIdx === 0) {
                        const mRaw = (s.manualQty !== undefined && s.manualQty !== null && s.manualQty !== '') ? s.manualQty : s.qty;
                        const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(mRaw) : mRaw;
                        const mq = Number(evalVal);
                        if (!isNaN(mq)) total += mq;
                    }
                    return;
                }
                const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(s.qty) : s.qty;
                const mq = Number(evalVal);
                const factor = isNaN(mq) ? 1 : mq;
                if (factor === 0) return;
                const raw = locArr[mIdx];
                const v = (raw === '' || raw === null || raw === undefined) ? 0 : parseFloat(raw);
                if (!isNaN(v)) {
                    let cellQty = _conv ? (v * factor / _conv) : (v * factor);
                    const sapUomUpper = String(s.uom || m.sapUom || '').toUpperCase();
                    const isPairSource = /\b(pair|pairs|pr|prs)\b/i.test(String(m.unit || '')) ||
                                         /\b(pair|pairs|pr|prs)\b/i.test(String(m.desc || ''));
                    const isPairTarget = /\b(pair|pairs|pr|prs)\b/i.test(sapUomUpper);
                    if (isPairSource && !isPairTarget) {
                        cellQty = cellQty * 2;
                    }
                    total += cellQty;
                }
            });
        });
        return Math.round(total * 100) / 100;
    },
    applyReverseEntryLoc(sapCode, actKey, locIdx, targetVal) {
        if (this.isFinalized) { this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒'); return; }
        const evalVal = this.evalFormula(targetVal);
        const t = parseFloat(evalVal);
        if (isNaN(t) || t < 0) { this.showToast('Enter valid qty (0 or more)', '⛔'); return; }
        const act = this.activities[actKey];
        if (!act || !act.materials || !act.materials.length) return;
        if (locIdx < 0 || locIdx >= this.getActLocations(actKey).length) return;
        // Is activity me ye SAP code kin item se juda hai (factor 0 = not-required → bahar)
        const mapped = [];
        act.materials.forEach((m, mIdx) => {
            if (!m.sapItems || !m.sapItems.length) this.ensureMaterialSap(m, mIdx);
            if (m.sapItems) m.sapItems.forEach(s => {
                if (!s.code || s.code !== sapCode) return;
                const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(s.qty) : s.qty;
                const mq = Number(evalVal);
                const factor = isNaN(mq) ? 1 : mq;
                if (factor !== 0) {
                    // 🔩 kg-material + wazan mila to nos → kg convert hoga
                    const _bw = this.nutBoltWeightForCode(sapCode);
                    const sapUomUpper = String(s.uom || m.sapUom || '').toUpperCase();
                    const isPairSource = /\b(pair|pairs|pr|prs)\b/i.test(String(m.unit || '')) ||
                                         /\b(pair|pairs|pr|prs)\b/i.test(String(m.desc || ''));
                    const isPairTarget = /\b(pair|pairs|pr|prs)\b/i.test(sapUomUpper);
                    const pairMult = (isPairSource && !isPairTarget) ? 2 : 1;
                    mapped.push({ mIdx, factor, mat: m, w: (_bw > 0 && this.nutBoltTargetUnitKg(m)) ? _bw : 0, pairMult });
                }
            });
        });
        if (!mapped.length) { return; }
        const qMatrix = this.activityQuantities[actKey] || [];
        const locArr = qMatrix[locIdx] || [];
        // Sirf isi location ke cell dekho — formula ho to ruko
        const cur = mapped.map(mp => {
            const raw = (locArr[mp.mIdx] !== undefined) ? locArr[mp.mIdx] : '';
            if (typeof raw === 'string' && (raw.trim().startsWith('=') || raw.trim().startsWith('+'))) {
                return { mp, formula: true, v: 0, contrib: 0 };
            }
            const v = (raw === '' || raw === null) ? 0 : parseFloat(raw);
            const vv = isNaN(v) ? 0 : v;
            // 🔩 hissa SAP unit (nos) me naapo taaki baant sahi ho
            return { mp, formula: false, v: vv, contrib: (vv * mp.factor * (mp.pairMult || 1)) / (mp.w || 1) };
        });
        if (cur.some(c => c.formula)) { return; }
        const totalContrib = cur.reduce((a, c) => a + c.contrib, 0);
        let shares;
        if (totalContrib > 0) {
            shares = cur.map(c => t * (c.contrib / totalContrib));
        } else if (cur.length === 1) {
            shares = [t];
        } else {
            shares = cur.map(() => t / cur.length);
            this.showToast(`${cur.length} items split equally (no prior data in this location)`, 'ℹ️');
        }
        // Matrix pakka karo, sirf isi location me likho — baaki location ko haath nahi
        this.initQuantitiesForActivity(actKey);
        const m2 = this.activityQuantities[actKey];
        const converted = cur.some(c => c.mp.w);
        cur.forEach((c, i) => {
            // 🔩 nos → kg (wazan se); warna seedha factor se (Pair item me / pairMult)
            const want = ((shares[i] / (c.mp.pairMult || 1)) / c.mp.factor) * (c.mp.w || 1);
            m2[locIdx][c.mp.mIdx] = (want === 0) ? '' : (Math.round(want * 100) / 100);
        });
        this.saveToStorage(); // invoice auto-sync isi se judta hai
        const locName = (this.getActLocations(actKey)[locIdx] && this.getActLocations(actKey)[locIdx].name) || ('Loc ' + (locIdx + 1));
        this.showToast(sapCode + ' → Activity ' + actKey + ' / ' + locName + (converted ? ' (converted to kg)' : '') + ' (invoice updated)', '✅');
    },
    getActLocations(actKey) {
        if (!actKey) return this.locations || [];
        // If this activity has poleScheduleLocations, prefer it
        if (this.poleScheduleLocations && Array.isArray(this.poleScheduleLocations[actKey]) && this.poleScheduleLocations[actKey].length > 0) {
            return this.poleScheduleLocations[actKey];
        }
        if (this.activityLocations && this.activityLocations[actKey] && Array.isArray(this.activityLocations[actKey]) && this.activityLocations[actKey].length > 0) {
            return this.activityLocations[actKey];
        }
        return (this.locations && Array.isArray(this.locations) && this.locations.length > 0)
            ? this.locations
            : [{ name: 'Location 1' }];
    },
    addLocation() {
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.addLocation())) return;
        if (this.isFinalized) {
            this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒');
            return;
        }
        const actKey = this.selectedActivityKey;
        if (!actKey) return;
        const curLocs = this.getActLocations(actKey);
        const locName = `Location ${curLocs.length + 1}`;
        if (!this.activityLocations) this.activityLocations = {};
        if (!this.activityLocations[actKey] || !Array.isArray(this.activityLocations[actKey])) {
            this.activityLocations[actKey] = JSON.parse(JSON.stringify(curLocs));
        }
        this.activityLocations[actKey].push({ name: locName });
        const matCount = this.activities[actKey] ? this.activities[actKey].materials.length : 0;
        if (!this.activityQuantities[actKey]) {
            this.activityQuantities[actKey] = [];
        }
        this.activityQuantities[actKey].push(new Array(matCount).fill(''));
        this.activityLocations = Object.assign({}, this.activityLocations);

        // Synchronize with poleScheduleLocations if configured
        if (!this.poleScheduleLocations) this.poleScheduleLocations = {};
        this.poleScheduleLocations[actKey] = JSON.parse(JSON.stringify(this.activityLocations[actKey]));
        this.poleScheduleLocations = { ...this.poleScheduleLocations };
        if (this.poleScheduleQuantities && this.poleScheduleQuantities[actKey]) {
            const newLIdx = this.activityLocations[actKey].length - 1;
            if (!this.poleScheduleQuantities[actKey][newLIdx]) {
                this.poleScheduleQuantities[actKey][newLIdx] = {};
            }
        }

        this.saveToStorage();
        this.showToast(`Added location "${locName}" in activity ${actKey}`, '📍');
    },
    removeLocation(index) {
        if (this.isFinalized) {
            this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒');
            return;
        }
        const actKey = this.selectedActivityKey;
        if (!actKey) return;
        const curLocs = this.getActLocations(actKey);
        if (curLocs.length <= 1) {
            this.showToast('At least one location is required.', '⚠️');
            return;
        }
        const name = curLocs[index].name;
        if (!this.activityLocations) this.activityLocations = {};
        if (!this.activityLocations[actKey] || !Array.isArray(this.activityLocations[actKey])) {
            this.activityLocations[actKey] = JSON.parse(JSON.stringify(curLocs));
        }
        this.activityLocations[actKey].splice(index, 1);
        if (this.activityQuantities[actKey] && this.activityQuantities[actKey][index]) {
            this.activityQuantities[actKey].splice(index, 1);
        }
        this.activityLocations = Object.assign({}, this.activityLocations);

        // Synchronize with poleScheduleLocations
        if (this.poleScheduleLocations && this.poleScheduleLocations[actKey]) {
            this.poleScheduleLocations[actKey] = JSON.parse(JSON.stringify(this.activityLocations[actKey]));
            this.poleScheduleLocations = { ...this.poleScheduleLocations };
            if (this.poleScheduleQuantities && this.poleScheduleQuantities[actKey]) {
                delete this.poleScheduleQuantities[actKey][index];
                const newObj = {};
                this.activityLocations[actKey].forEach((_, idx) => {
                    const oldIdx = idx >= index ? idx + 1 : idx;
                    newObj[idx] = this.poleScheduleQuantities[actKey][oldIdx] || {};
                });
                this.poleScheduleQuantities[actKey] = newObj;
            }
        }

        this.saveToStorage();
        this.showToast(`Removed location "${name}" from activity ${actKey}`, '🗑️');
    },
    renameLocation(locIdx, newName) {
        if (this.isFinalized) {
            this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒');
            return;
        }
        const actKey = this.selectedActivityKey;
        if (!actKey) return;
        if (!this.activityLocations) this.activityLocations = {};
        if (!this.activityLocations[actKey] || !Array.isArray(this.activityLocations[actKey])) {
            this.activityLocations[actKey] = JSON.parse(JSON.stringify(this.getActLocations(actKey)));
        }
        if (this.activityLocations[actKey][locIdx]) {
            const clean = (newName !== undefined && newName !== null) ? String(newName).trim() : '';
            this.activityLocations[actKey][locIdx].name = clean || `Location ${locIdx + 1}`;
        }
        this.activityLocations = Object.assign({}, this.activityLocations);

        // Synchronize with poleScheduleLocations
        if (this.poleScheduleLocations && this.poleScheduleLocations[actKey]) {
            this.poleScheduleLocations[actKey] = JSON.parse(JSON.stringify(this.activityLocations[actKey]));
            this.poleScheduleLocations = { ...this.poleScheduleLocations };
        }

        this.saveToStorage();
    },
    onLocationInput(locIdx, newName) {
        const actKey = this.selectedActivityKey;
        if (!actKey) return;
        if (!this.activityLocations) this.activityLocations = {};
        if (!this.activityLocations[actKey] || !Array.isArray(this.activityLocations[actKey])) {
            this.activityLocations[actKey] = JSON.parse(JSON.stringify(this.getActLocations(actKey)));
        }
        if (this.activityLocations[actKey][locIdx]) {
            this.activityLocations[actKey][locIdx].name = newName;
        }
    },
    editCurrentLocationPrompt() {
        if (this.isFinalized) {
            this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒');
            return;
        }
        const actKey = this.selectedActivityKey;
        const locs = this.getActLocations(actKey);
        let targetIdx = 0;
        if (this.selectedLocationIdx !== 'ALL' && this.selectedLocationIdx !== null && this.selectedLocationIdx !== undefined) {
            targetIdx = Number(this.selectedLocationIdx);
            if (isNaN(targetIdx) || targetIdx < 0 || targetIdx >= locs.length) targetIdx = 0;
        }
        const curName = (locs[targetIdx] && locs[targetIdx].name) || `Location ${targetIdx + 1}`;
        const newName = prompt(`Activity ${actKey} — Location ${targetIdx + 1} ka naya naam likhein:`, curName);
        if (newName !== null && newName.trim() !== '') {
            this.renameLocation(targetIdx, newName.trim());
            this.showToast(`Location renamed to "${newName.trim()}"`, '✏️');
        }
    },
    onActivityChange() {
        this.selectedLocationIdx = 'ALL';
        if (typeof this.initQuantitiesForActivity === 'function') {
            this.initQuantitiesForActivity(this.selectedActivityKey);
        }
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function' && this.selectedActivityKey) {
            this.syncPoleScheduleToBillingAndReconciliation(this.selectedActivityKey);
        }
        // billing.js wale version me yahi save tha — merge shadowing me kho gaya tha, wapas add kiya
        this.saveToStorage();
    },
    onExtraItemCodeSearch() {
        this.showExtraItemSuggest = true;
    },
    selectExtraItemCode(mat) {
        const code = mat.itemCode || mat.code || '';
        if (code === 'N/A') {
            this.newMaterial.sapCode = 'N/A';
            this.newMaterial.codeSearch = '[N/A] NOT APPLICABLE';
            this.newMaterial.sapDescription = 'NOT APPLICABLE';
            this.newMaterial.sapUom = this.newMaterial.unit || 'No';
            this.newMaterial.docHeader = '0031006347';
            this.newMaterial.sapItems = [{
                code: 'N/A',
                desc: 'NOT APPLICABLE',
                uom: this.newMaterial.unit || 'No',
                qty: 1,
                docHeader: '0031006347'
            }];
            this.showExtraItemSuggest = false;
            return;
        }
        this.newMaterial.desc = mat.desc;
        this.newMaterial.unit = mat.unit || mat.uom || 'No';
        this.newMaterial.rate = mat.rate || 0;
        this.newMaterial.sapCode = code;
        this.newMaterial.codeSearch = code ? `[${code}] ${mat.desc}` : mat.desc;
        this.newMaterial.sapDescription = mat.sapDescription || mat.desc || '';
        this.newMaterial.sapUom = mat.sapUom || mat.uom || mat.unit || '';
        this.newMaterial.docHeader = mat.docHeader || '0031006347';
        if (mat.sapItems && mat.sapItems.length) {
            this.newMaterial.sapItems = JSON.parse(JSON.stringify(mat.sapItems));
        } else if (code) {
            this.newMaterial.sapItems = [{
                code: code,
                desc: mat.desc,
                uom: mat.uom || mat.unit || 'No',
                qty: 1,
                docHeader: mat.docHeader || '0031006347'
            }];
        }
        this.showExtraItemSuggest = false;
    },
    submitAddMaterial() {
        if (this.isFinalized) {
            this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒');
            return;
        }
        if (!this.newMaterial.desc) {
            alert('Please enter material description');
            return;
        }
        const itemNo = this.newMaterial.no || (this.currentActivity.materials.length + 1).toString();

        let code = (this.newMaterial.sapCode || '').trim();
        if (!code && this.newMaterial.codeSearch) {
            const trimmed = this.newMaterial.codeSearch.trim();
            const match = trimmed.match(/^\[(.*?)\]/);
            if (match) {
                code = match[1].trim();
            } else if (/^\d{6,10}$/.test(trimmed)) {
                code = trimmed;
            } else if (/^(n\/?a|not\s*applicable)$/i.test(trimmed)) {
                code = 'N/A';
            }
        }
        if (code.toUpperCase() === 'N/A' || code.toUpperCase() === 'NA') {
            code = 'N/A';
        }

        let sapItem = null;
        if (code === 'N/A') {
            sapItem = {
                code: 'N/A',
                desc: 'NOT APPLICABLE',
                uom: this.newMaterial.unit || 'No',
                docHeader: '0031006347'
            };
        } else if (code && this.sapMaterialsMaster) {
            sapItem = this.sapMaterialsMaster.find(s => s.code === code);
        }
        if (!sapItem && this.newMaterial.desc && this.sapMaterialsMaster) {
            const descNorm = this.newMaterial.desc.trim().toLowerCase();
            sapItem = this.sapMaterialsMaster.find(s => s.desc && s.desc.trim().toLowerCase() === descNorm);
            if (sapItem && !code) code = sapItem.code;
        }

        if (!code) {
            code = this.resolveExtraSapCode({ desc: this.newMaterial.desc, no: itemNo, unit: this.newMaterial.unit });
        }

        const sDesc = (sapItem && sapItem.desc) || this.newMaterial.sapDescription || this.newMaterial.desc || code;
        const sUom = (sapItem && sapItem.uom) || this.newMaterial.sapUom || this.newMaterial.unit || 'No';
        const docHeader = this.newMaterial.docHeader || (sapItem && sapItem.docHeader) || '0031006347';

        let sapItems = [];
        if (this.newMaterial.sapItems && this.newMaterial.sapItems.length) {
            sapItems = JSON.parse(JSON.stringify(this.newMaterial.sapItems));
        } else {
            sapItems = [{
                code: code,
                desc: sDesc,
                uom: sUom,
                qty: 1,
                docHeader: docHeader
            }];
        }

        const newMat = {
            no: itemNo,
            desc: this.newMaterial.desc,
            unit: this.newMaterial.unit || sUom || 'No',
            rate: parseFloat(this.newMaterial.rate) || 0,
            itemCode: code,
            sapDescription: sDesc,
            sapUom: sUom,
            docHeader: docHeader,
            sapItems: sapItems,
            isExtra: true
        };
        this.currentActivity.materials.push(newMat);
        const actKey = this.selectedActivityKey || '907';
        if (!this.activityQuantities) this.activityQuantities = {};
        if (!this.activityQuantities[actKey] || !Array.isArray(this.activityQuantities[actKey])) {
            const numLocs = (typeof this.getActLocations === 'function' ? this.getActLocations(actKey).length : 1);
            this.activityQuantities[actKey] = Array.from({ length: numLocs }, () => new Array(this.currentActivity.materials.length).fill(''));
        } else {
            this.activityQuantities[actKey].forEach(locArr => {
                while (locArr.length < this.currentActivity.materials.length) {
                    locArr.push('');
                }
            });
        }
        // 📐 Immediately sync Pole Schedule quantities for all items (including this newly added extra item)
        if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
            this.syncPoleScheduleToBillingAndReconciliation(actKey);
        }
        this.showAddMaterialModal = false;
        this.showExtraItemSuggest = false;
        this.newMaterial = { no: '', desc: '', unit: 'No', rate: 0, codeSearch: '', sapCode: '', sapItems: [] };
        this.saveToStorage();
        if (typeof this.syncToMongoNow === 'function') this.syncToMongoNow({ force: true });
        this.showToast('Extra item added at bottom ✨', '✅');
    },
    removeItem(itemIndex) {
        if (this.isFinalized) {
            this.showToast('⚠️ Bill is locked. Please unlock first.', '🔒');
            return;
        }
        if (confirm('Are you sure you want to delete this row?')) {
            this.currentActivity.materials.splice(itemIndex, 1);
            const qMatrix = this.activityQuantities[this.selectedActivityKey];
            if (qMatrix) {
                qMatrix.forEach(locArr => locArr.splice(itemIndex, 1));
            }
            if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function' && this.selectedActivityKey) {
                this.syncPoleScheduleToBillingAndReconciliation(this.selectedActivityKey);
            }
            this.saveToStorage();
            if (typeof this.syncToMongoNow === 'function') this.syncToMongoNow({ force: true });
            this.showToast('Item deleted', '🗑️');
        }
    },
    openNutBoltCalculator() {
        this.showNutBoltModal = true;
    },
    openConcretingCalculator() {
        this.showConcretingModal = true;
    },
    resetNutBolt() {
        this.nutBoltData.forEach(item => item.qty = '');
    },
    resetConcrete() {
        this.concretePoleData.forEach(item => item.poles = '');
        this.concreteMuffingData.forEach(item => item.qty = '');
    },
    openSapItemManager(item, origIndex, contextType, contextKey) {
        if (this.isFinalized) {
            this.showToast('Bill is finalized & locked. Unlock first to change SAP codes.', 'Lock');
            return;
        }
        this.activeSapManagerOrigIndex = origIndex !== undefined ? origIndex : (item.origIndex !== undefined ? item.origIndex : -1);
        if (contextType) {
            this.activeSapManagerContextType = contextType;
        } else if (this.currentView === 'poleSchedule') {
            this.activeSapManagerContextType = 'poleSchedule';
        } else if (this.currentView === 'detail') {
            this.activeSapManagerContextType = 'activity';
        } else {
            const isPole = this.currentPoleScheduleMaterials && this.currentPoleScheduleMaterials.some(m => m === item || (m.origIndex === origIndex && m.desc === item.desc));
            this.activeSapManagerContextType = isPole ? 'poleSchedule' : 'activity';
        }
        this.activeSapManagerContextKey = contextKey || (this.activeSapManagerContextType === 'poleSchedule' ? (this.selectedPoleScheduleKey || '907') : (this.selectedActivityKey || '907'));

        // Table rows are filtered/sorted copies. Edit the source material so the
        // badge, modal and saved schedule all observe the same mapping.
        const key = this.activeSapManagerContextKey;
        const source = this.activeSapManagerContextType === 'poleSchedule'
            ? (this.poleSchedules && this.poleSchedules[key])
            : (this.activities && this.activities[key]);
        const materials = source && source.materials;
        if (Array.isArray(materials)) {
            let index = this.activeSapManagerOrigIndex;
            if (!Number.isInteger(index) || index < 0 || !materials[index]) {
                index = materials.indexOf(item);
                if (index < 0 && item.no !== undefined) {
                    const matches = materials.map((m, i) => String(m.no) === String(item.no) ? i : -1).filter(i => i >= 0);
                    if (matches.length === 1) index = matches[0];
                }
            }
            if (index < 0 || !materials[index]) {
                this.showToast('Material row not found. Reopen the schedule to map it.', '⚠️');
                return;
            }
            this.activeSapManagerOrigIndex = index;
            item = materials[index];
        } else {
            this.showToast('Schedule not found. Reopen it to map materials.', '⚠️');
            return;
        }
        
        // Ensure valid sapItems array
        if (!item.sapItems || !Array.isArray(item.sapItems)) {
            item.sapItems = [];
            if (item.itemCode && item.itemCode !== 'N/A') {
                item.sapItems.push({
                    code: item.itemCode,
                    desc: item.sapDescription || item.desc || item.itemCode,
                    uom: item.sapUom || item.unit || 'No',
                    qty: 1,
                    docHeader: item.docHeader || '0031006347'
                });
            } else if (item.itemCode === 'N/A') {
                item.sapItems.push({
                    code: 'N/A',
                    desc: 'NOT APPLICABLE',
                    uom: item.unit || 'No',
                    qty: 1,
                    docHeader: '0031006347'
                });
            }
        }
        
        this.activeSapManagerItem = item;
        this._sapManagerLastSnapshot = null;
        this.sapManagerSearchQuery = '';
        this.sapManagerSuggestions = [];
        this.showSapItemManagerModal = true;
        
        this.$nextTick(() => {
            if (this.$refs.sapManagerSearchInput) {
                this.$refs.sapManagerSearchInput.focus();
            }
        });
    },
    onSapManagerSearchInput() {
        const q = (this.sapManagerSearchQuery || '').trim().toLowerCase();
        if (!q || q.length < 1) {
            this.sapManagerSuggestions = [];
            return;
        }
        const master = this.sapMaterialsMaster || [];
        const results = [];
        for (let i = 0; i < master.length && results.length < 20; i++) {
            const s = master[i];
            if (!s) continue;
            const code = String(s.code || '').toLowerCase();
            const desc = String(s.desc || '').toLowerCase();
            if (code.includes(q) || desc.includes(q)) {
                results.push(s);
            }
        }
        this.sapManagerSuggestions = results;
    },
    selectSapItemForManager(s) {
        if (!this.activeSapManagerItem) return;
        if (!this.activeSapManagerItem.sapItems) this.activeSapManagerItem.sapItems = [];
        
        const items = this.activeSapManagerItem.sapItems;
        if (items.length === 1 && (!items[0].code || items[0].code === 'N/A' || items[0].code === '')) {
            items[0].code = s.code;
            items[0].desc = s.desc;
            items[0].uom = s.uom || 'No';
            items[0].docHeader = s.docHeader || '0031006347';
        } else {
            if (!items.some(x => x.code === s.code)) {
                items.push({
                    code: s.code,
                    desc: s.desc,
                    uom: s.uom || 'No',
                    qty: 1,
                    docHeader: s.docHeader || '0031006347'
                });
            }
        }
        
        this.syncActiveSapManagerItem();
        this.sapManagerSearchQuery = '';
        this.sapManagerSuggestions = [];
        if (typeof this.isSapCodeIssuedToActiveContractor === 'function' && this.isSapCodeIssuedToActiveContractor(s.code) === false) {
            this.showToast(`⚠️ No stock issued to this contractor for code [${s.code}] (Net Issue: 0).`, 'Alert');
        } else {
            this.showToast(`Linked SAP Code: [${s.code}]`, 'Check');
        }
    },
    setSapItemNa() {
        if (!this.activeSapManagerItem) return;
        this.activeSapManagerItem.sapItems = [{
            code: 'N/A',
            desc: 'NOT APPLICABLE',
            uom: this.activeSapManagerItem.unit || 'No',
            qty: 1,
            docHeader: '0031006347'
        }];
        this.syncActiveSapManagerItem();
        this.sapManagerSearchQuery = '';
        this.sapManagerSuggestions = [];
        this.showToast('SAP marked as [N/A] Not Applicable', 'Tag');
    },
    setSapItemCustom() {
        if (!this.activeSapManagerItem) return;
        const customCode = prompt('Enter a custom extra SAP code (for example EXTRA-99 or a SAP code):', this.activeSapManagerItem.itemCode || '');
        if (!customCode || !customCode.trim()) return;
        const code = customCode.trim().toUpperCase();
        if (!this.activeSapManagerItem.sapItems) this.activeSapManagerItem.sapItems = [];
        this.activeSapManagerItem.sapItems.push({
            code: code,
            desc: this.activeSapManagerItem.desc || code,
            uom: this.activeSapManagerItem.unit || 'No',
            qty: 1,
            docHeader: '0031006347'
        });
        this.syncActiveSapManagerItem();
        this.showToast(`Custom SAP Code [${code}] added`, 'Plus');
    },
    removeSapItemFromManager(sIdx) {
        if (!this.activeSapManagerItem || !this.activeSapManagerItem.sapItems) return;
        this.activeSapManagerItem.sapItems.splice(sIdx, 1);
        this.syncActiveSapManagerItem();
    },
    syncActiveSapManagerItem() {
        if (!this.activeSapManagerItem) return;
        const snapshot = JSON.stringify([this.activeSapManagerContextType, this.activeSapManagerContextKey,
            this.activeSapManagerOrigIndex, this.activeSapManagerItem.sapItems, this.activeSapManagerItem.desc, this.activeSapManagerItem.unit]);
        if (snapshot === this._sapManagerLastSnapshot) return;
        const items = this.activeSapManagerItem.sapItems || [];
        
        if (items.length === 0) {
            this.activeSapManagerItem.itemCode = '';
            this.activeSapManagerItem.sapDescription = '';
            this.activeSapManagerItem.sapUom = '';
        } else if (items.length === 1) {
            this.activeSapManagerItem.itemCode = items[0].code;
            this.activeSapManagerItem.sapDescription = items[0].desc;
            this.activeSapManagerItem.sapUom = items[0].uom;
            if (items[0].docHeader) this.activeSapManagerItem.docHeader = items[0].docHeader;
        } else {
            this.activeSapManagerItem.itemCode = items.map(s => s.code).filter(Boolean).join(', ');
            this.activeSapManagerItem.sapDescription = items.map(s => s.desc).filter(Boolean).join(' | ');
            this.activeSapManagerItem.sapUom = items[0].uom || this.activeSapManagerItem.unit;
        }
        
        const isPole = this.activeSapManagerContextType === 'poleSchedule';
        if (isPole) {
            const k = this.activeSapManagerContextKey || this.selectedPoleScheduleKey || '907';
            if (!this.poleSchedules) this.poleSchedules = {};
            if (!this.poleSchedules[k]) {
                const s = typeof this.getCurrentPoleSchedule === 'function' ? this.getCurrentPoleSchedule() : (typeof defaultPoleSchedules !== 'undefined' ? defaultPoleSchedules[k] : {});
                this.poleSchedules[k] = JSON.parse(JSON.stringify(s || { title: `Pole Schedule ${k}`, materials: [] }));
            }
            const curSched = this.poleSchedules[k];
            if (curSched && Array.isArray(curSched.materials) && this.activeSapManagerOrigIndex >= 0) {
                const targetMat = curSched.materials[this.activeSapManagerOrigIndex];
                if (targetMat) {
                    targetMat.sapItems = JSON.parse(JSON.stringify(this.activeSapManagerItem.sapItems));
                    targetMat.itemCode = this.activeSapManagerItem.itemCode;
                    targetMat.sapDescription = this.activeSapManagerItem.sapDescription;
                    targetMat.sapUom = this.activeSapManagerItem.sapUom;
                    if (this.activeSapManagerItem.desc) targetMat.desc = this.activeSapManagerItem.desc;
                    if (this.activeSapManagerItem.docHeader) targetMat.docHeader = this.activeSapManagerItem.docHeader;
                }
            }
            this.poleSchedules = { ...this.poleSchedules };
            if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
                this.syncPoleScheduleToBillingAndReconciliation(k);
            }
            if (typeof this.scheduleMappingSync !== 'function' && typeof this.persistPoleSchedulesToMasterFile === "function") {
                this.persistPoleSchedulesToMasterFile(true);
            }
        } else {
            // Activity context
            const k = this.activeSapManagerContextKey || this.selectedActivityKey || '907';
            const curAct = (this.activities && this.activities[k]) || this.currentActivity;
            if (curAct && Array.isArray(curAct.materials) && this.activeSapManagerOrigIndex >= 0) {
                const targetMat = curAct.materials[this.activeSapManagerOrigIndex];
                if (targetMat) {
                    targetMat.sapItems = JSON.parse(JSON.stringify(this.activeSapManagerItem.sapItems));
                    targetMat.itemCode = this.activeSapManagerItem.itemCode;
                    targetMat.sapDescription = this.activeSapManagerItem.sapDescription;
                    targetMat.sapUom = this.activeSapManagerItem.sapUom;
                    if (this.activeSapManagerItem.desc) targetMat.desc = this.activeSapManagerItem.desc;
                    if (this.activeSapManagerItem.docHeader) targetMat.docHeader = this.activeSapManagerItem.docHeader;
                }
            }
            this.activities = { ...this.activities };
            if (typeof this.scheduleMappingSync !== 'function' && typeof this.persistActivitiesToMasterFile === "function") {
                this.persistActivitiesToMasterFile(true);
            }
            if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
                this.syncPoleScheduleToBillingAndReconciliation(k);
            }
        }
        
        this.saveToStorage();
        if (typeof this.scheduleMappingSync === 'function') {
            this.scheduleMappingSync();
        }
        this._sapManagerLastSnapshot = snapshot;
    },
    closeSapItemManager() {
        this.syncActiveSapManagerItem();
        this.showSapItemManagerModal = false;
        this.activeSapManagerItem = null;
        this.activeSapManagerOrigIndex = -1;
        this.sapManagerSearchQuery = '';
        this.sapManagerSuggestions = [];
        this.saveToStorage();
        if (typeof this.syncToMongoNow === 'function') {
            this.syncToMongoNow({ manual: true, force: true });
        }
    },
    onSapManagerItemQtyChange(sItem, val) {
        if (!sItem) return;
        const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(val) : val;
        let num = Number(evalVal);
        if (isNaN(num) || num < 0) num = 1;
        sItem.qty = num;
        this.syncActiveSapManagerItem();
        this.showToast(`Split Ratio updated: ${num} (${sItem.code})`, 'Check');
    },
    splitSapItemsEqually(item) {
        if (!item || !item.sapItems || item.sapItems.length === 0) return;
        const count = item.sapItems.length;
        const ratio = count === 2 ? 0.5 : Number((1 / count).toFixed(4));
        item.sapItems.forEach(s => {
            s.qty = ratio;
        });
        this.syncActiveSapManagerItem();
        this.showToast(`Divided equally: ${ratio} (${(ratio * 100).toFixed(0)}%) each across ${count} items`, 'Check');
    },
    setAllSapItemsRatio(item, val) {
        if (!item || !item.sapItems) return;
        const ratio = Number(val) || 1;
        item.sapItems.forEach(s => {
            s.qty = ratio;
        });
        this.syncActiveSapManagerItem();
        this.showToast(`Set ratio ${ratio} for all components`, 'Check');
    },
    toggleSapManagerItemMode(sItem) {
        if (this.isFinalized) return;
        sItem.isManual = !sItem.isManual;
        if (sItem.isManual) {
            if (sItem.manualQty === undefined || sItem.manualQty === null || sItem.manualQty === '') {
                const curReco = this.getSapComponentCalculatedRecoQty(this.activeSapManagerItem, sItem);
                sItem.manualQty = Number(curReco) || 0;
            }
        }
        this.saveToStorage();
        if (typeof this.scheduleMappingSync === 'function') this.scheduleMappingSync();
    },
    onSapManagerItemRoundModeChange(sItem, newMode) {
        if (this.isFinalized) return;
        sItem.roundMode = newMode || 'default';
        this.saveToStorage();
        if (typeof this.scheduleMappingSync === 'function') this.scheduleMappingSync();
    },
    onSapManagerItemManualQtyChange(sItem, val) {
        if (this.isFinalized) return;
        const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(val) : val;
        let v = Number(evalVal);
        if (isNaN(v) || v < 0) v = 0;
        const itemRoundMode = (sItem && sItem.roundMode && sItem.roundMode !== 'default') ? sItem.roundMode : (this.mappingRoundMode || 'none');
        if (itemRoundMode && itemRoundMode !== 'none' && typeof this.applyRoundValue === 'function') {
            v = this.applyRoundValue(v, itemRoundMode);
        }
        sItem.manualQty = v;
        this.saveToStorage();
        if (typeof this.scheduleMappingSync === 'function') this.scheduleMappingSync();
    },
    getSapComponentCalculatedRecoQty(item, sItem, actKeyOverride) {
        if (!item) return '0.00';
        const targetUnit = typeof this.getRecoTargetUnit === 'function' ? this.getRecoTargetUnit(item, sItem) : (sItem.uom || item.sapUom);
        const isKmTarget = typeof this.isRecoKmUnit === 'function' && this.isRecoKmUnit(targetUnit);
        const itemRoundMode = (sItem && sItem.roundMode && sItem.roundMode !== 'default') ? sItem.roundMode : (this.mappingRoundMode || 'none');
        if (sItem && sItem.isManual) {
            const mRaw = (sItem.manualQty !== undefined && sItem.manualQty !== null && sItem.manualQty !== '') ? sItem.manualQty : sItem.qty;
            const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(mRaw) : mRaw;
            let recoQty = Number(evalVal);
            if (isNaN(recoQty)) recoQty = 0;
            if (!isKmTarget && itemRoundMode && itemRoundMode !== 'none' && typeof this.applyRoundValue === 'function') {
                recoQty = this.applyRoundValue(recoQty, itemRoundMode);
            }
            return (!isKmTarget && (itemRoundMode === 'round' || itemRoundMode === 'ceil' || itemRoundMode === 'floor')) ? String(recoQty) : (isKmTarget && typeof this.roundRecoQuantity === 'function' ? String(this.roundRecoQuantity(recoQty, targetUnit)) : Number(recoQty.toFixed(isKmTarget ? 3 : 2)).toString());
        }
        let totalActQty = 0;
        const isPoleManager = this.activeSapManagerItem === item && this.activeSapManagerContextType === 'poleSchedule';
        const actKey = actKeyOverride || (isPoleManager ? this.activeSapManagerContextKey : this.selectedActivityKey);
        const matrices = isPoleManager ? this.poleScheduleQuantities : this.activityQuantities;
        const qMatrix = (matrices && matrices[actKey]) || [];
        let origIdx = (item.origIndex !== undefined) ? item.origIndex : (this.activeSapManagerOrigIndex >= 0 ? this.activeSapManagerOrigIndex : -1);
        if (origIdx < 0 && actKey && this.activities[actKey] && this.activities[actKey].materials) {
            origIdx = this.activities[actKey].materials.indexOf(item);
        }
        if (origIdx >= 0) {
            Object.values(qMatrix).forEach(locArr => {
                const raw = locArr[origIdx];
                const evalVal = (typeof this.evalFormula === 'function') ? this.evalFormula(raw) : raw;
                const v = (evalVal === '' || evalVal === null || evalVal === undefined) ? 0 : parseFloat(evalVal);
                if (!isNaN(v)) totalActQty += v;
            });
        }
        const factorRaw = (sItem && sItem.qty !== undefined) ? sItem.qty : 1;
        const factorEval = (typeof this.evalFormula === 'function') ? this.evalFormula(factorRaw) : factorRaw;
        const factor = isNaN(Number(factorEval)) ? 1 : Number(factorEval);
        let recoQty = totalActQty * factor;
        if (typeof this.getRecoUnitDivisor === 'function') recoQty /= this.getRecoUnitDivisor(item, sItem, targetUnit);
        if (!isKmTarget && itemRoundMode && itemRoundMode !== 'none' && typeof this.applyRoundValue === 'function') {
            recoQty = this.applyRoundValue(recoQty, itemRoundMode);
        }
        return (!isKmTarget && (itemRoundMode === 'round' || itemRoundMode === 'ceil' || itemRoundMode === 'floor')) ? String(recoQty) : (isKmTarget && typeof this.roundRecoQuantity === 'function' ? String(this.roundRecoQuantity(recoQty, targetUnit)) : Number(recoQty.toFixed(isKmTarget ? 3 : 2)).toString());
    }
};
