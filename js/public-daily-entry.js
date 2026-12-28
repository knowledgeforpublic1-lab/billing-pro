/* Standalone public portal. No billing scripts, data stores or admin credentials. */
(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const token = new URLSearchParams(location.hash.slice(1)).get('link') || '';
    let editor;
    try { editor = sessionStorage.getItem('dp-editor'); if (!editor) { editor = crypto.randomUUID() + crypto.randomUUID(); sessionStorage.setItem('dp-editor', editor); } }
    catch { editor = crypto.randomUUID() + crypto.randomUUID(); }
    let state, items = [], contractor, date = '', draft = blank(), dirty = false, edits = 0, timer, running, pending, limit = 80;
    let locationId = '', today = '';
    let lastError = '';
    let lastActivity = Date.now(), loading = false, storageReady = false, active = false, stagedRecovery;
    const formInputs = () => document.querySelectorAll('#materials input,#manpower input,#charges input,#work-items input,#remarks');
    const DEFAULT_WORK_ITEMS = [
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
    function getCustomWorkCatalog() {
        try { const arr = JSON.parse(localStorage.getItem('dp_custom_work_catalog') || '[]'); return Array.isArray(arr) ? arr : []; }
        catch { return []; }
    }
    function getWorkCatalog() {
        const list = [...DEFAULT_WORK_ITEMS];
        const seen = new Set(list.map(i => i.key));
        for (const item of getCustomWorkCatalog()) {
            if (item && item.key && !seen.has(item.key)) { seen.add(item.key); list.push(item); }
        }
        const wi = (draft && draft.workItems) || {};
        for (const [key, entry] of Object.entries(wi)) {
            if (!seen.has(key) && entry && entry.name) {
                seen.add(key);
                list.push({ key, name: entry.name, unit: entry.unit || 'No' });
            }
        }
        return list;
    }
    function renderWorkItems() {
        const container = $('work-items');
        if (!container) return;
        const q = ($('work-search')?.value || '').trim().toLowerCase();
        const list = getWorkCatalog().filter(item => !q || item.name.toLowerCase().includes(q) || item.unit.toLowerCase().includes(q));
        container.replaceChildren();
        const wi = (draft && draft.workItems) || {};
        list.forEach(item => {
            const row = document.createElement('label');
            row.className = 'man-row';
            row.textContent = `${item.name} (${item.unit})`;
            const input = document.createElement('input');
            input.type = 'number';
            input.min = '0';
            input.step = 'any';
            const existing = wi[item.key];
            const val = existing && Number(existing.qty) > 0 ? Number(existing.qty) : '';
            input.value = val;
            input.disabled = !(state?.editable && !loading);
            input.addEventListener('input', () => change(() => {
                if (!input.validity.valid) return false;
                if (!draft.workItems || typeof draft.workItems !== 'object') draft.workItems = {};
                const qty = Number(input.value || 0);
                if (qty > 0) draft.workItems[item.key] = { name: item.name, unit: item.unit, qty };
                else delete draft.workItems[item.key];
            }));
            row.append(input);
            container.append(row);
        });
    }
    function blank() { return { quantities: {}, manpower: {}, workItems: {}, remarks: '' }; }
    function message(text, error = false) { $('message').textContent = text; $('message').className = error ? 'error' : ''; }
    async function request(path, body) {
        if (path.startsWith('/report/') && locationId) path += (path.includes('?') ? '&' : '?') + 'locationId=' + encodeURIComponent(locationId);
        const response = await fetch('/api/daily-entry' + path, {
            method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'Content-Type': 'application/json', 'x-dp-link': token, 'x-dp-editor': editor },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(45000)
        });
        const result = await response.json();
        if (response.status === 401 && window.DailyWorkerAuth) window.DailyWorkerAuth.expired();
        if (!response.ok || !result.success) throw Object.assign(new Error(result.error || 'Connection failed. Please try again.'), { status: response.status });
        return result;
    }
    const pendingKey = () => 'daily-entry-pending:' + contractor.id + ':' + date + ':' + editor + (locationId ? ':' + locationId : '') + (window.DailyWorkerAuth && window.DailyWorkerAuth.user ? ':' + window.DailyWorkerAuth.user.id : '');
    function retain() {
        try { localStorage.setItem(pendingKey(), JSON.stringify({ draft, pending, edits })); }
        catch { message('Device backup unavailable. Keep this page open and retry Save.', true); }
        $('copy').hidden = !dirty && !pending;
    }
    function controls() {
        const editable = active && state?.editable && state.state !== 'final' && !loading && storageReady && !(running && pending?.final);
        formInputs().forEach(input => input.disabled = !editable);
        if ($('add-work-btn')) $('add-work-btn').disabled = !editable;
        $('final').disabled = !editable || !!running;
        $('take').hidden = !active || !state || state.state === 'final' || state.editable || state.occupied;
        $('retry').hidden = !active || (!dirty && !pending) || !!running || (!state?.editable && !pending);
        $('recover').hidden = !stagedRecovery || !editable;
        if (!storageReady) message('Google Drive storage setup is pending. This entry cannot be saved yet.', true);
        else if (state?.state === 'final') message('This date\'s entry is saved and locked. Ask an administrator to reopen it for changes.');
        else if (state?.occupied) message('Another editor is working on this contractor and date. The saved draft below is read-only.');
        else if (state && !state.editable) message('This entry is read-only. Select Start / resume entry when it becomes available.');
        else if (state?.editable) message('You are editing this date. The draft saves automatically; Final Save locks the entry.');
        if (lastError) message(lastError, true);
        $('copy').hidden = !dirty && !pending && !stagedRecovery;
    }
    function materials() {
        const q = $('search').value.toLowerCase().trim();
        const filtered = items.filter(item => (item.name + ' ' + item.code).toLowerCase().includes(q));
        const list = $('materials'); list.replaceChildren();
        filtered.slice(0, limit).forEach(item => {
            const row = document.createElement('div'); row.className = 'material';
            const label = document.createElement('label'); label.htmlFor = 'item-' + item.id;
            label.append(document.createTextNode(item.name));
            const small = document.createElement('small'); small.textContent = (item.code ? 'SAP ' + item.code + ' · ' : '') + item.unit; label.append(small);
            const input = document.createElement('input'); input.id = label.htmlFor; input.type = 'number'; input.min = '0'; input.step = 'any'; input.inputMode = 'decimal'; input.placeholder = '0'; input.value = draft.quantities[item.id] || '';
            input.addEventListener('input', () => change(() => { if (!input.validity.valid) return false; draft.quantities[item.id] = Number(input.value || 0); }));
            row.append(label, input); list.append(row);
        });
        $('count').textContent = Math.min(limit, filtered.length) + ' / ' + filtered.length;
        $('more').hidden = limit >= filtered.length;
        controls();
    }
    function render() {
        materials();
        for (const [id, keys] of [['manpower', ['leader', 'skilled', 'unskilled']], ['charges', ['tractor', 'augur', 'room']]]) {
            $(id).replaceChildren();
            keys.forEach(key => {
                const row = document.createElement('label'); row.className = 'man-row'; row.textContent = { leader: 'Team leader', skilled: 'Skilled', unskilled: 'Unskilled', tractor: 'Tractor', augur: 'Augur', room: 'Room' }[key];
                const input = document.createElement('input'); input.type = 'number'; input.min = '0'; input.step = id === 'manpower' ? '1' : '.01'; input.value = draft.manpower[key] || '';
                input.addEventListener('input', () => change(() => { if (!input.validity.valid) return false; draft.manpower[key] = Number(input.value || 0); }));
                row.append(input); $(id).append(row);
            });
        }
        $('remarks').value = draft.remarks || '';
        renderWorkItems();
        controls();
    }
    function change(update) {
        if (!state?.editable || loading || !active) return;
        if (update() === false) return;
        lastActivity = Date.now(); edits++; dirty = true; retain();
        $('save-state').textContent = 'Changes pending…';
        clearTimeout(timer); timer = setTimeout(() => save(false).catch(() => {}), 1000);
    }
    async function save(final) {
        if (running) { await running; return save(final); }
        if ((!state?.editable && !pending) || !active) throw new Error('Read-only entry');
        if (!final && !dirty && !pending) return;
        clearTimeout(timer);
        // Retry the identical request after an uncertain response; server makes it idempotent.
        const job = pending || { requestId: crypto.randomUUID(), version: state.version, epoch: state.epoch, final,
            report: JSON.parse(JSON.stringify(draft)), editCount: edits };
        pending = job; retain();
        running = (async () => {
            try {
                const result = await request('/report/' + date + '/save', job);
                state.version = result.version; state.state = result.state;
                if (result.state === 'final') state.editable = false;
                lastError = ''; pending = null; dirty = edits !== job.editCount;
                if (!dirty) { try { localStorage.removeItem(pendingKey()); } catch {} }
                else retain();
                $('save-state').textContent = result.state === 'final' ? 'Saved to Google Drive · Entry locked' : 'Draft saved to Google Drive · v' + result.version;
                $('copy').hidden = !dirty;
                return result;
            } catch (error) {
                $('save-state').textContent = 'Not confirmed — draft retained on this device';
                lastError = error.message; message(error.message, true);
                if ([409, 423, 401].includes(error.status)) { state.editable = false; }
                throw error;
            } finally { running = null; controls(); }
        })();
        controls();
        const result = await running;
        if (final && !job.final) return save(true);
        if (dirty && state.editable) { clearTimeout(timer); timer = setTimeout(() => save(false).catch(() => {}), 1000); }
        return result;
    }
    async function open(newDate) {
        loading = true; controls();
        const oldDate = date;
        try {
            if ((dirty || pending) && state?.editable) await save(false);
            if (dirty || pending) throw new Error('Save or download pending changes first. The date has not changed.');
            const next = await request('/report/' + newDate + '/claim', {});
            lastError = ''; date = newDate; state = next; draft = next.report || blank(); dirty = false; pending = null; edits = 0;
            try { stagedRecovery = JSON.parse(localStorage.getItem(pendingKey()) || 'null'); } catch { stagedRecovery = null; }
            if (stagedRecovery?.pending && stagedRecovery.pending.final && next.state === 'final') {
                pending = stagedRecovery.pending; draft = stagedRecovery.draft; dirty = true; stagedRecovery = null;
            }
            $('date').value = date;
            $('save-state').textContent = state.version ? 'Saved version ' + state.version : 'New entry';
            render();
        } catch (e) { $('date').value = oldDate; lastError = e.message; message(e.message, true); }
        finally { loading = false; controls(); }
    }
    async function poll(heartbeat = false) {
        if (!date || loading || running || !active) return;
        const wantedDate = date;
        const wantedLocation = locationId;
        try {
            const next = await request('/report/' + date + (heartbeat ? '/heartbeat' : ''), heartbeat ? {} : undefined);
            if (date !== wantedDate || locationId !== wantedLocation || loading || running) return;
            const changed = next.version !== state.version;
            state = next;
            if (!dirty && !pending && changed) { draft = next.report || blank(); render(); }
            controls();
        } catch (e) { message(e.message + ' — pending changes retained.', true); if (e.status === 401) { active = false; controls(); } }
    }
    async function start() {
        try {
            const data = await request('/bootstrap'); contractor = data.contractor; items = data.items; storageReady = data.storageReady;
            if ($('export-from')) $('export-from').value = (data.today || new Date().toISOString().slice(0, 10)).slice(0, 7) + '-01';
            if ($('export-to')) $('export-to').value = data.today || new Date().toISOString().slice(0, 10);
            today = data.today;
            $('contractor').textContent = contractor.name + (contractor.feeder ? ' · ' + contractor.feeder : '');
            active = true;
            if ($('location')) {
                renderLocations(data.locations || []);
                $('workspace').hidden = true; $('date').disabled = true; controls();
                $('date').value = today;
                message('Add or select a work location before entering progress for this date.');
            } else { $('workspace').hidden = false; $('date').disabled = false; await open(data.today); }
            setInterval(() => { if (!document.hidden) poll(false); }, 30000);
            setInterval(() => { if (!document.hidden && Date.now() - lastActivity < 30000) poll(true); }, 30000);
            setInterval(() => { if (dirty && state?.editable && !running) save(false).catch(() => {}); }, 15000);
        } catch (e) { message(e.message, true); }
    }
    function renderLocations(locations) {
        $('location').replaceChildren();
        const empty = document.createElement('option'); empty.value = ''; empty.textContent = 'Choose work location…'; $('location').append(empty);
        for (const location of locations) {
            const option = document.createElement('option'); option.value = location.id; option.textContent = location.name; $('location').append(option);
        }
        $('location').value = locationId;
    }
    async function selectLocation(id) {
        if (dirty || pending || running || loading) { $('location').value = locationId; return message('Save or download the pending entry first.', true); }
        const wantedDate = $('date').value || today;
        locationId = id; date = ''; state = null; draft = blank();
        $('date').disabled = !id; $('workspace').hidden = !id;
        if (id) await open(wantedDate);
        else message('Select a work location.');
    }
    if ($('location')) {
        $('location').addEventListener('change', event => selectLocation(event.target.value));
        $('location-add').onclick = async () => {
            try {
                if (dirty || pending || running || loading) throw new Error('Save the pending entry first.');
                const saved = await request('/locations', { name: $('location-name').value });
                const list = await request('/locations');
                renderLocations(list.locations); $('location').value = saved.location.id; $('location-name').value = '';
                await selectLocation(saved.location.id);
            } catch (error) { message(error.message, true); }
        };
    }
    if ($('export-excel')) $('export-excel').onclick = async () => {
        if (!contractor || !locationId) return message('Select a work location first.', true);
        if (dirty || pending || running) return message('Save the pending entry before downloading Excel.', true);
        const location = $('location')?.selectedOptions?.[0]?.textContent || contractor.feeder || '';
        await window.DailyProgressModule.downloadSharedExcel({
            contractor, locationId, locationName: location, feederName: location,
            from: $('export-from').value, to: $('export-to').value, items,
            fetch: (url, options) => fetch(url.replace('/api/daily-progress/export-data', '/api/daily-entry/export-data').replace('/api/daily-progress/template', '/api/daily-entry/template'), { ...options, credentials: 'same-origin', headers: { 'x-dp-link': token, 'x-dp-editor': editor } }),
            showToast: (text, type) => message(text, type === 'Alert'),
            onBusy: value => { $('export-excel').disabled = value; }
        });
    };
    $('date').addEventListener('change', event => { if (event.target.value) open(event.target.value); });
    $('remarks').addEventListener('input', () => change(() => { draft.remarks = $('remarks').value; }));
    $('search').addEventListener('input', () => { limit = 80; materials(); });
    if ($('work-search')) $('work-search').addEventListener('input', () => renderWorkItems());
    if ($('add-work-btn')) $('add-work-btn').onclick = () => {
        if (!(state?.editable && !loading)) return;
        const name = (prompt('New work item name (e.g. Earthing Pit, Stay Tightening):') || '').trim();
        if (!name) return;
        const unit = (prompt('Unit (e.g. No, Pole, Span, M, KM, Location):', 'No') || 'No').trim() || 'No';
        const key = 'custom_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) + '_' + unit.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 12);
        const existing = getCustomWorkCatalog();
        if (!existing.some(i => i.key === key)) {
            existing.push({ key, name, unit });
            try { localStorage.setItem('dp_custom_work_catalog', JSON.stringify(existing)); } catch {}
        }
        renderWorkItems();
    };
    $('more').onclick = () => { limit += 80; materials(); };
    $('take').onclick = async () => {
        lastActivity = Date.now();
        if (!(dirty || pending)) return open(date);
        try {
            const next = await request('/report/' + date + '/claim', {});
            if (!next.editable) throw new Error('This entry is locked or reserved by another editor. You can download your pending draft.');
            if (next.version !== state.version) throw new Error('A newer saved draft is available. Download your pending entry and reload the report. No data was overwritten.');
            state = next; pending = null; lastError = ''; retain(); controls();
            await save(false);
        } catch (e) { lastError = e.message; controls(); }
    };
    $('retry').onclick = () => save(false).catch(() => {});
    $('final').onclick = async () => {
        if (![...formInputs()].every(input => input.reportValidity())) return;
        if (!confirm('Final Save will lock this date\'s entry. Save now?')) return;
        try { await save(true); } catch {}
    };
    $('recover').onclick = () => {
        if (!stagedRecovery || !state?.editable) return;
        draft = stagedRecovery.draft; dirty = true; edits++; pending = null; stagedRecovery = null;
        retain(); render(); save(false).catch(() => {});
    };
    $('copy').onclick = () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify({ contractorId: contractor.id, date, locationId, ...(stagedRecovery?.draft || draft) }, null, 2)], { type: 'application/json' }));
        const a = document.createElement('a'); a.href = url; a.download = 'pending-daily-progress-' + date + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    window.addEventListener('beforeunload', event => { if (dirty || pending) { event.preventDefault(); event.returnValue = ''; } });
    // A duplicated tab inherits sessionStorage. Web Locks prevents two tabs sharing one editor identity.
    function beginEntry() {
    if (navigator.locks) navigator.locks.request('daily-entry:' + token, { ifAvailable: true }, async lock => {
        if (!lock) { message('This entry link is open in another tab of this browser. Use that tab.', true); return; }
        await start(); await new Promise(() => {});
    });
    else { editor = crypto.randomUUID() + crypto.randomUUID(); start(); }
    }
    if (window.DailyWorkerAuth) window.DailyWorkerAuth.ready.then(beginEntry);
    else beginEntry();
})();
