/** Contractor-specific SAP overrides. Measurements, descriptions and rates stay in the bill. */
(function () {
    const clone = value => JSON.parse(JSON.stringify(value));
    const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);
    const fields = ['itemCode', 'sapDescription', 'sapUom', 'docHeader', 'sapItems', 'activityMaterialNo', 'unit'];
    function rowsFor(groups, visit) {
        Object.entries(groups || {}).forEach(([schedule, group]) => {
            const seen = {};
            (group.materials || []).forEach(row => {
                if (!row || row.isSection || row.isSpan) return;
                const identity = JSON.stringify([String(row.no || ''), String(row.desc || '')]);
                const occurrence = seen[identity] || 0;
                seen[identity] = occurrence + 1;
                visit(schedule, JSON.stringify([identity, occurrence]), row);
            });
        });
    }
    function mapping(row) {
        const out = {};
        fields.forEach(field => {
            if (row[field] !== undefined) out[field] = clone(row[field]);
            else if (field === 'sapItems') out[field] = [];
            else if (field !== 'activityMaterialNo' && field !== 'unit') out[field] = '';
        });
        // Fixed reconciliation quantities belong to the bill, not a reusable SAP mapping.
        if (out.sapItems) out.sapItems.forEach(s => { delete s.manualQty; delete s.isManual; });
        return out;
    }
    function snapshot(groups) {
        const out = {};
        rowsFor(groups, (schedule, key, row) => {
            if (!out[schedule]) out[schedule] = {};
            out[schedule][key] = mapping(row);
        });
        return out;
    }
    window.ContractorMappingModule = {
        contractorMappingId() {
            if (window.BillingSharedMappingDefaults) return '__shared_default__';
            const id = String(this.selectedContractorId || '');
            return id && id !== 'custom' ? id : '';
        },
        initializeContractorMappings() {
            if (!this.contractorMappingState || this.contractorMappingState.version !== 1) {
                this.contractorMappingState = {
                    version: 1,
                    base: {
                        activities: snapshot(window.defaultActivities || this.activities),
                        poleSchedules: snapshot(window.defaultPoleSchedules || this.poleSchedules)
                    },
                    profiles: {}
                };
            }
            this._activeMappingContractorId = this.contractorMappingId();
            const id = this._activeMappingContractorId;
            if (window.BillingSharedMappingDefaults && !this.isFinalized && !this.cachedContractorMapping(id, this.contractorMappingState.profiles[id])) {
                // Seed the shared default from the latest corrected local profile,
                // including a correction saved from an older bill.
                const candidates = Object.entries(this.contractorMappingState.profiles).map(([key, profile]) => this.cachedContractorMapping(key, profile));
                try {
                    for (let i = 0; i < localStorage.length; i++) {
                        const key = localStorage.key(i);
                        if (key?.startsWith('billing_contractor_mapping_v1_')) candidates.push(this.cachedContractorMapping(key.slice('billing_contractor_mapping_v1_'.length)));
                    }
                } catch (_) {}
                const latest = candidates.filter(profile => profile?.version === 1 && profile.rows && profile.updatedAt > 0).sort((a, b) => b.updatedAt - a.updatedAt)[0];
                if (latest) {
                    this.contractorMappingState.profiles[id] = { ...clone(latest), dirty: true };
                    this.cacheContractorMapping(id, this.contractorMappingState.profiles[id]);
                }
            }
            const saved = id && this.contractorMappingState.profiles[id];
            const cached = id && this.cachedContractorMapping(id, saved);
            if (!this.isFinalized && cached) {
                this.contractorMappingState.profiles[id] = cached;
                // Restore a newer standalone profile before capture can mistake
                // an older bill/default catalogue for a fresh mapping edit.
                this.applyContractorMapping(cached);
            }
            this.captureContractorMapping();
            this.mappingCloudStatus = id && this.contractorMappingState.profiles[id]?.dirty ? 'pending' : 'idle';
            this.mappingCloudError = '';
            if (!this.isFinalized && this.mappingCloudStatus === 'pending' && typeof this.scheduleMappingSync === 'function') this.scheduleMappingSync();
        },
        captureContractorMapping(force = false) {
            const state = this.contractorMappingState;
            const id = this._activeMappingContractorId;
            if (!state || !id || this.isFinalized) return;
            const rows = { activities: {}, poleSchedules: {} };
            let hasOverrides = false;
            ['activities', 'poleSchedules'].forEach(kind => {
                rowsFor(this[kind], (schedule, key, row) => {
                    const value = mapping(row);
                    const base = state.base[kind][schedule] && state.base[kind][schedule][key];
                    const differs = JSON.stringify(value) !== JSON.stringify(base);
                    if (differs) hasOverrides = true;
                    if (differs || window.BillingSharedMappingDefaults) {
                        if (!rows[kind][schedule]) rows[kind][schedule] = {};
                        rows[kind][schedule][key] = value;
                    }
                });
            });
            const previous = state.profiles[id];
            if (!force && previous && JSON.stringify(previous.rows) === JSON.stringify(rows)) return;
            state.profiles[id] = { version: 1, rows, updatedAt: previous || hasOverrides ? Math.max(Date.now(), (previous && previous.updatedAt || 0) + 1) : 0, dirty: !!previous || hasOverrides };
            this.cacheContractorMapping(id, state.profiles[id]);
        },
        cacheContractorMapping(id, profile) {
            try { localStorage.setItem('billing_contractor_mapping_v1_' + id, JSON.stringify(profile)); } catch (e) {}
        },
        cachedContractorMapping(id, profile) {
            try {
                const cached = JSON.parse(localStorage.getItem('billing_contractor_mapping_v1_' + id));
                if (cached && cached.version === 1 && cached.rows && typeof cached.rows === 'object' && (!profile || cached.updatedAt > profile.updatedAt ||
                    (cached.updatedAt === profile.updatedAt && cached.dirty === false && JSON.stringify(cached.rows) === JSON.stringify(profile.rows)))) return cached;
            } catch (e) {}
            return profile;
        },
        applyContractorMapping(profile) {
            const state = this.contractorMappingState;
            if (!state) return;
            ['activities', 'poleSchedules'].forEach(kind => {
                rowsFor(this[kind], (schedule, key, row) => {
                    const overrides = profile && profile.rows && profile.rows[kind] && profile.rows[kind][schedule];
                    const base = state.base[kind][schedule];
                    const value = own(overrides, key) ? overrides[key] : (base && base[key]);
                    // A custom row without a saved mapping for this contractor must
                    // not inherit the previous contractor's SAP codes.
                    fields.forEach(field => {
                        if (field === 'unit') {
                            // Profiles saved before editable units have no unit field.
                            const savedUnit = value?.unit ?? base?.[key]?.unit;
                            if (savedUnit !== undefined) row.unit = savedUnit;
                            return;
                        }
                        if (value && own(value, field)) row[field] = clone(value[field]);
                        else if (field === 'activityMaterialNo') delete row[field];
                        else if (field === 'sapItems') row[field] = [];
                        else row[field] = '';
                    });
                });
            });
            this.recoRevision = (this.recoRevision || 0) + 1;
            if (typeof this.syncPoleScheduleToBillingAndReconciliation === 'function') {
                Object.keys(this.poleScheduleQuantities || {}).forEach(key => this.syncPoleScheduleToBillingAndReconciliation(key));
            }
        },
        switchContractorMapping() {
            if (this._isLoading || this._loadingContractorMapping || this.isPerformingHistoryAction) return;
            if (!this.contractorMappingState) this.initializeContractorMappings();
            const id = this.contractorMappingId();
            if (id === this._activeMappingContractorId) return;
            const outgoing = this._activeMappingContractorId;
            this.captureContractorMapping();
            if (outgoing) this.persistContractorMapping(true, outgoing);
            this.showSapItemManagerModal = false;
            this.activeSapManagerItem = null;
            this._activeMappingContractorId = id;
            const profile = this.cachedContractorMapping(id, this.contractorMappingState.profiles[id]);
            if (id && profile) this.contractorMappingState.profiles[id] = profile;
            this.applyContractorMapping(profile);
            this.captureContractorMapping();
            this.mappingCloudStatus = id && this.contractorMappingState.profiles[id]?.dirty ? 'pending' : 'idle';
            this.mappingCloudError = '';
            if (id) this.loadContractorMapping(id);
        },
        async loadContractorMapping(id) {
            if (!id || this.isFinalized) return;
            const initial = JSON.stringify(this.contractorMappingState.profiles[id] || null);
            try {
                const headers = {};
                const apiKey = localStorage.getItem('billing_api_key');
                if (apiKey) headers['x-api-key'] = apiKey;
                const response = await fetch('/api/contractor-mapping?contractorId=' + encodeURIComponent(id), { headers });
                if (!response.ok) return;
                const result = await response.json();
                if (this._activeMappingContractorId !== id || this.isFinalized) return;
                const current = this.contractorMappingState.profiles[id];
                if (JSON.stringify(current || null) !== initial || (current && current.dirty)) return;
                if (result.success && result.profile && result.profile.version === 1 && result.profile.rows) {
                    const profile = result.profile;
                    if (current && current.updatedAt > profile.updatedAt) return;
                    this.contractorMappingState.profiles[id] = profile;
                    this.cacheContractorMapping(id, profile);
                    this.applyContractorMapping(profile);
                    this.saveToStorage();
                }
            } catch (e) { /* Offline: keep the bill/local contractor mapping. */ }
        },
        deferContractorMappingForAdmin(id, silent) {
            this.isAdminElevated = false; this.isAdminUnlocked = false; this.adminExpiresAt = 0;
            if (id === this._activeMappingContractorId) {
                this.mappingCloudStatus = 'verification-required';
                this.mappingCloudError = 'Mapping local saved hai. Cloud save ke liye Admin verify karein.';
            }
            const current = this.contractorMappingState?.profiles?.[id];
            if (current) this.cacheContractorMapping(id, current);
            // Background saves never interrupt editing with password dialogs.
            // An explicit Save/Retry resumes the original contractor after verification.
            if (!silent && !this.showAdminModal && typeof this.openAdminModal === 'function') {
                this.openAdminModal(() => this.persistContractorMapping(false, id));
            }
            return false;
        },
        async retryPendingContractorMappings() {
            if (this.isFinalized || !this.contractorMappingState) return true;
            let saved = true;
            for (const id of Object.keys(this.contractorMappingState.profiles || {})) {
                if (this.contractorMappingState.profiles[id]?.dirty && !await this.persistContractorMapping(true, id)) saved = false;
            }
            return saved;
        },
        async persistContractorMapping(silent = true, contractorId) {
            if (!this.contractorMappingState) this.initializeContractorMappings();
            const id = contractorId || this._activeMappingContractorId;
            if (!id) {
                this.mappingCloudStatus = 'pending';
                this.mappingCloudError = 'Named contractor select karein.';
                if (!silent) this.showToast('Mapping save karne ke liye named contractor select karein', '⚠️');
                return false;
            }
            if (id === this._activeMappingContractorId) this.captureContractorMapping();
            const profile = this.contractorMappingState.profiles[id];
            if (!profile) return false;
            if (!profile.dirty) {
                if (id === this._activeMappingContractorId) { this.mappingCloudStatus = 'synced'; this.mappingCloudError = ''; }
                if (!silent) this.showToast(window.BillingSharedMappingDefaults ? 'Shared mapping pehle se saved hai' : 'Is contractor ki mapping pehle se saved hai', '✅');
                return true;
            }
            if (typeof this.authNow === 'function' && typeof this.openAdminModal === 'function' && this.isPortalUnlocked &&
                (!this.isAdminElevated || !(this.adminExpiresAt > this.authNow()))) return this.deferContractorMappingForAdmin(id, silent);
            if (!this._contractorProfileWrites) this._contractorProfileWrites = {};
            if (!this._contractorProfileVersions) this._contractorProfileVersions = {};
            if (this._contractorProfileWrites[id] && this._contractorProfileVersions[id] === profile.updatedAt) return this._contractorProfileWrites[id];
            const payload = clone(profile);
            const previous = this._contractorProfileWrites[id] || Promise.resolve();
            const pending = previous.catch(() => {}).then(() => this.sendContractorMapping(id, payload, silent));
            this._contractorProfileWrites[id] = pending;
            this._contractorProfileVersions[id] = profile.updatedAt;
            try { return await pending; }
            finally {
                if (this._contractorProfileWrites[id] === pending) {
                    delete this._contractorProfileWrites[id]; delete this._contractorProfileVersions[id];
                }
            }
        },
        async sendContractorMapping(id, profile, silent) {
            const sentAt = profile.updatedAt;
            if (id === this._activeMappingContractorId) { this.mappingCloudStatus = 'saving'; this.mappingCloudError = ''; }
            try {
                const headers = { 'Content-Type': 'application/json' };
                const apiKey = localStorage.getItem('billing_api_key');
                if (apiKey) headers['x-api-key'] = apiKey;
                const response = await fetch('/api/contractor-mapping', {
                    method: 'POST', headers,
                    credentials: 'same-origin',
                    body: JSON.stringify({ contractorId: id, profile }),
                    ...(typeof AbortSignal !== 'undefined' ? { signal: AbortSignal.timeout(30000) } : {})
                });
                const result = await response.json().catch(() => null);
                if (!response.ok || !result || result.success !== true) {
                    if (response.status === 403 && /admin verification (?:expired|required)/i.test(result?.error || '')) {
                        return this.deferContractorMappingForAdmin(id, silent);
                    }
                    const reason = response.status === 401 ? 'Login session expire hai. Dobara login karein.' : (result && result.error || 'Server ne save confirm nahi kiya.');
                    throw new Error('HTTP ' + response.status + ': ' + reason);
                }
                const current = this.contractorMappingState.profiles[id];
                if (current && current.updatedAt === sentAt) {
                    current.dirty = false;
                    this.cacheContractorMapping(id, current);
                }
                if (id === this._activeMappingContractorId) {
                    this.mappingCloudStatus = current && current.dirty ? 'pending' : 'synced'; this.mappingCloudError = '';
                }
                if (!silent) this.showToast(window.BillingSharedMappingDefaults ? 'SAP mapping save ho gayi — sab naye bills ka default' : 'Is contractor ki SAP mapping save ho gayi', '✅');
                return true;
            } catch (e) {
                const reason = e.name === 'TimeoutError' || e.name === 'AbortError' ? 'Server timeout — dobara save karein.' : String(e.message || 'Network unavailable').slice(0, 180);
                if (id === this._activeMappingContractorId) { this.mappingCloudStatus = 'error'; this.mappingCloudError = reason; }
                if (!silent) this.showToast('Mapping local saved; cloud pending: ' + reason, '⚠️');
                return false;
            }
        }
    };
})();
