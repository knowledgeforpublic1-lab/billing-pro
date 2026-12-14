
/**
 * Normalizes input buffer to a valid binary ZIP / Excel buffer.
 * Automatically handles legacy comma-delimited byte strings from Apps Script ("80,75,3,4...").
 */
function normalizeToBinaryBuffer(input) {
    if (!input) return input;
    let buf;
    if (input instanceof ArrayBuffer) {
        buf = new Uint8Array(input);
    } else if (input instanceof Uint8Array) {
        buf = input;
    } else if (typeof input === 'string') {
        const enc = new TextEncoder();
        buf = enc.encode(input);
    } else {
        return input;
    }

    // Check if it starts with '80,75,3,4'
    let headerStr = '';
    const checkLen = Math.min(buf.length, 60);
    for (let i = 0; i < checkLen; i++) headerStr += String.fromCharCode(buf[i]);

    if (/^80\s*,\s*75\s*,\s*3\s*,\s*4/.test(headerStr)) {
        let fullStr = '';
        try {
            const dec = new TextDecoder('utf-8');
            fullStr = dec.decode(buf);
        } catch(e) {
            for (let i = 0; i < buf.length; i++) fullStr += String.fromCharCode(buf[i]);
        }
        const parts = fullStr.split(',');
        const u8 = new Uint8Array(parts.length);
        for (let i = 0; i < parts.length; i++) {
            let n = parseInt(parts[i], 10);
            if (isNaN(n)) continue;
            if (n < 0) n = 256 + n;
            u8[i] = n;
        }
        return u8.buffer;
    }

    if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength) {
        return buf.buffer;
    }
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

/**
 * @file Cloud Sync & Local Storage Module
 * @description Handles all data persistence: localStorage save/load, MongoDB cloud sync,
 * conflict resolution, retry logic, heartbeat sync, and tab-close flush.
 * 
 * Key functions:
 * - saveToStorage(): Saves Vue state to localStorage + schedules cloud sync
 * - loadFromStorage(): Loads from MongoDB or localStorage (server-wins logic)
 * - syncToMongoNow(): Pushes current state to MongoDB via POST
 * - flushPendingSync(): Fire-and-forget sync on tab close (keepalive fetch)
 * - _scheduleSyncRetry(): Auto-retry with exponential backoff (3s→30s, max 5)
 * - Heartbeat: 15s interval checks for unsynced changes
 *
 * @module SyncModule
 * @since v2.0
 */

window.SyncModule = {
    async loadSavedBillsList() {
        this.isLoadingBills = true;
        try {
            const res = await fetch('/api/bills', {
                headers: (() => { const h = {}; try { const k = localStorage.getItem('billing_api_key'); if (k) h['x-api-key'] = k; } catch(e){} return h; })()
            });
            if (res.ok) {
                const data = await res.json();
                if (data && data.success && Array.isArray(data.bills)) {
                    if (data.provider) this.cloudProvider = data.provider;
                    this.savedBillsList = data.bills;
                }
            }
        } catch(e) {
            console.error('Failed to load bills list', e);
        } finally {
            this.isLoadingBills = false;
        }
    },
    async deleteBillFromCloud(dataId) {
        const wasLoading = this._isLoading;
        const deletingActive = dataId === this.activeBillId;
        if (deletingActive) this._isLoading = true;
        try {
            // Finish any already-started save before deleting, so it cannot
            // recreate the document after the delete response.
            if (deletingActive && this._cloudSyncPromise) await this._cloudSyncPromise.catch(() => {});
            const headers = { 'Content-Type': 'application/json' };
            try { const k = localStorage.getItem('billing_api_key'); if (k) headers['x-api-key'] = k; } catch(e) {}
            const res = await fetch('/api/billing/delete', {
                method: 'POST',
                headers,
                body: JSON.stringify({ dataId })
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                if (res.status === 403 && /Admin verification required/i.test(data.error || '') && typeof this.openAdminModal === 'function') {
                    this.isAdminElevated = false;
                    this.openAdminModal(() => this.deleteBill({ dataId }));
                }
                throw new Error(data.error || 'Delete failed');
            }
            try { localStorage.removeItem('lk_billing_state_' + dataId); } catch(e) {}
            return true;
        } catch(e) {
            this.showToast('Delete failed: ' + e.message, '⚠️');
            return false;
        } finally {
            if (deletingActive) this._isLoading = wasLoading;
        }
    },
    openSavedBillsManager(tab) {
        this.savedBillsSearchQuery = '';
        this.savedBillsModalTab = tab || 'database'; // Open MongoDB Database bills by default
        this.showSavedBillsModal = true;
        if (this.savedBillsModalTab === 'drive') {
            this.fetchGoogleDriveFiles();
        } else {
            this.loadSavedBillsList();
        }
    },
    switchSavedBillsTab(tab) {
        this.savedBillsModalTab = tab;
        if (tab === 'drive') {
            if (!this.gdriveFilesList || this.gdriveFilesList.length === 0) {
                this.fetchGoogleDriveFiles();
            }
        } else {
            this.loadSavedBillsList();
        }
    },
    async fetchGoogleDriveFiles() {
        this.isLoadingDriveFiles = true;
        this.gdriveFilesError = '';
        try {
            const webhookUrl = typeof this.getEffectiveDriveWebhookUrl === 'function' ? this.getEffectiveDriveWebhookUrl() : '';
            let files = null;
            let rootFolderUrl = '';

            // Attempt 1: Server proxy (/api/gdrive-files)
            try {
                const headers = {};
                try { const k = localStorage.getItem('billing_api_key'); if (k) headers['x-api-key'] = k; } catch(e) {}
                const res = await fetch('/api/gdrive-files?url=' + encodeURIComponent(webhookUrl), { headers });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.success && Array.isArray(data.files)) {
                    files = data.files;
                    rootFolderUrl = data.rootFolderUrl || '';
                }
            } catch(e) {}

            // Attempt 2: Direct call to Google Apps Script Web App (CORS supported)
            if (!files && webhookUrl) {
                try {
                    const directUrl = webhookUrl + (webhookUrl.includes('?') ? '&' : '?') + 'action=list';
                    const directRes = await fetch(directUrl);
                    const directData = await directRes.json().catch(() => ({}));
                    if (directData && directData.ok && Array.isArray(directData.files)) {
                        files = directData.files;
                        rootFolderUrl = directData.rootFolderUrl || '';
                    }
                } catch(e) {}
            }

            if (files && files.length >= 0) {
                this.gdriveFilesList = files;
                this.gdriveRootFolderUrl = rootFolderUrl;
            } else {
                this.gdriveFilesError = 'Unable to connect to Google Drive. Check your connection and webhook settings.';
            }
        } catch(err) {
            this.gdriveFilesError = 'Connection error: ' + (err.message || 'Unable to connect to Drive.');
        } finally {
            this.isLoadingDriveFiles = false;
        }
    },
    async openBillFromGoogleDrive(file) {
        if (!file || !file.id) return;
        this.openingDriveFileId = file.id;
        this.showToast(`Downloading [${file.name}] from Google Drive... ⏳`, '☁️');
        try {
            const webhookUrl = typeof this.getEffectiveDriveWebhookUrl === 'function' ? this.getEffectiveDriveWebhookUrl() : '';
            let fileData = null;

            // Attempt 1: Server proxy (/api/gdrive-file)
            try {
                const headers = {};
                try { const k = localStorage.getItem('billing_api_key'); if (k) headers['x-api-key'] = k; } catch(e) {}
                const res = await fetch(`/api/gdrive-file?url=${encodeURIComponent(webhookUrl)}&fileId=${encodeURIComponent(file.id)}`, { headers });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.success && data.fileData) {
                    fileData = data.fileData;
                }
            } catch(e) {}

            // Attempt 2: Direct call to Google Apps Script Web App
            if (!fileData && webhookUrl) {
                try {
                    const directUrl = webhookUrl + (webhookUrl.includes('?') ? '&' : '?') + `action=getFile&fileId=${encodeURIComponent(file.id)}`;
                    const directRes = await fetch(directUrl);
                    const directData = await directRes.json().catch(() => ({}));
                    if (directData && directData.ok && directData.fileData) {
                        fileData = directData.fileData;
                    }
                } catch(e) {}
            }

            if (!fileData) {
                throw new Error('Unable to download the Drive file. Check file permissions and your connection.');
            }

            // Convert base64 to binary buffer
            const binary = window.atob(fileData);
            const len = binary.length;
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            const normalizedBuffer = typeof normalizeToBinaryBuffer === 'function' ? normalizeToBinaryBuffer(bytes.buffer) : bytes.buffer;
            await this.parseAndLoadBillWorkbook(normalizedBuffer, file.name);
        } catch(err) {
            console.error('Failed to open bill from Google Drive:', err);
            this.showToast('Drive file open fail: ' + (err.message || err), '❌');
            alert('Unable to open the Drive file:\n' + (err.message || err));
        } finally {
            this.openingDriveFileId = null;
        }
    },
    triggerLocalBillFileBrowse() {
        const input = document.getElementById('billFileInput');
        if (input) {
            input.value = '';
            input.click();
        }
    },
    async handleBillFileSelect(event) {
        const file = event && event.target && event.target.files && event.target.files[0];
        if (!file) return;
        this.showToast(`Loading [${file.name}]... ⏳`, '📂');
        try {
            const reader = new FileReader();
            reader.onload = async (e) => {
                try {
                    const buffer = e.target.result;
                    await this.parseAndLoadBillWorkbook(buffer, file.name);
                    if (window.BillingStorageTransport && this.activeBillId) {
                        const billId = this.activeBillId;
                        const sourceAsset = await window.BillingStorageTransport.archiveFile(file, 'bill', billId);
                        if (sourceAsset && this.activeBillId === billId) {
                            this.projectMeta = { ...(this.projectMeta || {}), sourceWorkbook: sourceAsset };
                            this.saveToStorage();
                        }
                    }
                } catch(err) {
                    console.error('File parsing error:', err);
                    this.showToast('File parse error: ' + (err.message || err), '❌');
                    alert('Unable to read the Excel file: ' + (err.message || err));
                }
            };
            reader.onerror = () => {
                this.showToast('File read error', '❌');
            };
            reader.readAsArrayBuffer(file);
        } catch(err) {
            this.showToast('File read fail: ' + (err.message || err), '❌');
        }
    },
    async parseAndLoadBillWorkbook(buffer, fileName) {
        if (typeof normalizeToBinaryBuffer === 'function') {
            buffer = normalizeToBinaryBuffer(buffer);
        }
        this.isParsingBillFile = true;
        try {
            if (!window.ExcelJS) {
                throw new Error('The Excel library did not load. Refresh the page.');
            }
            const workbook = new window.ExcelJS.Workbook();
            await workbook.xlsx.load(buffer);

            const invSheet = workbook.getWorksheet('Tax Invoice');
            if (!invSheet) {
                throw new Error('This Excel file has no Tax Invoice sheet. Select an invoice exported by Billing Pro.');
            }

            // Parse Project Name from Row 2
            const r2 = String(invSheet.getCell('A2').value || '');
            const pMatch = r2.match(/Project\s*Name\s*:\s*(.*)/i);
            if (pMatch && pMatch[1]) {
                if (!this.projectMeta) this.projectMeta = {};
                this.projectMeta.projectName = pMatch[1].trim();
            }

            // Parse Client Details
            const r3 = String(invSheet.getCell('A3').value || '');
            const cMatch = r3.match(/To\s*:-\s*(.*)/i);
            if (cMatch && cMatch[1]) this.invoiceData.clientName = cMatch[1].trim();
            this.invoiceData.clientAddress = String(invSheet.getCell('A4').value || '').trim();
            const r5 = String(invSheet.getCell('A5').value || '');
            const gMatch = r5.match(/GSTIN\s*:\s*(.*)/i);
            if (gMatch && gMatch[1]) this.invoiceData.clientGstin = gMatch[1].trim();

            // Parse Contractor Name
            const r6 = String(invSheet.getCell('A6').value || '');
            const contMatch = r6.match(/Name\s*of\s*Contractor\s*:-\s*(.*)/i);
            let extractedContractor = contMatch && contMatch[1] ? contMatch[1].trim() : String(invSheet.getCell('D7').value || '').trim();
            if (extractedContractor) {
                this.invoiceData.contractorName = extractedContractor;
                if (!this.projectMeta) this.projectMeta = {};
                this.projectMeta.contractorName = extractedContractor;

                // Try to match firm in contractorsList
                const firmClean = extractedContractor.replace(/^M\/[sS]\.?\s*/i, '').trim().toLowerCase();
                const matchedFirm = (this.contractorsList || []).find(c => (c.name || '').toLowerCase().includes(firmClean) || firmClean.includes((c.name || '').toLowerCase()));
                if (matchedFirm) {
                    this.selectedContractorId = matchedFirm.id;
                }
            }

            // Invoice No & RA No
            const invNo = String(invSheet.getCell('B7').value || '').trim();
            if (invNo) {
                this.invoiceData.invoiceNo = invNo;
                if (!this.projectMeta) this.projectMeta = {};
                this.projectMeta.billNo = invNo;

                const raMatch = invNo.match(/(?:RA|BILL)[\s\/\-_]*(\d+[A-Za-z0-9\-_]*)/i);
                if (raMatch && raMatch[1]) {
                    this.projectMeta.raNo = raMatch[1];
                    this.invoiceData.raNo = raMatch[1];
                }
            }

            // Work Order No & Date & Contractor GSTIN
            const r8 = String(invSheet.getCell('B8').value || '').trim();
            const woMatch = r8.match(/^(.*?)(?:\s+Dt\s*:\s*(.*))?$/i);
            if (woMatch) {
                this.invoiceData.workOrderNo = (woMatch[1] || '').trim();
                if (woMatch[2]) {
                    const rawWo = woMatch[2].trim();
                    this.invoiceData.workOrderDate = typeof this.normalizeDateToYYYYMMDD === 'function'
                        ? this.normalizeDateToYYYYMMDD(rawWo)
                        : (typeof normalizeDateToYYYYMMDD === 'function' ? normalizeDateToYYYYMMDD(rawWo) : rawWo);
                }
            }
            this.invoiceData.contractorGstin = String(invSheet.getCell('D8').value || '').trim();

            // Invoice Date & PAN (normalize to YYYY-MM-DD for HTML input)
            const rawInvDate = invSheet.getCell('B9').value;
            this.invoiceData.invoiceDate = typeof this.normalizeDateToYYYYMMDD === 'function'
                ? this.normalizeDateToYYYYMMDD(rawInvDate)
                : (typeof normalizeDateToYYYYMMDD === 'function' ? normalizeDateToYYYYMMDD(rawInvDate) : String(rawInvDate || '').trim());
            this.invoiceData.contractorPan = String(invSheet.getCell('D9').value || '').trim();

            // Division & Location
            this.invoiceData.divisionName = String(invSheet.getCell('B10').value || '').trim();
            this.invoiceData.locationName = String(invSheet.getCell('D10').value || '').trim();

            // Sub-Division & Feeder
            this.invoiceData.subDivName = String(invSheet.getCell('B11').value || '').trim();
            this.invoiceData.feederName = String(invSheet.getCell('D11').value || '').trim();

            // Items starting from Row 13
            const newItems = [];
            let rowIdx = 13;
            while (rowIdx <= invSheet.rowCount) {
                const row = invSheet.getRow(rowIdx);
                const srVal = row.getCell(1).value;
                const descVal = String(row.getCell(2).value || '').trim();
                const col4Val = String(row.getCell(4).value || '').trim();

                if (col4Val === 'Total Erection Amount' || descVal.includes('Name of Account') || srVal === 'Name of Account:') {
                    break;
                }

                if (descVal) {
                    const sr = String(srVal || (newItems.length + 1)).trim();
                    const unit = String(row.getCell(3).value || 'Nos').trim();
                    const qCell = row.getCell(4).value;
                    const qty = typeof qCell === 'object' && qCell !== null ? (qCell.result || 0) : Number(qCell || 0);
                    const aCell = row.getCell(5).value;
                    const amount = typeof aCell === 'object' && aCell !== null ? (aCell.result || 0) : Number(aCell || 0);

                    let actKey = '';
                    const actMatch = descVal.match(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:/i);
                    if (actMatch) actKey = actMatch[1];

                    newItems.push({
                        srNo: sr,
                        actKey: actKey,
                        desc: descVal,
                        unit: unit,
                        qty: isNaN(qty) ? 1 : qty,
                        amount: isNaN(amount) ? 0 : amount,
                        manual: !actKey
                    });
                }
                rowIdx++;
            }

            if (newItems.length > 0) {
                this.invoiceData.items = newItems;
            }

            // Parse Bank details & GST
            while (rowIdx <= invSheet.rowCount) {
                const row = invSheet.getRow(rowIdx);
                const c1 = String(row.getCell(1).value || '').trim();
                const c2 = String(row.getCell(2).value || '').trim();
                const c4 = String(row.getCell(4).value || '').trim();

                if (c1.includes('Name of Account') || c1.includes('Account:')) {
                    this.invoiceData.bankAccountName = c2;
                } else if (c1.includes('Bank A/C')) {
                    this.invoiceData.bankAccountNo = c2;
                } else if (c1.includes('Bank IFSC')) {
                    this.invoiceData.bankIfsc = c2;
                } else if (c1.includes('Bank Name')) {
                    this.invoiceData.bankName = c2;
                }

                if (c4.includes('CGST')) {
                    this.invoiceData.gstType = 'CGST_SGST';
                } else if (c4.includes('IGST')) {
                    this.invoiceData.gstType = 'IGST';
                }
                rowIdx++;
            }

            // Parse Activity Sheets if present
            workbook.worksheets.forEach(ws => {
                const m = ws.name.match(/^Act\s+([A-Za-z0-9]+)$/i);
                if (m && m[1]) {
                    const actKey = m[1];
                    const r6 = ws.getRow(6);
                    let numLocs = 0;
                    let c = 4;
                    while (c <= ws.columnCount) {
                        const headerVal = String(r6.getCell(c).value || '').trim();
                        if (headerVal === 'Rate' || headerVal.includes('100%') || !headerVal) break;
                        numLocs++;
                        c++;
                    }

                    if (numLocs > 0) {
                        let matRow = 7;
                        const matQtys = [];
                        while (matRow <= ws.rowCount) {
                            const row = ws.getRow(matRow);
                            const descVal = String(row.getCell(2).value || '').trim();
                            if (!descVal || descVal === 'Total' || descVal.toUpperCase().includes('TOTAL')) break;

                            const rowQtys = [];
                            for (let locIdx = 0; locIdx < numLocs; locIdx++) {
                                const val = row.getCell(4 + locIdx).value;
                                const q = (val === '' || val === null || val === undefined) ? '' : Number(val);
                                rowQtys.push(isNaN(q) ? '' : q);
                            }
                            matQtys.push(rowQtys);
                            matRow++;
                        }

                        if (matQtys.length > 0) {
                            const transposed = [];
                            for (let locIdx = 0; locIdx < numLocs; locIdx++) {
                                const locArr = [];
                                for (let matIdx = 0; matIdx < matQtys.length; matIdx++) {
                                    locArr.push(matQtys[matIdx][locIdx] !== undefined ? matQtys[matIdx][locIdx] : '');
                                }
                                transposed.push(locArr);
                            }
                            if (!this.activityQuantities) this.activityQuantities = {};
                            this.activityQuantities[actKey] = transposed;
                        }
                    }
                }
            });

            // Set up Bill ID in Database & LocalStorage
            const cleanBillNo = (this.projectMeta.billNo || 'imported_bill').replace(/[\/\\:*?"<>|\s]/g, '_');
            const dataId = 'bill-' + cleanBillNo;
            this.activeBillId = dataId;
            try { localStorage.setItem('lk_billing_active_bill_id', dataId); } catch(e) {}

            this.saveToStorage();
            if (typeof this.saveBillStateToMongo === 'function') {
                await this.saveBillStateToMongo(dataId, {
                    billNo: this.projectMeta.billNo || '',
                    raNo: this.projectMeta.raNo || '',
                    billDate: this.invoiceData.invoiceDate || '',
                    contractorName: this.projectMeta.contractorName || '',
                    projectName: this.projectMeta.projectName || ''
                });
            }

            // Reset sync state for new bill and switch to Tax Invoice view
            this.cloudRev = 0;
            this.lastSentHash = '';
            if (typeof this.syncToMongoNow === 'function') {
                try { await this.syncToMongoNow({ manual: true, force: true }); } catch(e) { console.warn(e); }
            }
            this.currentView = 'taxInvoice';
            this.showSavedBillsModal = false;
            this.showToast(`Invoice [${this.projectMeta.billNo || fileName}] successfully opened! 🎉`, '✅');
        } finally {
            this.isParsingBillFile = false;
        }
    },
    async openNewBillModal() {
        const now = new Date();
        const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
        if (!this.newBillForm) this.newBillForm = {};
        Object.assign(this.newBillForm, {
            billNo: '',
            raNo: '',
            billDate: today,
            projectName: (this.projectMeta && this.projectMeta.projectName) || 'RDSS T-10 GADCHIROLI',
            selectedContractorId: this.selectedContractorId || this.newBillForm.selectedContractorId || 'ranjeet_singh_lodhi',
            selectedCompanyId: this.selectedCompanyId || this.newBillForm.selectedCompanyId || 'ashoka_buildcon'
        });
        this.showNewBillModal = true;
    },
    async startNewBlankBill() {
        if (this._isStartingNewBill) return;
        this._isStartingNewBill = true;
        try {
            this.showToast('Saving current bill before starting new...', '⏳');
            try {
                if (await this.syncToMongoNow({ manual: true }) === false) {
                    this.showToast('Cloud saving is pending. Complete the save before creating a new bill. Mapping and entries are retained.', '⚠️');
                    return false;
                }
            } catch(e) { this.showToast('Unable to save the current bill: ' + e.message, '⚠️'); return false; }

            if (window.BillingSharedMappingDefaults && typeof this.loadContractorMapping === 'function') await this.loadContractorMapping(this.contractorMappingId());
            if (typeof this.resetAllManualDataKeepMapping === 'function') {
                this.resetAllManualDataKeepMapping();
            } else {
                this.activityQuantities = {};
                if (this.invoiceData) this.invoiceData.items = [];
            }
            this.selectedContractorId = '';
            this.contractorDropdownSearch = '';
            this.reconContractorDropdownOpen = false;
            this.contractorDropdownOpen = false;

            const today = new Date().toISOString().slice(0, 10);
            if (!this.projectMeta) this.projectMeta = {};
            this.projectMeta.billNo = '';
            this.projectMeta.raNo = '';
            this.projectMeta.billDate = today;
            this.projectMeta.contractorName = '';
            this.projectMeta.workOrderNo = '';
            if (!this.projectMeta.projectName) this.projectMeta.projectName = 'RDSS T-10 GADCHIROLI';

            if (!this.invoiceData) this.invoiceData = {};
            this.invoiceData.invoiceNo = '';
            this.invoiceData.raNo = '';
            this.invoiceData.invoiceDate = today;
            this.invoiceData.contractorName = '';
            this.invoiceData.workOrderNo = '';
            this.invoiceData.workOrderDate = '';
            this.invoiceData.contractorPan = '';
            this.invoiceData.contractorGstin = '';
            this.invoiceData.bankAccountName = '';
            this.invoiceData.bankAccountNo = '';
            this.invoiceData.bankIfsc = '';
            this.invoiceData.bankName = '';
            this.invoiceData.divisionName = '';
            this.invoiceData.subDivName = '';
            this.invoiceData.feederName = '';
            this.invoiceData.locationName = '';
            this.invoiceData.items = [];
            this.invoiceData.basicTotal = 0;
            this.invoiceData.gstTotal = 0;
            this.invoiceData.grandTotal = 0;
            this.invoiceData.words = '';

            const newBillId = 'bill_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
            this.activeBillId = newBillId;
            this.cloudRev = 0;
            this.lastSentHash = '';
            try { localStorage.setItem('lk_billing_active_bill_id', newBillId); } catch(e) {}

            this.saveToStorage();
            try { await this.syncToMongoNow({ manual: true }); } catch(e) { console.warn(e); }

            this.showNewBillModal = false;
            this.showSavedBillsModal = false;
        } finally {
            this._isStartingNewBill = false;
        }
    },
    updateBillNo(val) {
        const clean = String(val || '').trim();
        if (!this.projectMeta) this.projectMeta = {};
        this.projectMeta.billNo = clean;
        if (!this.invoiceData) this.invoiceData = {};
        this.invoiceData.invoiceNo = clean;
        this.saveToStorage();
        if (this._billSyncDebounce) clearTimeout(this._billSyncDebounce);
        this._billSyncDebounce = setTimeout(() => {
            try { this.syncToMongoNow({ manual: false }); } catch(e) {}
        }, 1500);
    },
    updateRaNo(val) {
        const clean = String(val || '').trim();
        if (!this.projectMeta) this.projectMeta = {};
        this.projectMeta.raNo = clean;
        if (!this.invoiceData) this.invoiceData = {};
        this.invoiceData.raNo = clean;

        // Auto-sync bill number suffix with RA number so header and invoice never mismatch!
        const curBill = (this.projectMeta && this.projectMeta.billNo) || (this.invoiceData && this.invoiceData.invoiceNo) || '';
        if (clean && curBill) {
            if (/^(?:RSL\/RA\/)\d+$/i.test(curBill.trim())) {
                const updated = 'RSL/RA/' + clean;
                this.projectMeta.billNo = updated;
                this.invoiceData.invoiceNo = updated;
            } else if (/^(?:RA[\/\\-_])\d+$/i.test(curBill.trim())) {
                const updated = 'RA-' + clean;
                this.projectMeta.billNo = updated;
                this.invoiceData.invoiceNo = updated;
            }
        }
        this.saveToStorage();
        if (this._raSyncDebounce) clearTimeout(this._raSyncDebounce);
        this._raSyncDebounce = setTimeout(() => {
            try { this.syncToMongoNow({ manual: false }); } catch(e) {}
        }, 1500);
    },
    onNewBillRaNoInput() {
        if (!this.newBillForm) return;
        const ra = (this.newBillForm.raNo || '').trim();
        if (ra) {
            const cur = this.newBillForm.billNo || '';
            if (!cur || /^(?:RSL\/RA\/|RA[\-_])\d+$/i.test(cur.trim())) {
                const activeBillNo = (this.projectMeta && this.projectMeta.billNo) || (this.invoiceData && this.invoiceData.invoiceNo) || '';
                const prefix = (/^RSL\/RA\//i.test(cur) || (!cur && /^RSL\/RA\//i.test(activeBillNo))) ? 'RSL/RA/' : 'RA-';
                this.newBillForm.billNo = prefix + ra;
            }
        }
    },
    resetAllManualDataKeepMapping(options = {}) {
        const resetLocations = options.resetLocations === true;

        // A newly created bill starts with a clean location context. Keep the
        // existing labels when the user only chooses "Blank All Quantities".
        if (resetLocations) {
            this.locations = [{ name: 'Location 1' }];
            this.activityLocations = {};
            this.poleScheduleLocations = {};
        }
        // Pole Schedule quantities are bill data just like Activity quantities.
        this.poleScheduleQuantities = {};
        this.poleScheduleConcretingSettings = {};

        // 1. Reset all Activity Quantities across ALL activities to blank
        this.activityQuantities = {};
        if (this.activities && typeof this.activities === 'object') {
            Object.keys(this.activities).forEach(actKey => {
                const act = this.activities[actKey];
                if (!act) return;

                // Remove any dynamically added extra items (isExtra: true)
                if (Array.isArray(act.materials)) {
                    for (let i = act.materials.length - 1; i >= 0; i--) {
                        if (act.materials[i] && act.materials[i].isExtra) {
                            act.materials.splice(i, 1);
                        }
                    }

                    // Reset manual reco overrides on sapItems, but KEEP all mapping details
                    act.materials.forEach(m => {
                        if (Array.isArray(m.sapItems)) {
                            m.sapItems.forEach(s => {
                                if (s.isManual) {
                                    s.isManual = false;
                                    delete s.manualQty;
                                }
                            });
                        }
                    });

                    // Build clean blank quantity matrix for all locations
                    const numLocs = (typeof this.getActLocations === 'function') ? this.getActLocations(actKey).length : 1;
                    const matCount = act.materials.length;
                    this.activityQuantities[actKey] = Array.from({ length: numLocs }, () => new Array(matCount).fill(''));
                }
            });
        }

        // 1b. Reset Master Abstract sheet quantities
        if (Array.isArray(this.masterAbstractList)) {
            this.masterAbstractList.forEach(item => {
                item.qty = '';
            });
        }

        // 2. Reset Nut Bolt Calculator inputs
        if (Array.isArray(this.nutBoltData)) {
            this.nutBoltData.forEach(item => {
                item.qty = '';
            });
        }

        // 3. Reset Concreting Calculator inputs
        this.selectedAugerSize = 22;
        if (Array.isArray(this.concretePoleData)) this.concretePoleData.forEach(item => { item.poles = ''; });
        if (Array.isArray(this.concreteMuffingData)) this.concreteMuffingData.forEach(item => { item.qty = ''; });

        // 4. Reset Tax Invoice data
        if (!this.invoiceData) this.invoiceData = {};
        this.invoiceData.items = [];
        this.invoiceData.basicTotal = 0;
        this.invoiceData.gstTotal = 0;
        this.invoiceData.grandTotal = 0;
        this.invoiceData.words = '';
        this.invoiceData.excludedActKeys = [];
        if (resetLocations) {
            this.invoiceData.locationName = '';
            this.invoiceData.feederName = '';
        }

        // 5. Reset filters & UI states
        this.searchQuery = '';
        this.selectedLocationIdx = 'ALL';
        this.mappingSearchQuery = '';
        this.mappingActivityFilter = 'ALL';
        this.poleScheduleSearchQuery = '';
        this.poleScheduleFilterQty = 'ALL';
        this.poleScheduleFilterSap = 'ALL';
        this.poleScheduleFilterUnit = 'ALL';
        this.poleScheduleColumnFilters = {};
        this.poleScheduleActiveFilterCol = null;
        this.recoSearchQuery = '';
        this.activeRecoCell = null;
        this.activeRecoCellFormula = '';
        this.recoRevision = (this.recoRevision || 0) + 1;
        this.isFinalized = false;

        // 6. Reset history stack
        this.historyStack = [];
        this.historyIndex = -1;
    },
    resetCurrentBillQuantities() {
        if (!confirm('Clear all quantities and manual entries in the current bill?\n\nThe SAP Mapping Master will be preserved.')) {
            return;
        }
        this.resetAllManualDataKeepMapping();
        this.saveToStorage();
        if (typeof this.syncToMongoNow === 'function') {
            this.syncToMongoNow({ manual: true });
        }
        this.showToast('All quantities in the current bill were cleared. Mapping is preserved. ✅', '🧹');
    },
    async createNewBill() {
        if (this._isStartingNewBill) return;
        this._isStartingNewBill = true;
        try {
            return await this._createNewBill();
        } finally {
            this._isStartingNewBill = false;
        }
    },
    async _createNewBill() {
        const form = this.newBillForm;
        if (!form.raNo || !form.raNo.trim()) {
            this.showToast('Please enter an RA Number', '⚠️');
            return;
        }
        if (!form.billNo || !form.billNo.trim()) {
            this.showToast('Please enter a Bill Number', '⚠️');
            return;
        }
        const cleanBillNo = form.billNo.trim();
        const cleanRaNo = (form.raNo || '').trim();
        const newBillId = 'bill_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);

        this.showToast('Saving current bill before creating new...', '⏳');
        try {
            // The normal sync path skips an unchanged, acknowledged bill.
            // Unsaved edits must still be confirmed before resetting anything.
            if (await this.syncToMongoNow({ manual: true }) === false) {
                this.showToast('Cloud saving is pending. Complete the save before creating a new bill. Mapping and entries are retained.', '⚠️');
                return false;
            }
        } catch(e) { this.showToast('Unable to save the current bill: ' + e.message, '⚠️'); return false; }

        // Reset all manual values (quantities, extra items, calculator, invoice) while keeping all SAP mappings intact
        if (window.BillingSharedMappingDefaults && typeof this.loadContractorMapping === 'function') await this.loadContractorMapping(this.contractorMappingId());
        this.resetAllManualDataKeepMapping({ resetLocations: true });

        if (!this.projectMeta) this.projectMeta = {};
        // Remove prior bill's contractor/work-order metadata before applying
        // the selected profile; otherwise blank fields in a profile inherit it.
        this.projectMeta.contractorName = '';
        this.projectMeta.workOrderNo = '';
        this.projectMeta.billNo = cleanBillNo;
        this.projectMeta.raNo = cleanRaNo;
        this.projectMeta.billDate = form.billDate || new Date().toISOString().slice(0, 10);
        this.projectMeta.projectName = form.projectName || 'RDSS T-10 GADCHIROLI';
        this.selectedContractorId = form.selectedContractorId;
        this.selectedCompanyId = form.selectedCompanyId;

        if (!this.invoiceData) this.invoiceData = {};
        [
            'contractorName', 'contractorPan', 'contractorGstin',
            'bankAccountName', 'bankAccountNo', 'bankIfsc', 'bankName',
            'workOrderNo', 'workOrderDate', 'divisionName', 'subDivName',
            'locationName', 'feederName'
        ].forEach(key => { this.invoiceData[key] = ''; });
        this.invoiceData.invoiceNo = cleanBillNo;
        this.invoiceData.raNo = cleanRaNo;
        this.invoiceData.invoiceDate = form.billDate || new Date().toISOString().slice(0, 10);
        this.invoiceData.items = [];
        this.invoiceData.newBillBlank = true;

        // Applying profiles normally saves immediately. Suppress those saves
        // until activeBillId switches, so they cannot overwrite the old bill.
        const wasLoading = this._isLoading;
        this._isLoading = true;
        try {
            if (this.selectedContractorId) {
                this.applyContractorProfile(this.selectedContractorId);
            }
            if (this.selectedCompanyId) {
                this.onCompanySelect();
            }
            // Location and feeder are entered for this new bill, even if the
            // contractor profile contains values from an older workbook.
            this.invoiceData.locationName = '';
            this.invoiceData.feederName = '';
        } finally {
            this._isLoading = wasLoading;
        }

        this.activeBillId = newBillId;
        this.cloudRev = 0;
        this.lastSentHash = '';
        try { localStorage.setItem('lk_billing_active_bill_id', newBillId); } catch(e) {}

        this.saveToStorage();
        const saved = await this.syncToMongoNow({ manual: true });

        this.showNewBillModal = false;
        this.showSavedBillsModal = false;
        if (typeof this.takeSnapshot === 'function') this.takeSnapshot();
        if (saved === false) {
            this.showToast(`Cloud saving for new bill [${cleanBillNo}] is pending. Complete the save before closing this page.`, '⚠️');
            return false;
        }
        this.showToast(`New bill [${cleanBillNo}] created. Quantities are blank and mapping is preserved. 🎉`, '✨');
    },
    async openBill(dataId) {
        if (!dataId) return;
        if (dataId === this.activeBillId) {
            this.showToast(`Bill [${(this.projectMeta && this.projectMeta.billNo) || dataId}] is already active`, 'ℹ️');
            this.showSavedBillsModal = false;
            return;
        }

        this.showToast('Saving current bill before switching...', '⏳');
        try { await this.syncToMongoNow({ manual: true }); } catch(e) {}

        this._isLoading = true;
        this.activeBillId = dataId;
        this.cloudRev = 0;
        this.lastSentHash = '';
        try { localStorage.setItem('lk_billing_active_bill_id', dataId); } catch(e) {}

        try {
            await this.loadFromStorage({ forceServer: true, dataId });
        } finally {
            this._isLoading = false;
        }
        this.showSavedBillsModal = false;
        this.historyStack = [];
        this.historyIndex = -1;
        if (typeof this.takeSnapshot === 'function') this.takeSnapshot();
        this.showToast(`Bill [${(this.projectMeta && this.projectMeta.billNo) || dataId}] loaded successfully! 📂`, '📄');
    },
    async duplicateBill(b) {
        if (!b) return;
        const newBillNo = prompt('Enter new Bill No for duplicate copy:', (b.billNo || 'Bill') + ' (Copy)');
        if (!newBillNo || !newBillNo.trim()) return;

        let billState = null;
        if (b.dataId === this.activeBillId) {
            billState = JSON.parse(JSON.stringify(this.buildSyncPayload()));
        } else {
            this.showToast('Fetching bill data for copy...', '⏳');
            try {
                const res = await fetch('/api/billing?dataId=' + encodeURIComponent(b.dataId), {
                    headers: (() => { const h = {}; try { const k = localStorage.getItem('billing_api_key'); if (k) h['x-api-key'] = k; } catch(e){} return h; })()
                });
                const j = await res.json();
                if (j && j.success && j.data) billState = j.data;
            } catch(e) {}
        }

        if (!billState) {
            this.showToast('Could not load source bill to duplicate', '⚠️');
            return;
        }

        const newBillId = 'bill_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        if (!billState.projectMeta) billState.projectMeta = {};
        billState.projectMeta.billNo = newBillNo.trim();
        if (!billState.invoiceData) billState.invoiceData = {};
        billState.invoiceData.invoiceNo = newBillNo.trim();
        billState.isFinalized = false;
        billState.dataId = newBillId;

        const headers = { 'Content-Type': 'application/json' };
        try { const k = localStorage.getItem('billing_api_key'); if (k) headers['x-api-key'] = k; } catch(e) {}
        try {
            const res = await fetch('/api/billing', {
                method: 'POST',
                headers,
                body: JSON.stringify(Object.assign(billState, { dataId: newBillId, force: true, baseRev: 0 }))
            });
            const resJson = await res.json().catch(() => null);
            if (!res.ok || (resJson && resJson.success === false)) {
                const errMsg = (resJson && resJson.message) || (resJson && resJson.error) || res.statusText || 'Server error';
                this.showToast(`Failed to create duplicate bill: ${errMsg}`, '⚠️');
                return;
            }
        } catch (err) {
            this.showToast(`Network error duplicating bill: ${err.message}`, '⚠️');
            return;
        }

        this.showToast(`Duplicate bill [${newBillNo.trim()}] created! Opening...`, '📋');
        await this.openBill(newBillId);
        if (typeof this.loadSavedBillsList === 'function') {
            try { await this.loadSavedBillsList(); } catch(e) {}
        }
    },
    async renameBill(b) {
        if (!b) return;
        const currentName = b.billNo || (b.dataId === this.activeBillId && this.projectMeta && this.projectMeta.billNo) || 'Main Bill';
        const newName = prompt('Enter new Bill / RA No:', currentName);
        if (!newName || !newName.trim() || newName.trim() === currentName) return;

        const trimmed = newName.trim();
        this.showToast(`Renaming bill to [${trimmed}]...`, '⏳');

        // 1) If active bill, update local projectMeta and invoiceData immediately
        if (b.dataId === this.activeBillId) {
            if (!this.projectMeta) this.projectMeta = {};
            this.projectMeta.billNo = trimmed;
            if (this.invoiceData) {
                this.invoiceData.invoiceNo = trimmed;
            }
            b.billNo = trimmed;
            this.saveToStorage();
            await this.syncToMongoNow({ manual: true, force: true });
            this.showToast(`Bill renamed to [${trimmed}]! ✏️`, '✅');
            if (typeof this.loadSavedBillsList === 'function') {
                await this.loadSavedBillsList();
            }
            return;
        }

        // 2) If not active bill, fetch from cloud, update billNo/invoiceNo, and save back
        try {
            const headers = { 'Content-Type': 'application/json' };
            try { const k = localStorage.getItem('billing_api_key'); if (k) headers['x-api-key'] = k; } catch(e) {}
            
            const getRes = await fetch('/api/billing?dataId=' + encodeURIComponent(b.dataId), { headers });
            const getJson = await getRes.json();
            if (!getJson || !getJson.success || !getJson.data) {
                this.showToast('Could not load bill from cloud to rename', '⚠️');
                return;
            }

            const billState = getJson.data;
            if (!billState.projectMeta) billState.projectMeta = {};
            billState.projectMeta.billNo = trimmed;
            if (!billState.invoiceData) billState.invoiceData = {};
            billState.invoiceData.invoiceNo = trimmed;

            const saveRes = await fetch('/api/billing', {
                method: 'POST',
                headers,
                body: JSON.stringify(Object.assign(billState, { dataId: b.dataId, force: true }))
            });
            const saveJson = await saveRes.json().catch(() => null);
            if (saveRes.ok && (!saveJson || saveJson.success !== false)) {
                b.billNo = trimmed;
                this.showToast(`Bill renamed to [${trimmed}]! ✏️`, '✅');
                if (typeof this.loadSavedBillsList === 'function') {
                    await this.loadSavedBillsList();
                }
            } else {
                this.showToast('Failed to save renamed bill', '⚠️');
            }
        } catch (err) {
            this.showToast(`Error renaming bill: ${err.message}`, '⚠️');
        }
    },
    async deleteBill(b) {
        if (!b) return;
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.deleteBill(b))) return;
        if (b.dataId === this.activeBillId) {
            return this.discardActiveBill(b);
        }
        const billLabel = b.billNo || b.dataId;
        const ok = confirm(`Permanently DELETE bill [${billLabel}] from the database?\n\nThis action cannot be undone.`);
        if (!ok) return;

        this.showToast(`Deleting bill [${billLabel}]...`, '⏳');
        const success = await this.deleteBillFromCloud(b.dataId);
        if (success) {
            this.showToast(`Bill [${billLabel}] deleted from database 🗑️`, '🗑️');
            this.selectedDashboardBillIds = (this.selectedDashboardBillIds || []).filter(id => id !== b.dataId);
            await this.loadSavedBillsList();
        }
    },
    toggleSelectAllDashboardBills() {
        const list = (this.savedBillsList && this.savedBillsList.length ? this.savedBillsList.slice(0, 8) : []);
        if (list.length === 0) return;
        if (this.isAllDashboardBillsSelected) {
            this.selectedDashboardBillIds = [];
        } else {
            this.selectedDashboardBillIds = list.map(b => b.dataId);
        }
    },
    async deleteSelectedDashboardBills() {
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.deleteSelectedDashboardBills())) return;
        const ids = (this.selectedDashboardBillIds || []).slice();
        if (ids.length === 0) {
            this.showToast('Select bills first.', 'ℹ️');
            return;
        }
        const count = ids.length;
        const ok = confirm(`Permanently DELETE these ${count} bills from the database?\n\nThis action cannot be undone.`);
        if (!ok) return;

        this.showToast(`Deleting ${count} bills...`, '⏳');
        this._isLoading = true;
        let deletedCount = 0;
        let hadActive = false;

        for (const id of ids) {
            try {
                const success = await this.deleteBillFromCloud(id);
                if (success) {
                    deletedCount++;
                    if (id === this.activeBillId) hadActive = true;
                    this.selectedDashboardBillIds = this.selectedDashboardBillIds.filter(value => value !== id);
                }
            } catch(e) {
                console.error('Failed to delete bill ' + id, e);
            }
        }

        if (hadActive) {
            this.resetAllManualDataKeepMapping({ resetLocations: true });
            if (!this.projectMeta) this.projectMeta = {};
            const today = new Date().toISOString().slice(0, 10);
            this.projectMeta.contractorName = '';
            this.projectMeta.workOrderNo = '';
            this.projectMeta.billNo = '';
            this.projectMeta.raNo = '';
            this.projectMeta.billDate = today;
            if (this.invoiceData) {
                ['contractorName', 'contractorPan', 'contractorGstin', 'bankAccountName', 'bankAccountNo', 'bankIfsc', 'bankName', 'workOrderNo', 'workOrderDate', 'divisionName', 'subDivName', 'locationName', 'feederName'].forEach(k => { this.invoiceData[k] = ''; });
                this.invoiceData.invoiceNo = '';
                this.invoiceData.raNo = '';
                this.invoiceData.invoiceDate = today;
                this.invoiceData.newBillBlank = true;
            }
            this.activeBillId = 'main-billing-state';
            this.cloudRev = 0;
            this.lastSentHash = '';
            this.cloudConflict = false;
            try { localStorage.setItem('lk_billing_active_bill_id', 'main-billing-state'); } catch(e) {}
            try { this.saveToStorage(); } catch(e) {}
            try { await this.syncToMongoNow({ manual: true, force: true }); } catch(e) {}
        }

        this._isLoading = false;
        await this.loadSavedBillsList();
        this.showToast(`${deletedCount} bills successfully delete ho gaye 🗑️`, '🗑️');
    },
    // 🗑️ Active (draft) bill ko DISCARD / DELETE karo — database se delete + BLANK workspace
    async discardActiveBill(targetBill) {
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() => this.discardActiveBill(targetBill))) return;
        const targetId = (targetBill && (targetBill.dataId || targetBill.id)) || this.activeBillId || 'main-billing-state';
        if (targetId === 'main-billing-state') {
            const ok = confirm(`Clear the current workspace?\n\nAll entered measurements and amounts will be cleared. SAP material mapping will be preserved.`);
            if (!ok) return;
            this.resetAllManualDataKeepMapping({ resetLocations: true });
            this.showToast('Workspace cleared.', 'ℹ️');
            return;
        }
        const name = (targetBill && targetBill.billNo) || (this.projectMeta && this.projectMeta.billNo) || targetId;
        const ok = confirm(`Permanently DELETE bill [${name}] from the database and clear the workspace?\n\nSAP mapping will be preserved. This action cannot be undone.`);
        if (!ok) return;

        this.showToast(`Deleting bill [${name}]...`, '⏳');
        // Preserve the current workspace unless the server acknowledges deletion.
        const deleted = await this.deleteBillFromCloud(targetId);
        if (!deleted) return;
        if (targetId !== this.activeBillId) {
            await this.loadSavedBillsList();
            this.showToast(`Bill [${name}] was deleted.`, '🗑️');
            return;
        }
        // 1) Workspace BLANK karo — quantities/bill-no/invoice sab clear, SAP mapping intact
        this._isLoading = true;
        this.resetAllManualDataKeepMapping({ resetLocations: true });
        if (!this.projectMeta) this.projectMeta = {};
        const today = new Date().toISOString().slice(0, 10);
        this.projectMeta.contractorName = '';
        this.projectMeta.workOrderNo = '';
        this.projectMeta.billNo = '';
        this.projectMeta.raNo = '';
        this.projectMeta.billDate = today;
        if (this.invoiceData) {
            ['contractorName', 'contractorPan', 'contractorGstin', 'bankAccountName', 'bankAccountNo', 'bankIfsc', 'bankName', 'workOrderNo', 'workOrderDate', 'divisionName', 'subDivName', 'locationName', 'feederName'].forEach(k => { this.invoiceData[k] = ''; });
            this.invoiceData.invoiceNo = '';
            this.invoiceData.raNo = '';
            this.invoiceData.invoiceDate = today;
            this.invoiceData.newBillBlank = true;
        }
        // 2) MAIN workspace par switch + blank state save (auto-sync ab blank ko hi save karega)
        this.activeBillId = 'main-billing-state';
        this.cloudRev = 0;
        this.lastSentHash = '';
        this.cloudConflict = false;
        try { localStorage.setItem('lk_billing_active_bill_id', 'main-billing-state'); } catch(e) {}
        try { this.saveToStorage(); } catch(e) {}
        try { await this.syncToMongoNow({ manual: true, force: true }); } catch(e) {}
        this._isLoading = false;
        if (typeof this.takeSnapshot === 'function') this.takeSnapshot();

        // 3) Ab discarded bill ka doc database se delete karo
        if (deleted) {
            this.showToast(`Bill [${name}] was deleted. 🗑️ A blank workspace is ready.`, '🗑️');
        }
        await this.loadSavedBillsList();
        this.showSavedBillsModal = false;
    },
    debouncedSave() {
        if (this._isLoading) return;
        if (this._saveTimer) clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
            this.saveToStorage();
        }, 350);
    },
    buildSyncPayload(extra = {}) {
        if (typeof this.captureContractorMapping === 'function') this.captureContractorMapping();
        if (this.invoiceData && typeof this.invoiceData === 'object') {
            if (this.projectMeta && this.projectMeta.workOrderNo && !this.invoiceData.workOrderNo) {
                this.invoiceData.workOrderNo = this.projectMeta.workOrderNo;
            }
            if (this.projectMeta && this.projectMeta.raNo && !this.invoiceData.raNo) {
                this.invoiceData.raNo = this.projectMeta.raNo;
            }
            if (typeof this.calculatedInvoiceBasic === 'number' && this.calculatedInvoiceBasic > 0) {
                this.invoiceData.taxableAmount = this.calculatedInvoiceBasic;
                this.invoiceData.gstAmount = typeof this.calculatedInvoiceGst === 'number' ? this.calculatedInvoiceGst : 0;
                this.invoiceData.grandTotal = typeof this.calculatedInvoiceGrandTotal === 'number' ? this.calculatedInvoiceGrandTotal : 0;
            }
        }
        return Object.assign({
            dataId: this.activeBillId || 'main-billing-state',
            isFinalized: this.isFinalized,
            projectMeta: this.projectMeta,
            selectedCompanyId: this.selectedCompanyId,
            contractorsList: this.contractorsList,
            selectedContractorId: this.selectedContractorId,
            contractorMappingState: this.contractorMappingState,
            pctStage1: this.pctStage1,
            pctStage2: this.pctStage2,
            pctStage3: this.pctStage3,
            locations: this.locations,
            activityLocations: this.activityLocations,
            activities: this.activities,
            masterAbstractList: this.masterAbstractList,
            activityQuantities: this.activityQuantities,
            invoiceData: this.invoiceData,
            mappingLocks: this.mappingLocks,
            selectedPoleScheduleKey: this.selectedPoleScheduleKey || '907',
            poleScheduleSubTab: this.poleScheduleSubTab || 'schedule',
            poleScheduleLocations: this.poleScheduleLocations || {},
            poleScheduleQuantities: this.poleScheduleQuantities || {},
            poleScheduleConcretingSettings: this.poleScheduleConcretingSettings || {},
            poleSchedules: this.poleSchedules || {},
            mappingRoundMode: this.mappingRoundMode || 'none',
            sapMaterialsMaster: this.sapMaterialsMaster,
            savedAt: Date.now(),
            baseRev: (typeof this.cloudRev === 'number' ? this.cloudRev : 0)
        }, extra);
    },
    scheduleRemoteSync() {
        this._syncRetryCount = 0; // naya edit = retry budget dobara se
        if (this._syncTimer) clearTimeout(this._syncTimer);
        this._syncTimer = setTimeout(() => { this.syncToMongoNow(); }, 400);
    },
    scheduleMappingSync() {
        if (this._syncTimer) { clearTimeout(this._syncTimer); this._syncTimer = null; }
        if (this._mappingSyncTimer) clearTimeout(this._mappingSyncTimer);
        this.syncStatus = 'syncing';
        this._mappingSyncTimer = setTimeout(() => { this._mappingSyncTimer = null; this.syncToMongoNow({ force: true }); }, 400);
        // 💾 Mapping MASTER persistence — mapping edit par default master bhi
        // disk (default-activities.js) + MongoDB (DefaultConfig: activitiesMaster) me save
        if (typeof this.persistActivitiesToMasterFile === 'function') {
            if (this._masterMapTimer) clearTimeout(this._masterMapTimer);
            this._masterMapTimer = setTimeout(() => {
                this._masterMapTimer = null;
                this.persistActivitiesToMasterFile(true);
            }, 1200);
        }
    },
    stableStateHash(obj) {
        try {
            const c = Object.assign({}, obj);
            delete c.savedAt; delete c.baseRev;
            // Transport-only fields are absent from local snapshots.
            delete c.dataId; delete c.force;
            // Reusable contractor profiles have their own cloud save. Their
            // acknowledgements/timestamps are not edits to this bill; actual
            // SAP assignments remain hashed in activities and poleSchedules.
            delete c.contractorMappingState;
            // Object insertion order is not a change to bill contents.
            const canonical = value => {
                if (value && typeof value.toJSON === 'function') return canonical(value.toJSON());
                if (Array.isArray(value)) return value.map(canonical);
                if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
                return value;
            };
            const json = JSON.stringify(canonical(c));
            if (typeof window !== 'undefined' && typeof window.computeFullHash === 'function') {
                return window.computeFullHash(json);
            }
            let h = 0x811c9dc5;
            for (let i = 0, len = json.length; i < len; i++) {
                h ^= json.charCodeAt(i);
                h = Math.imul(h, 0x01000193);
            }
            return json.length + ':' + (h >>> 0).toString(36);
        } catch(e) { return ''; }
    },
    getSyncedHash(billId) {
        try {
            const key = 'lk_billing_synced_hash_v2_' + (billId || this.activeBillId || 'main-billing-state');
            return localStorage.getItem(key) || localStorage.getItem('lk_billing_synced_hash_v1') || '';
        } catch(e) { return ''; }
    },
    setSyncedHash(h, billId) {
        try { if (h) localStorage.setItem('lk_billing_synced_hash_v2_' + (billId || this.activeBillId || 'main-billing-state'), h); } catch(e) {}
    },
    async backupConflictCopies() {
        const res = await fetch('/api/billing?dataId=' + encodeURIComponent(this.activeBillId || 'latest'));
        if (!res.ok) throw new Error('Unable to load the cloud backup.');
        const cloud = await res.json();
        if (!cloud.success || !cloud.data) throw new Error('Cloud backup missing');
        const local = this.buildSyncPayload();
        const key = 'lk_billing_conflict_backup_' + (this.activeBillId || 'latest') + '_' + Date.now();
        const value = JSON.stringify({ local, cloud, savedAt: Date.now() });
        if (window.BillingStorage) {
            const result = await window.BillingStorage.setItem(key, value);
            if (result && result.saved === false) throw new Error('Backup save failed');
            if (await window.BillingStorage.getItemAsync(key) !== value) throw new Error('Backup verification failed');
        } else { localStorage.setItem(key, value); }
    },
    async resolveConflictKeepLocal() {
        if (!window.confirm('This device\'s copy will replace the cloud copy. Both copies will be backed up first. Continue?')) return;
        try {
            await this.backupConflictCopies();
            this.cloudConflict = false;
            const ok = await this.syncToCloudNow({ manual: true, force: true });
            if (!ok) this.cloudConflict = true; this.cloudConflictDismissed = false;
        } catch(e) { this.cloudConflict = true; this.cloudConflictDismissed = false; this.showToast(e.message, '⚠️'); }
    },
    async resolveConflictLoadCloud() {
        if (!window.confirm('The cloud copy will open here. Current entries will be backed up first. Continue?')) return;
        try {
            await this.backupConflictCopies();
            await this.loadFromStorage({ forceServer: true, preserveLocalBackup: true, dataId: this.activeBillId || 'latest' });
        } catch(e) { this.cloudConflict = true; this.cloudConflictDismissed = false; this.showToast(e.message, '⚠️'); }
    },
    dismissConflictBanner() {
        // Hide the notice only. A dismissed warning must not unlock cloud writes.
        this.cloudConflictDismissed = true;
    },
    syncToMongoNow(opts) { return this.syncToCloudNow(opts); },
    syncToCloudNow(opts) {
        // Debounce, heartbeat and Save can all arrive while a POST is awaiting its revision.
        if (this._cloudSyncPromise) return this._cloudSyncPromise.then(() => this.syncToCloudNow(opts));
        const request = this.performCloudSync(opts);
        this._cloudSyncPromise = request;
        return request.finally(() => { if (this._cloudSyncPromise === request) this._cloudSyncPromise = null; });
    },
    async performCloudSync(opts) {
        if (this._isLoading) return false;
        if (this.authReady === false || (this.authReady === true && !this.isPortalUnlocked)) return false;
        const manual = !!(opts && opts.manual);
        const force = !!(opts && opts.force);
        if (manual && typeof this.persistContractorMapping === 'function' && this.contractorMappingId()) {
            if (await this.persistContractorMapping(false) === false) {
                this.syncStatus = 'error';
                return false;
            }
        }
        // Contractor defaults are a separate resource from bill quantities.
        // A bill conflict must not prevent an explicit mapping save.
        if (this.cloudConflict) {
            this.syncStatus = 'error';
            if (manual) this.showToast('SAP mapping is saved. Local and cloud bill copies differ. Review the sync conflict.', '⚠️');
            return false;
        }
        try {
            const payload = this.buildSyncPayload(force ? { force: true } : {});
            const billId = payload.dataId || this.activeBillId || 'main-billing-state';
            const json = JSON.stringify(payload);
            const payloadBytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(json).byteLength : json.length;
            const maxPayloadBytes = (window.BillingStorageTransport ? 32 : 4) * 1024 * 1024;
            if (payloadBytes > maxPayloadBytes) {
                this.syncStatus = 'error';
                console.warn('Sync skipped: payload too large (' + Math.round(json.length / 1024) + 'KB)');
                this.showToast('Data too large (' + Math.round(json.length / 1024) + 'KB) — cloud sync skipped', '⚠️');
                return false;
            }
            const hash = this.stableStateHash(payload);
            if (!force && hash === this.lastSentHash) {
                if (manual) this.showToast('Already synced — Refresh on other PC', '☁️');
                return true;
            }
            this.syncStatus = 'syncing';
            const res = await fetch('/api/billing', {
                method: 'POST',
                headers: (() => { const h = { 'Content-Type': 'application/json' }; try { const k = localStorage.getItem('billing_api_key'); if (k) h['x-api-key'] = k; } catch(e){} return h; })(),
                body: json,
                ...(opts && opts.keepalive ? { keepalive: true } : {})
            });
            if (res.status === 423) {
                this.syncStatus = 'local';
                console.info('Cloud: bill locked hai; cloud write rejected');
                if (manual) this.showToast('Bill locked — Unlock first to sync', '🔒');
                return false;
            }
            if (res.status === 401) {
                this.syncStatus = 'error';
                if (manual) this.showToast('Your session has expired. Sign in again.', '🔑');
                this._scheduleSyncRetry();
                return false;
            }
            if (res.status === 403) {
                this.syncStatus = 'error';
                if (this._syncRetryTimer) clearTimeout(this._syncRetryTimer);
                this._syncRetryTimer = null;
                this._syncRetryCount = 0;
                if (manual) {
                    let srv = 'Admin verification required for finalized bills.';
                    try { const ej = await res.json(); if (ej && ej.error) srv = ej.error; } catch(e) {}
                    this.showToast('Cloud save: ' + srv, '🔒');
                }
                return false;
            }
            if (res.status === 429) {
                this.syncStatus = 'error';
                if (manual) this.showToast('Cloud sync FAIL: Too many saves — wait 1 min', '⏳');
                this._scheduleSyncRetry();
                return false;
            }
            let acknowledged = null;
            if (res.status === 409) {
                let rj = null;
                try { rj = await res.json(); } catch(e) {}
                // A response lost after a successful write can produce a stale revision
                // on retry. Identical contents are already saved; no overwrite is needed.
                if (rj && rj.conflict === true && rj.data && typeof rj.rev === 'number' && this.stableStateHash(rj.data) === hash) {
                    acknowledged = { ...rj, success: true };
                } else {
                    if (this.activeBillId && this.activeBillId !== billId) return false;
                    this.cloudConflict = true; this.cloudConflictDismissed = false;
                    this.syncStatus = 'error';
                    if (this._syncRetryTimer) clearTimeout(this._syncRetryTimer);
                    this._syncRetryTimer = null;
                    this.showToast('Cloud and local copies differ. Automatic saving is paused. Compare both copies first.', '⚠️');
                    return false;
                }
            }
            if (!res.ok && !acknowledged) {
                let srv = '';
                try { const ej = await res.json(); if (ej && ej.error) srv = String(ej.error).slice(0, 140); } catch(e) {}
                throw new Error('HTTP ' + res.status + (srv ? ' — ' + srv : ''));
            }
            const okj = acknowledged || await res.json();
            if (!okj || okj.success === false || typeof okj.rev !== 'number') throw new Error('Cloud save confirmation missing');
            if (okj.provider) this.cloudProvider = okj.provider;
            this.setSyncedHash(hash, billId);
            // A slow response for a previously opened bill must not change the new bill's revision.
            if (this.activeBillId && this.activeBillId !== billId) return true;
            this.cloudRev = okj.rev;
            this.lastSentHash = hash;
            this.syncStatus = 'synced';
            this._syncRetryCount = 0;
            try {
                const t = new Date();
                this.lastSyncAt = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2);
            } catch(e) {}
            if (manual) {
                this.showToast('Cloud saved! Refresh on other PC', '☁️');
                const gdriveUrl = (typeof this.getEffectiveDriveWebhookUrl === 'function' ? this.getEffectiveDriveWebhookUrl() : '')
                    || (this.gdriveWebhookUrl || '').trim()
                    || localStorage.getItem('billing_gdrive_webhook_url')
                    || (this.projectMeta && this.projectMeta.gdriveWebhookUrl);
                if (gdriveUrl && typeof this.manualSaveBillToDrive === 'function') {
                    setTimeout(() => {
                        try {
                            this.manualSaveBillToDrive();
                        } catch(e) {
                            console.warn('Auto drive upload after bill save failed:', e);
                        }
                    }, 500);
                }
            }
            return true;
        } catch (err) {
            this.syncStatus = 'error';
            console.error('Cloud sync failed:', err);
            const m = String((err && err.message) || 'network/server error').slice(0, 150);
            if (manual) {
                this.showToast('Cloud sync FAIL: ' + m + '. Cloud saving was not confirmed.', '⚠️');
            }
            this._scheduleSyncRetry();
            return false;
        }
    },
    _syncRetryCount: 0,
    _syncRetryTimer: null,
    _scheduleSyncRetry() {
        if (this._syncRetryTimer) clearTimeout(this._syncRetryTimer);
        this._syncRetryCount = (this._syncRetryCount || 0) + 1;
        if (this._syncRetryCount > 5) { this._syncRetryCount = 0; return; }
        const delay = Math.min(3000 * this._syncRetryCount, 30000);
        console.info('Sync retry #' + this._syncRetryCount + ' in ' + (delay / 1000) + 's');
        this._syncRetryTimer = setTimeout(() => { this._syncRetryTimer = null; this.syncToMongoNow(); }, delay);
    },
    // Net wapas aane par turant pending sync push karo (offline tha to 5 retry khatam ho chuke hote hain)
    armOnlineRecovery() {
        if (this._onlineArmed) return;
        this._onlineArmed = true;
        window.addEventListener('online', () => {
            console.info('Browser online — pending cloud sync retry ho raha hai');
            this._syncRetryCount = 0;
            if (this.cloudConflict) return;
            setTimeout(() => {
                try {
                    if (typeof this.persistContractorMapping === 'function') this.persistContractorMapping(true);
                    this.syncToMongoNow();
                } catch(e) {}
            }, 500);
        });
    },
    async refreshFromCloud() {
        try {
            if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
            // Keep the current quantities locally before fetching any server copy.
            await this.saveToStorage();
            if (this.localSaveFailed) {
                this.showToast('Refresh blocked because the local save failed. Save to the cloud or export a backup first.', '⚠️');
                return;
            }
            if (this._syncTimer) { clearTimeout(this._syncTimer); this._syncTimer = null; }
            if (this._mappingSyncTimer) { clearTimeout(this._mappingSyncTimer); this._mappingSyncTimer = null; }
            this.showToast('Loading fresh data from cloud...', '🔄');
            await this.loadFromStorage();
            if (!this.cloudConflict) this.showToast('Refresh complete — local entries preserved', '🔄');
        } catch (e) {
            console.error('Refresh failed', e);
            this.showToast('Refresh failed — check internet', '⚠️');
        }
    },
    flushPendingSync() {
        if (this._cloudSyncPromise || this._isLoading) return;
        try {
            if (this.cloudConflict) return;
            if (this._syncTimer) { clearTimeout(this._syncTimer); this._syncTimer = null; }
            if (this._mappingSyncTimer) { clearTimeout(this._mappingSyncTimer); this._mappingSyncTimer = null; }
            // 💾 Pending mapping-master persist bhi quit time par flush karo
            if (this._masterMapTimer) {
                clearTimeout(this._masterMapTimer);
                this._masterMapTimer = null;
                if (typeof this.persistContractorMapping === 'function') {
                    this.persistContractorMapping(true);
                } else {
                try {
                    const masterPayload = JSON.stringify({
                        activities: this.activities,
                        sapMaterialsMaster: Array.isArray(this.sapMaterialsMaster) ? this.sapMaterialsMaster : []
                    });
                    const masterHeaders = { 'Content-Type': 'application/json' };
                    try { const k = localStorage.getItem('billing_api_key'); if (k) masterHeaders['x-api-key'] = k; } catch(e) {}
                    fetch('/api/save-default-activities', { method: 'POST', headers: masterHeaders, body: masterPayload, keepalive: true }).catch(() => {});
                } catch (masterErr) {}
                }
            }
            const payload = this.buildSyncPayload();
            const json = JSON.stringify(payload);
            const payloadBytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(json).byteLength : json.length;
            if (payloadBytes > (window.BillingStorageTransport ? 32 : 4) * 1024 * 1024) return;
            const hash = this.stableStateHash(payload);
            if (hash === this.lastSentHash) return;
            try {
                const headers = { 'Content-Type': 'application/json' };
                try { const k = localStorage.getItem('billing_api_key'); if (k) headers['x-api-key'] = k; } catch(e) {}
                // Visibility change and unload share the same single-flight path as autosave.
                this.syncToCloudNow({ keepalive: true }).catch(() => {});
            } catch(e) {}
        } catch(e) {}
    },
    saveToStorage() {
        if (this.authReady === false || (this.authReady === true && !this.isPortalUnlocked)) return;
        if (this._isLoading) return;
        try {
            if (typeof this.switchContractorMapping === 'function' && !this._loadingContractorMapping) {
                this.switchContractorMapping();
                this.captureContractorMapping();
            }
            try {
                if (this.invoiceData && this.invoiceData.autoSync) {
                    this.updateSyncTaxInvoiceFromActivities();
                } else if (this.invoiceData && Array.isArray(this.invoiceData.items)) {
                    const q907 = this.getActivity907InvoiceQty();
                    const q934A = typeof this.getActivity934AInvoiceQty === 'function' ? this.getActivity934AInvoiceQty() : 0;
                    if (q907 > 0 || q934A > 0) {
                        this.invoiceData.items.forEach(it => {
                            if (q907 > 0 && (it.actKey === '907' || (it.desc && /^(?:Activity\s+)?907\s*:/i.test(it.desc)))) {
                                if (!it.manual) it.qty = q907;
                            } else if (q934A > 0 && (it.actKey === '934A' || (it.desc && /^(?:Activity\s+)?934A\s*:/i.test(it.desc)))) {
                                if (!it.manual) it.qty = q934A;
                            }
                        });
                    }
                }
            } catch (syncErr) {
                console.error('Invoice sync error (save still proceeds):', syncErr);
            }
            if (typeof this.cleanInvoicePlaceholderRows === 'function') {
                this.cleanInvoicePlaceholderRows();
            }
            if (this.invoiceData && this.invoiceData.invoiceNo) {
                if (!this.projectMeta) this.projectMeta = {};
                this.projectMeta.billNo = this.invoiceData.invoiceNo;
            } else if (this.projectMeta && this.projectMeta.billNo && this.invoiceData) {
                this.invoiceData.invoiceNo = this.projectMeta.billNo;
            }
            if (this.invoiceData && this.invoiceData.raNo) {
                if (!this.projectMeta) this.projectMeta = {};
                this.projectMeta.raNo = this.invoiceData.raNo;
            } else if (this.projectMeta && this.projectMeta.raNo && this.invoiceData) {
                this.invoiceData.raNo = this.projectMeta.raNo;
            }
            if (this.gdriveWebhookUrl && this.projectMeta) {
                this.projectMeta.gdriveWebhookUrl = this.gdriveWebhookUrl;
            }
            const dataToSave = {
                isFinalized: this.isFinalized,
                projectMeta: this.projectMeta,
                selectedCompanyId: this.selectedCompanyId,
                contractorsList: this.contractorsList,
                selectedContractorId: this.selectedContractorId,
                contractorMappingState: this.contractorMappingState,
                pctStage1: this.pctStage1,
                pctStage2: this.pctStage2,
                pctStage3: this.pctStage3,
                locations: this.locations,
                activityLocations: this.activityLocations,
                activities: this.activities,
                masterAbstractList: this.masterAbstractList,
                activityQuantities: this.activityQuantities,
                invoiceData: this.invoiceData,
                mappingLocks: this.mappingLocks,
                selectedPoleScheduleKey: this.selectedPoleScheduleKey || '907',
                poleScheduleSubTab: this.poleScheduleSubTab || 'schedule',
                poleScheduleLocations: this.poleScheduleLocations || {},
                poleScheduleQuantities: this.poleScheduleQuantities || {},
                poleScheduleConcretingSettings: this.poleScheduleConcretingSettings || {},
                poleSchedules: this.poleSchedules || {},
                mappingRoundMode: this.mappingRoundMode || 'none',
                sapMaterialsMaster: this.sapMaterialsMaster,
                savedAt: Date.now(),
                baseRev: (typeof this.cloudRev === 'number' ? this.cloudRev : 0)
            };
            const curBillId = this.activeBillId || 'main-billing-state';
            const localKey = (curBillId && curBillId !== 'main-billing-state')
                ? ('lk_billing_state_' + curBillId)
                : 'lk_billing_app_state_v10';
            if (window.BillingStorage && typeof window.BillingStorage.setItem === 'function') {
                const sequence = this._localSaveSequence = (this._localSaveSequence || 0) + 1;
                this._localSavePromise = Promise.resolve(window.BillingStorage.setItem(localKey, JSON.stringify(dataToSave))).then(result => {
                    if (sequence !== this._localSaveSequence) return result;
                    this.localSaveFailed = !!(result && result.saved === false);
                    if (this.localSaveFailed) this.showToast('Local save failed. Do not close or refresh this page. Save to the cloud or export a backup.', '⚠️');
                    return result;
                }).catch(error => {
                    if (sequence === this._localSaveSequence) {
                        this.localSaveFailed = true;
                        this.showToast('Local save failed. Do not close or refresh this page. Save to the cloud or export a backup.', '⚠️');
                    }
                    console.error('Local persistence failed:', error);
                    return { saved: false };
                });
            } else {
                localStorage.setItem(localKey, JSON.stringify(dataToSave));
                this.localSaveFailed = false;
            }
            try { localStorage.setItem('lk_billing_active_bill_id', curBillId); } catch(e) {}
            try { localStorage.setItem('lk_billing_mapping_locks_v1', JSON.stringify(this.mappingLocks)); } catch(e) {}
            try { localStorage.setItem('lk_billing_mapping_round_mode', this.mappingRoundMode || 'none'); } catch(e) {}
            if (!this.isPerformingHistoryAction) {
                this.takeSnapshot();
            }
            this.scheduleRemoteSync();
            return this._localSavePromise;
        } catch (e) {
            this.localSaveFailed = true;
            this.showToast('Local save failed. Do not close or refresh this page. Export a backup.', '⚠️');
            console.error('Save error', e);
        }
    },
    async loadFromStorage(opts) {
          this._loadedRev = undefined;
          if (typeof this.clearAllRecoColumnFilters === 'function') this.clearAllRecoColumnFilters();
          this._loadingContractorMapping = true;
          const forceServer = !!(opts && opts.forceServer);
          let raw = null;
          let fromMongo = false;
          // Cloud copy lao (fail ho to null — phir local hi jeetega)
          let serverRaw = null;
          let serverUpdatedAt = 0;
          const savedId = (function() {
              try {
                  const id = localStorage.getItem('lk_billing_active_bill_id');
                  if (!id || id === 'main-billing-state' || id === 'latest') return '';
                  return id;
              } catch(e) { return ''; }
          })();
          const targetBillId = (opts && opts.dataId) || this.activeBillId || savedId || 'latest';
          if (targetBillId !== 'latest') {
              this.activeBillId = targetBillId;
              try { localStorage.setItem('lk_billing_active_bill_id', targetBillId); } catch(e) {}
          }
          const effectiveBillId = (this.activeBillId && this.activeBillId !== 'latest')
              ? this.activeBillId
              : (targetBillId !== 'latest' ? targetBillId : 'main-billing-state');
          const localKey = (effectiveBillId && effectiveBillId !== 'main-billing-state')
              ? ('lk_billing_state_' + effectiveBillId)
              : 'lk_billing_app_state_v10';

          // Parallel fetch: Server API & local storage concurrent read (zero waterfall)
          const readLocalPromise = (async () => {
              if (window.BillingStorage && typeof window.BillingStorage.getItemAsync === 'function') {
                  return await window.BillingStorage.getItemAsync(localKey);
              } else {
                  try { return localStorage.getItem(localKey); } catch(e) { return null; }
              }
          })();

          const fetchServerPromise = (async () => {
              try {
                  const res = await fetch('/api/billing?dataId=' + encodeURIComponent(targetBillId), {
                      headers: (() => { const h = {}; try { const k = localStorage.getItem('billing_api_key'); if (k) h['x-api-key'] = k; } catch(e){} return h; })()
                  });
                  if (!res.ok) {
                      try { const ej = await res.clone().json().catch(() => null); if (ej && ej.error) setTimeout(() => { try { this.showToast('☁️ Cloud load fail: ' + String(ej.error).slice(0, 140), '⚠️'); } catch(e) {} }, 600); } catch(e) {}
                      throw new Error('API Error: ' + res.status);
                  }
                  return await res.json();
              } catch (err) {
                  console.error('Failed to load from MongoDB API:', err);
                  return null;
              }
          })();

          let json = null;
          let localRaw = null;
          try {
              [json, localRaw] = await Promise.all([fetchServerPromise, readLocalPromise]);
          } catch (e) {
              // Graceful fallback
          }

          if (opts && opts.preserveLocalBackup && (!json || !json.data || json.dataId !== targetBillId)) {
              this._loadingContractorMapping = false;
              this.showToast('Unable to load the recovery bill. Data was not replaced. Check your connection and reopen it.', '⚠️');
              return false;
          }

          if (json && json.success && json.data) {
              if (json.provider) this.cloudProvider = json.provider;
              serverRaw = JSON.stringify(json.data);
              try { serverUpdatedAt = json.updatedAt ? new Date(json.updatedAt).getTime() : 0; } catch(e) { serverUpdatedAt = 0; }
              if (!serverUpdatedAt && json.data && json.data.savedAt) {
                  serverUpdatedAt = Number(json.data.savedAt) || 0;
              }
              if (typeof json.rev === 'number') this._loadedRev = json.rev;
              if (json.dataId && json.dataId !== 'latest') {
                  this.activeBillId = json.dataId;
                  try { localStorage.setItem('lk_billing_active_bill_id', json.dataId); } catch(e) {}
              }
          }
          let localSavedAt = 0;
          let localRev = 0;
          let localHash = '';
          if (localRaw) {
              try {
                  const lp = JSON.parse(localRaw) || {};
                  localSavedAt = Number(lp.savedAt) || 0;
                  localRev = (typeof lp.baseRev === 'number') ? lp.baseRev : 0;
                  localHash = this.stableStateHash(lp);
              } catch(e) {}
          }
          if (opts && opts.preserveLocalBackup && localRaw) {
              const backupKey = 'lk_billing_recovery_' + effectiveBillId + '_' + Date.now();
              if (window.BillingStorage && typeof window.BillingStorage.setItem === 'function') {
                  await window.BillingStorage.setItem(backupKey, localRaw);
                  if (await window.BillingStorage.getItemAsync(backupKey) !== localRaw) throw new Error('Local backup failed; recovery stopped without replacing data');
              } else {
                  localStorage.setItem(backupKey, localRaw);
              }
          }
          let serverHash = '';
          if (serverRaw) {
              try { serverHash = this.stableStateHash(JSON.parse(serverRaw)); } catch(e) {}
              if (typeof this._loadedRev === 'number') { /* rev neeche har branch me adopt hoga */ }
          }
          let syncedHash = this.getSyncedHash();
          if (serverHash && !syncedHash && (!localRaw || localHash === serverHash)) { syncedHash = serverHash; this.setSyncedHash(serverHash); }
          const localDirty = !!(localRaw && localHash && serverHash && localHash !== serverHash && localHash !== syncedHash);
          const serverRevIsNewer = (typeof this._loadedRev === 'number' && typeof localRev === 'number' && this._loadedRev > localRev);
          if (serverRaw && !forceServer && localDirty) {
              // Sirf is PC me unsynced change hai, cloud purana hai → LOCAL jeetega + turant push
              raw = localRaw;
              fromMongo = false;
              if (typeof this._loadedRev === 'number') this.cloudRev = this._loadedRev;
              if (serverRevIsNewer && (!syncedHash || serverHash !== syncedHash)) {
                  this.cloudConflict = true; this.cloudConflictDismissed = false;
                  try { this.showToast('Local quantities are safe. The cloud also has changes. Resolve the sync conflict.', '⚠️'); } catch(e) {}
              } else {
                  this.cloudConflict = false; this.cloudConflictDismissed = false;
                  console.info('Unsynced local change mila — reload par local jeeta, cloud push retry hoga');
                  try { this.showToast('Unsaved changes found on this PC — saving to cloud...', '🔄'); } catch(e) {}
                  setTimeout(() => { try { this.syncToMongoNow({ manual: false }); } catch(e) {} }, 2000);
              }
          } else if (serverRaw && (forceServer || !localRaw || serverRevIsNewer || serverUpdatedAt >= localSavedAt)) {
              raw = serverRaw;
              fromMongo = true;
              if (typeof this._loadedRev === 'number') this.cloudRev = this._loadedRev;
              this.cloudConflict = false;
              if (serverHash) this.setSyncedHash(serverHash);
          } else if (localRaw) {
              raw = localRaw;
              fromMongo = false;
              if (serverRaw) {
                  // Is PC ka data cloud se NAYA hai — cloud purana hai, isko push karke fix karo
                  console.info('Local copy cloud se nayi hai — sync retry schedule hua');
                  try { this.showToast('This PC has newer data — syncing to cloud...', '🔄'); } catch(e) {}
                  setTimeout(() => { try { this.syncToMongoNow({ manual: false }); } catch(e) {} }, 3000);
              }
          } else if (serverRaw) {
              raw = serverRaw;
              fromMongo = true;
              if (typeof this._loadedRev === 'number') this.cloudRev = this._loadedRev;
              this.cloudConflict = false;
          } else {
              try { this.showToast('No data found in cloud or local', 'ℹ️'); } catch(e) {}
          }
          this.syncStatus = this.cloudConflict ? 'error' : (fromMongo ? 'synced' : (serverRaw ? 'syncing' : 'local'));
          if (fromMongo && raw) {
              try {
                  this.lastSentHash = serverHash;
              } catch(e) {}
          }
          if (raw) {
            try {
                const parsed = JSON.parse(raw);
                this.contractorMappingState = parsed.contractorMappingState || null;
                let loadedHasCatalog = false;
                if (Array.isArray(parsed.sapMaterialsMaster) && parsed.sapMaterialsMaster.length > 0) {
                    // ☁️ SAP Material Master ka cloud copy yahan se aata hai
                    this.sapMaterialsMaster = parsed.sapMaterialsMaster;
                    loadedHasCatalog = true;
                }
                this._loadedHasCatalog = loadedHasCatalog;
                if (parsed.isFinalized !== undefined) this.isFinalized = parsed.isFinalized;
                if (parsed.projectMeta) {
                    this.projectMeta = parsed.projectMeta;
                    if (!this.projectMeta.contractValue) this.projectMeta.contractValue = 48550000;
                    if (!this.projectMeta.aaacDivisor) this.projectMeta.aaacDivisor = 3150;
                    if (this.projectMeta.gdriveWebhookUrl && this.projectMeta.gdriveWebhookUrl.includes('/exec') && !this.projectMeta.gdriveWebhookUrl.includes('AKfycbx6hHT7Xnw4SItlkrKeE3BSBuBpQDy1-gFsxq5kRdlr_3PHEK7XYjIHBPjtGWj3H9Jx')) {
                        this.gdriveWebhookUrl = this.projectMeta.gdriveWebhookUrl;
                        try { localStorage.setItem('billing_gdrive_webhook_url', this.projectMeta.gdriveWebhookUrl); } catch(e) {}
                    } else {
                        this.projectMeta.gdriveWebhookUrl = 'https://script.google.com/macros/s/AKfycbw495PuqtHzuCATbRHI3dgofeWKaMVyYrUhc0twCdf0EbaPwSlpA81i0ExHdny6MZQ/exec';
                        this.gdriveWebhookUrl = 'https://script.google.com/macros/s/AKfycbw495PuqtHzuCATbRHI3dgofeWKaMVyYrUhc0twCdf0EbaPwSlpA81i0ExHdny6MZQ/exec';
                        try { localStorage.setItem('billing_gdrive_webhook_url', 'https://script.google.com/macros/s/AKfycbw495PuqtHzuCATbRHI3dgofeWKaMVyYrUhc0twCdf0EbaPwSlpA81i0ExHdny6MZQ/exec'); } catch(e) {}
                    }
                }
                if (parsed.selectedCompanyId) this.selectedCompanyId = parsed.selectedCompanyId;
                if (parsed.contractorsList && Array.isArray(parsed.contractorsList) && parsed.contractorsList.length > 0) {
                    this.contractorsList = parsed.contractorsList;
                } else if (typeof defaultContractorsList !== 'undefined') {
                    this.contractorsList = JSON.parse(JSON.stringify(defaultContractorsList));
                }

                // Auto-hydrate missing/blank fields (PAN, GSTIN, Bank, WO) from defaultContractorsList master
                if (typeof defaultContractorsList !== 'undefined' && Array.isArray(defaultContractorsList)) {
                    const defMap = new Map();
                    defaultContractorsList.forEach(def => {
                        if (def && def.id) defMap.set(def.id, def);
                        if (def && def.name) {
                            defMap.set(def.name.toLowerCase().trim(), def);
                            const clean = def.name.toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '');
                            if (clean) defMap.set(clean, def);
                        }
                    });
                    this.contractorsList.forEach(c => {
                        const cleanName = String(c.name || '').toLowerCase().replace(/^m\/s\.?\s*/i, '').replace(/[^a-z0-9]/g, '');
                        const def = (c.id && defMap.get(c.id)) || (c.name && defMap.get(c.name.toLowerCase().trim())) || defMap.get(cleanName);
                        if (def) {
                            if (!c.pan && def.pan) c.pan = def.pan;
                            if (!c.gstin && def.gstin) c.gstin = def.gstin;
                            if (!c.bankName && def.bankName) c.bankName = def.bankName;
                            if (!c.bankAccountNo && def.bankAccountNo) c.bankAccountNo = def.bankAccountNo;
                            if (!c.bankIfsc && def.bankIfsc) c.bankIfsc = def.bankIfsc;
                            if (!c.bankAccountName && def.bankAccountName) c.bankAccountName = def.bankAccountName;
                            if (!c.workOrderNo && def.workOrderNo) c.workOrderNo = def.workOrderNo;
                            if (!c.workOrderDate && def.workOrderDate) c.workOrderDate = def.workOrderDate;
                        }
                    });
                }
                if (parsed.selectedContractorId) this.selectedContractorId = parsed.selectedContractorId;
                if (parsed.pctStage1 !== undefined) this.pctStage1 = parsed.pctStage1;
                if (parsed.pctStage2 !== undefined) this.pctStage2 = parsed.pctStage2;
                if (parsed.pctStage3 !== undefined) this.pctStage3 = parsed.pctStage3;
                if (parsed.locations && Array.isArray(parsed.locations) && parsed.locations.length > 0) {
                    this.locations = parsed.locations;
                }
                if (parsed.activityLocations && typeof parsed.activityLocations === 'object') this.activityLocations = parsed.activityLocations;
                if (parsed.activities && typeof parsed.activities === 'object') {
                    this.activities = parsed.activities;
                    // Only initialize an activity if it is completely missing in saved state
                    if (typeof defaultActivities !== 'undefined') {
                        Object.keys(defaultActivities).forEach(k => {
                            if (!this.activities[k] || !Array.isArray(this.activities[k].materials) || this.activities[k].materials.length === 0) {
                                this.activities[k] = JSON.parse(JSON.stringify(defaultActivities[k]));
                            }
                        });
                    }
                    // Ensure all materials have valid sapItems without modifying existing mappings
                    Object.keys(this.activities).forEach(k => {
                        const act = this.activities[k];
                        if (act && act.materials) {
                            act.materials.forEach((m, idx) => {
                                if (!m.sapItems || !m.sapItems.length || !m.sapItems[0].code) {
                                    if (typeof this.ensureMaterialSap === 'function') {
                                        this.ensureMaterialSap(m, idx);
                                    }
                                }
                            });
                        }
                    });
                    // Saved activity mappings are user data. Never replace them with defaults.
                }
                // Navigation belongs to this browser; an older cloud bill must not change it.
                let lastPoleSheet = '';
                try { lastPoleSheet = localStorage.getItem('billing_selected_pole_schedule_key') || ''; } catch(e) {}
                if (lastPoleSheet || parsed.selectedPoleScheduleKey) this.selectedPoleScheduleKey = lastPoleSheet || parsed.selectedPoleScheduleKey;
                if (parsed.poleScheduleSubTab) this.poleScheduleSubTab = parsed.poleScheduleSubTab;
                if (parsed.poleScheduleLocations && typeof parsed.poleScheduleLocations === 'object') this.poleScheduleLocations = parsed.poleScheduleLocations;
                if (parsed.poleScheduleQuantities && typeof parsed.poleScheduleQuantities === 'object') this.poleScheduleQuantities = parsed.poleScheduleQuantities;
                this.poleScheduleConcretingSettings = (parsed.poleScheduleConcretingSettings && typeof parsed.poleScheduleConcretingSettings === 'object') ? parsed.poleScheduleConcretingSettings : {};
                if (parsed.poleSchedules && typeof parsed.poleSchedules === 'object') {
                    this.poleSchedules = parsed.poleSchedules;
                }
                // Only initialize a schedule if it is completely missing in saved state — never overwrite user modifications
                if (typeof defaultPoleSchedules !== 'undefined') {
                    if (!this.poleSchedules || typeof this.poleSchedules !== 'object') this.poleSchedules = {};
                    Object.keys(defaultPoleSchedules).forEach(k => {
                        if (!this.poleSchedules[k] || !Array.isArray(this.poleSchedules[k].materials) || this.poleSchedules[k].materials.length === 0) {
                            this.poleSchedules[k] = JSON.parse(JSON.stringify(defaultPoleSchedules[k]));
                        }
                    });
                }

                // Preserve saved SAP codes, descriptions and activity links in every schedule.
                if (parsed.masterAbstractList && Array.isArray(parsed.masterAbstractList) && parsed.masterAbstractList.length > 0) {
                    this.masterAbstractList = parsed.masterAbstractList;
                }
                if (parsed.activityQuantities && typeof parsed.activityQuantities === 'object') {
                    this.activityQuantities = parsed.activityQuantities;
                }
                if (parsed.invoiceData && typeof parsed.invoiceData === 'object') {
                    this.invoiceData = parsed.invoiceData;
                    if (this.invoiceData.feederName === '11 KV Yenapur, Gogaon') {
                        this.invoiceData.feederName = '';
                    }
                }
                // Contractor name suraksha - agar khali ya default CONTRACTOR hai toh active firm se bharo
                if (this.invoiceData && (!this.invoiceData.contractorName || this.invoiceData.contractorName === 'CONTRACTOR' || this.invoiceData.contractorName === 'M/s CONTRACTOR')) {
                    const firm = (this.contractorsList || []).find(c => c.id === this.selectedContractorId);
                    if (firm && firm.name) {
                        this.invoiceData.contractorName = firm.name.startsWith('M/s') ? firm.name : `M/s ${firm.name}`;
                    } else if (this.projectMeta && this.projectMeta.contractorName) {
                        this.invoiceData.contractorName = this.projectMeta.contractorName;
                    }
                }
                if (this.selectedContractorId && this.selectedContractorId !== 'custom') {
                    const activeFirm = (this.contractorsList || []).find(c => c.id === this.selectedContractorId || (c.id && c.id.startsWith(this.selectedContractorId)));
                    if (activeFirm && this.invoiceData) {
                        if (!this.invoiceData.contractorPan && activeFirm.pan) this.invoiceData.contractorPan = activeFirm.pan;
                        if (!this.invoiceData.contractorGstin && activeFirm.gstin) this.invoiceData.contractorGstin = activeFirm.gstin;
                        if (!this.invoiceData.bankName && activeFirm.bankName) this.invoiceData.bankName = activeFirm.bankName;
                        if (!this.invoiceData.bankAccountNo && activeFirm.bankAccountNo) this.invoiceData.bankAccountNo = activeFirm.bankAccountNo;
                        if (!this.invoiceData.bankIfsc && activeFirm.bankIfsc) this.invoiceData.bankIfsc = activeFirm.bankIfsc;
                        if (!this.invoiceData.bankAccountName && activeFirm.bankAccountName) this.invoiceData.bankAccountName = activeFirm.bankAccountName;
                        if (!this.invoiceData.workOrderNo && activeFirm.workOrderNo) this.invoiceData.workOrderNo = String(activeFirm.workOrderNo);
                    }
                }
                // Normalize existing invoice item descriptions to "Activity [k] : ..."
                if (this.invoiceData && Array.isArray(this.invoiceData.items)) {
                    // If invoice has real activities/items, clean out any leftover blank rows
                    const hasRealItems = this.invoiceData.items.some(it => it.actKey || (it.desc && it.desc.trim()) || (it.amount && Number(it.amount) > 0));
                    if (hasRealItems && this.invoiceData.items.length > 1) {
                        this.invoiceData.items = this.invoiceData.items.filter(it => {
                            const isBlank = !it.actKey && (!it.desc || !it.desc.trim()) && (!it.amount || Number(it.amount) === 0);
                            return !isBlank;
                        });
                        this.invoiceData.items.forEach((it, idx) => { it.srNo = (idx + 1).toString(); });
                    }

                    this.invoiceData.items.forEach(it => {
                        const k = it.actKey || (typeof this.keyOfInvoiceItem === 'function' ? this.keyOfInvoiceItem(it) : ((it.desc && /^(?:Activity\s+)?([A-Za-z0-9]+)\s*:/i.test(it.desc)) ? it.desc.match(/^(?:Activity\s+)?([A-Za-z0-9]+)\s*:/i)[1] : ''));
                        if (k && this.activities && this.activities[k]) {
                            it.actKey = k;
                            if (typeof this.getActivityInvoiceDescription === 'function') {
                                it.desc = this.getActivityInvoiceDescription(k);
                            }
                        }
                    });
                }
                if (parsed.mappingLocks && typeof parsed.mappingLocks === 'object') {
                    this.mappingLocks = { rate: parsed.mappingLocks.rate !== false, sap: parsed.mappingLocks.sap !== false, qty: parsed.mappingLocks.qty !== false };
                }
                if (parsed.mappingRoundMode) {
                    this.mappingRoundMode = parsed.mappingRoundMode;
                    try { localStorage.setItem('lk_billing_mapping_round_mode', this.mappingRoundMode); } catch(e) {}
                }
            } catch (e) {
                console.error('Error loading stored state', e);
            }
        }
        // Winning copy me catalog nahi tha — par is PC ke localStorage me saved hai to
        // wo prefer karo (cloud ko apni koi opinion hi nahi isi key par).
        if (this._loadedHasCatalog === false && localRaw) {
            try {
                const lpCat = JSON.parse(localRaw);
                if (lpCat && Array.isArray(lpCat.sapMaterialsMaster) && lpCat.sapMaterialsMaster.length) {
                    this.sapMaterialsMaster = lpCat.sapMaterialsMaster;
                    this._loadedHasCatalog = true;
                }
            } catch(e) {}
        }
        // Catalog cloud/local dono me naya tha (pehli baar online hua) — bundled defaults seed karke push karo
        if (raw && this._loadedHasCatalog === false && Array.isArray(this.sapMaterialsMaster) && this.sapMaterialsMaster.length) {
            try { this.scheduleMappingSync(); } catch(e) {}
        }
        this.initDefaultSampleQuantities();
        this.normalizeAllContractorBanks();
        this.checkAndApplyAutoGstRule();
        if (this.invoiceData && this.invoiceData.autoSync) {
            this.updateSyncTaxInvoiceFromActivities();
        }
        this._syncRetryCount = 0;
        if (this._syncRetryTimer) { clearTimeout(this._syncRetryTimer); this._syncRetryTimer = null; }
        this._loadingContractorMapping = false;
        if (typeof this.initializeContractorMappings === 'function') {
            this.initializeContractorMappings();
            if (this.contractorMappingId()) this.loadContractorMapping(this.contractorMappingId());
        }
    },
    initDefaultSampleQuantities() {
        Object.keys(this.activities).forEach(k => {
            this.initQuantitiesForActivity(k);
        });
    },
};
