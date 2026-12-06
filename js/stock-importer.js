/**
 * @file Stock Importer Module
 * @description In-browser parser and manager for stock Excel, CSV and ZIP files.
 * Parses 150k+ transactions in seconds using SheetJS, consolidates multiple
 * work orders per contractor, and persists custom stock to IndexedDB.
 *
 * @module StockImporterModule
 * @since v2.0
 */

window.StockImporterModule = {
    stockFileExtension(name) {
        return String(name || '').toLowerCase().match(/\.(xlsx|xls|xlsb|csv|zip)$/)?.[1] || '';
    },

    async parseStockFile(file, opts = {}) {
        const extension = this.stockFileExtension(file.name);
        if (!extension) throw new Error('Supported stock formats: .xlsx, .xls, .xlsb, .csv, .zip');
        const maxBytes = 128 * 1024 * 1024;
        if (file.size > maxBytes) throw new Error('Stock file exceeds the 128 MB upload limit.');
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length > maxBytes) throw new Error('Stock file exceeds the 128 MB upload limit.');
        if (extension !== 'zip') return this.parseStockExcel(bytes, { ...opts, fileName: file.name });
        this.validateStockZip(bytes);
        if (!window.JSZip) throw new Error('ZIP reader could not load. Refresh the page and upload again.');
        const zip = await window.JSZip.loadAsync(bytes);
        const files = Object.values(zip.files).filter(entry => !entry.dir && !/(^|\/)__MACOSX\/|(^|\/)(?:\._|~\$)/.test(entry.name) && /\.(xlsx|xls|xlsb|csv)$/i.test(entry.name));
        const books = files.filter(entry => !/\.csv$/i.test(entry.name));
        if (!files.length) throw new Error('No .xlsx, .xls, .xlsb or .csv stock file was found in the ZIP.');
        if (books.length) {
            if (files.length !== 1) throw new Error('Include one stock workbook in the ZIP. Multiple stock files cannot be merged automatically.');
            const contents = await books[0].async('uint8array');
            return this.parseStockExcel(contents, { ...opts, fileName: books[0].name });
        }
        const mapping = files.filter(entry => /sapcode/i.test(entry.name.split('/').pop().replace(/[^a-z0-9]/gi, '')));
        const stocks = files.filter(entry => !mapping.includes(entry));
        if (stocks.length !== 1 || mapping.length > 1) throw new Error('Include one stock CSV and optionally one SAP Code.csv in the ZIP.');
        const workbook = { SheetNames: [], Sheets: {} };
        for (const entry of [stocks[0], ...mapping]) {
            const parsed = this.readStockWorkbook(await entry.async('uint8array'), entry.name);
            const name = mapping.includes(entry) ? 'SAP Code' : 'Stock';
            workbook.SheetNames.push(name); workbook.Sheets[name] = parsed.Sheets[parsed.SheetNames[0]];
        }
        return this.parseStockWorkbook(workbook, opts);
    },

    validateStockZip(bytes) {
        // Bound expanded files before inflating an archive. Standard ZIP only;
        // nested workbooks retain their own file format and column positions.
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let end = -1;
        for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset--) {
            if (view.getUint32(offset, true) === 0x06054b50 && offset + 22 + view.getUint16(offset + 20, true) === bytes.length) { end = offset; break; }
        }
        if (end < 0) throw new Error('Invalid ZIP file. Create a new ZIP containing the stock file and upload it again.');
        const count = view.getUint16(end + 10, true), size = view.getUint32(end + 12, true);
        let cursor = view.getUint32(end + 16, true), expanded = 0;
        const limit = cursor + size;
        if (count > 128 || limit > end || size === 0xffffffff || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('ZIP is too large or uses an unsupported archive format.');
        for (let index = 0; index < count; index++) {
            if (cursor + 46 > limit || view.getUint32(cursor, true) !== 0x02014b50) throw new Error('Invalid ZIP directory.');
            const bytes = view.getUint32(cursor + 24, true);
            expanded += bytes;
            if (bytes > 128 * 1024 * 1024 || expanded > 256 * 1024 * 1024) throw new Error('ZIP expanded size exceeds the stock import limit.');
            if (view.getUint16(cursor + 8, true) & 1) throw new Error('Password-protected ZIP is not supported.');
            cursor += 46 + view.getUint16(cursor + 28, true) + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
        }
        if (cursor !== limit) throw new Error('Invalid ZIP directory length.');
    },
    normContractorName(n) {
        if (!n) return '';
        return String(n)
            .toLowerCase()
            .replace(/^m\/s\.?\s*/i, '')
            .replace(/\(.*?\)/g, '')
            .replace(/[^a-z0-9]/g, '')
            .trim();
    },

    normRawKey(n) {
        if (!n) return '';
        return String(n)
            .toLowerCase()
            .replace(/^m\/s\.?\s*/i, '')
            .replace(/[^a-z0-9]/g, '')
            .trim();
    },

    normStem(s) {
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
    },

    parseStockQuantity(value) {
        let text = String(value ?? '').trim().replace(/[\s,]/g, '');
        if (/^\(.*\)$/.test(text)) text = '-' + text.slice(1, -1);
        const number = Number(text);
        return Number.isFinite(number) ? number : 0;
    },

    parseDateToYmd(val) {
        if (!val) return '';
        if (typeof val === 'string') {
            const s = val.trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
            const m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
            if (m) {
                return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
            }
        }
        const n = Number(val);
        if (!isNaN(n) && n > 30000 && n < 70000) {
            const ms = Math.round((n - 25569) * 86400 * 1000);
            const d = new Date(ms);
            if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
        }
        if (val instanceof Date && !isNaN(val.getTime())) {
            return val.toISOString().slice(0, 10);
        }
        return '';
    },

    /**
     * Parses an uploaded Excel ArrayBuffer into the standard ContractorSapStock object.
     * @param {ArrayBuffer} arrayBuffer
     * @param {Object} [opts={}]
     * @returns {Object} Standard ContractorSapStock data structure
     */
    parseStockExcel(arrayBuffer, opts = {}) {
        return this.parseStockWorkbook(this.readStockWorkbook(arrayBuffer, opts.fileName || 'stock.xlsx'), opts);
    },

    readStockWorkbook(arrayBuffer, name) {
        if (typeof XLSX === 'undefined') {
            throw new Error('XLSX parser library is not loaded. Please check your internet connection and refresh.');
        }

        // 🛡️ High-performance Uint8Array slice + memory-optimized flags to prevent V8 "Invalid string length"
        const u8 = (arrayBuffer instanceof Uint8Array) ? arrayBuffer : new Uint8Array(arrayBuffer);
        return XLSX.read(u8, {
            type: 'array',
            ...(/\.csv$/i.test(name) ? { raw: true, codepage: 65001 } : {}),
            cellText: false,     // Critical: Do NOT generate formatted string (.w) for millions of cells
            cellStyles: false,
            cellHTML: false,
            cellFormula: false,
            cellDates: false,
            cellNF: false
        });

    },

    parseStockWorkbook(wb, opts = {}) {
        const sheetNames = wb.SheetNames || [];
        if (sheetNames.length === 0) {
            throw new Error('The uploaded stock file contains no worksheets.');
        }

        const sapCodeSheetName = sheetNames.find(s => s.toLowerCase().replace(/[^a-z0-9]/g, '').includes('sapcode'));
        let txnSheetName = sheetNames.find(s => {
            if (s === sapCodeSheetName) return false;
            const clean = s.toLowerCase().replace(/[^a-z0-9]/g, '');
            return clean.includes('sheet1') || clean.includes('stock') || clean.includes('issue') || clean.includes('transaction');
        });

        const hasMasterMapping = !!((typeof window !== 'undefined' && window.MasterSapCodeMapping) || (typeof global !== 'undefined' && global.MasterSapCodeMapping));

        // Auto-detect SAP transaction layout: if txnSheetName not found by name, check if first sheet has Doc Header (Col P) & Material (Col I)
        if (!txnSheetName && sheetNames.length > 0) {
            const firstWs = wb.Sheets[sheetNames[0]];
            if (firstWs && (firstWs['P2'] || firstWs['P3'] || firstWs['P4']) && (firstWs['I2'] || firstWs['I3'] || firstWs['I4'])) {
                txnSheetName = sheetNames[0];
            }
        }

        // If we have a transaction sheet AND (we have an embedded SAP Code sheet OR preloaded MasterSapCodeMapping)
        txnSheetName = txnSheetName || sheetNames.find(name => name !== sapCodeSheetName);
        const sheet = wb.Sheets[txnSheetName];
        const header = address => String(sheet?.[address]?.v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const fullSapLayout = /material|sapcode/.test(header('I1')) && /header|workorder/.test(header('P1'));
        if (fullSapLayout && !sapCodeSheetName && !hasMasterMapping) throw new Error('SAP mapping not found. Include a SAP Code sheet/CSV or save contractor mapping first.');
        if (txnSheetName && fullSapLayout && (sapCodeSheetName || hasMasterMapping)) {
            return this.parseFullSapDump(wb, sapCodeSheetName, txnSheetName);
        } else {
            return this.parseGenericStockSheet(wb, txnSheetName || sheetNames[0], opts);
        }
    },

    /**
     * Format 1: Full SAP Dump with "SAP Code" (contractor mappings) and "Sheet1" (transactions)
     */
    parseFullSapDump(wb, sapCodeSheetName, txnSheetName) {
        const groups = {};
        const dhToGroupKey = {};
        const woToGroupKey = {};

        // 1. Pre-seed mapping from permanent MasterSapCodeMapping (extracted from SAP Code sheet)
        const master = (typeof window !== 'undefined' && window.MasterSapCodeMapping) || (typeof global !== 'undefined' && global.MasterSapCodeMapping);
        if (master && master.groups && master.dhToGroupKey) {
            Object.assign(dhToGroupKey, master.dhToGroupKey);
            if (master.woToGroupKey) Object.assign(woToGroupKey, master.woToGroupKey);
            for (const [k, g] of Object.entries(master.groups)) {
                groups[k] = {
                    key: g.key,
                    displayName: g.displayName,
                    vendorCode: g.vendorCode || '',
                    wos: new Set(g.wos || []),
                    dhs: new Set(g.dhs || []),
                    rawNorms: new Set(g.rawNorms || [])
                };
            }
        }

        // 2. If uploaded file also includes "SAP Code" sheet, read and augment/override mappings
        if (sapCodeSheetName && wb.Sheets && wb.Sheets[sapCodeSheetName]) {
            const sapWs = wb.Sheets[sapCodeSheetName];
            let sapRangeEnd = 500;
            if (sapWs['!ref']) {
                const range = XLSX.utils.decode_range(sapWs['!ref']);
                sapRangeEnd = Math.min(range.e.r + 1, 3000);
            }

            for (let r = 4; r <= sapRangeEnd; r++) {
                const vendorCell = sapWs['B' + r];
                const dhCell = sapWs['C' + r];
                const nameCell = sapWs['D' + r];

                const vendor = vendorCell ? String(vendorCell.v).trim() : '';
                const dh = dhCell ? String(dhCell.v).trim() : '';
                const name = nameCell ? String(nameCell.v).trim() : '';

                if (!dh && !name) continue;

                let key = this.normContractorName(name);
                if (!key && dh) {
                    const m = dh.match(/\b\d{8}\b/);
                    if (m && woToGroupKey[m[0]]) key = woToGroupKey[m[0]];
                }
                if (!key) continue;

                if (!groups[key]) {
                    groups[key] = {
                        key,
                        displayName: (name || dh).replace(/\n+/g, ' ').trim(),
                        vendorCode: vendor,
                        wos: new Set(),
                        dhs: new Set(),
                        rawNorms: new Set()
                    };
                }

                if (name) {
                    const cleanName = name.replace(/\n+/g, ' ').trim();
                    groups[key].rawNorms.add(this.normRawKey(cleanName));
                    groups[key].rawNorms.add(this.normContractorName(cleanName));
                    if (!groups[key].displayName || (groups[key].displayName.includes('(') && !cleanName.includes('('))) {
                        groups[key].displayName = cleanName;
                    }
                }

                if (vendor && !groups[key].vendorCode) {
                    groups[key].vendorCode = vendor;
                }

                if (dh) {
                    groups[key].dhs.add(dh);
                    dhToGroupKey[dh] = key;
                    const m = dh.match(/^\s*(\d{8})\s*$/);
                    if (m) {
                        groups[key].wos.add(m[1]);
                        woToGroupKey[m[1]] = key;
                        dhToGroupKey[m[1]] = key;
                    }
                }
            }
        }

        const s1 = wb.Sheets[txnSheetName];
        if (!s1) throw new Error(`Transaction sheet "${txnSheetName}" could not be opened.`);

        let txnRangeEnd = 200000;
        if (s1['!ref']) {
            const range = XLSX.utils.decode_range(s1['!ref']);
            txnRangeEnd = range.e.r + 1;
        }

        // Read Posting Date by header, never substitute Document Date.
        let postingDateCol = '';
        for (let c = 0; c <= XLSX.utils.decode_range(s1['!ref'] || 'A1:P1').e.c; c++) {
            const col = XLSX.utils.encode_col(c);
            const header = String((s1[col + '1'] || {}).v || '').toLowerCase().replace(/[^a-z]/g, '');
            if (header === 'postingdate' || header === 'pstngdate' || header === 'budat') {
                postingDateCol = col;
                break;
            }
        }
        if (!postingDateCol) throw new Error('The stock file has no Posting Date column.');
        const groupMaterials = {};
        let matchedTxns = 0;

        for (let r = 2; r <= txnRangeEnd; r++) {
            const dhCell = s1['P' + r];
            const matCell = s1['I' + r];
            if (!dhCell || !matCell) continue;

            const dh = String(dhCell.v).trim();
            const mat = String(matCell.v).trim();
            if (!dh || !mat) continue;

            let key = dhToGroupKey[dh];
            if (!key) {
                const m = dh.match(/^\s*(\d{8})\s*$/);
                if (m && woToGroupKey[m[1]]) key = woToGroupKey[m[1]];
            }
            if (!key) continue;

            matchedTxns++;
            const descCell = s1['J' + r];
            const uomCell = s1['K' + r];
            const qtyCell = s1['L' + r];
            const dateCell = s1[postingDateCol + r];

            const desc = descCell ? String(descCell.v).trim() : mat;
            const uom = uomCell ? String(uomCell.v).trim() : 'No';
            const qty = qtyCell ? this.parseStockQuantity(qtyCell.v) : 0;
            const dt = this.parseDateToYmd(dateCell ? dateCell.v : null);

            if (!groupMaterials[key]) groupMaterials[key] = {};
            if (!groupMaterials[key][mat]) {
                groupMaterials[key][mat] = {
                    code: mat,
                    desc,
                    uom,
                    grossIssue: 0,
                    mrnReturn: 0,
                    issuedQty: 0,
                    daily: {}
                };
            }

            if (qty > 0) {
                groupMaterials[key][mat].grossIssue += qty;
            } else if (qty < 0) {
                groupMaterials[key][mat].mrnReturn += Math.abs(qty);
            }
            groupMaterials[key][mat].issuedQty += qty;

            if (!groupMaterials[key][mat].daily) groupMaterials[key][mat].daily = {};
            if (!groupMaterials[key][mat].daily[dt]) groupMaterials[key][mat].daily[dt] = [0, 0];
            if (qty > 0) {
                groupMaterials[key][mat].daily[dt][0] += qty;
            } else if (qty < 0) {
                groupMaterials[key][mat].daily[dt][1] += Math.abs(qty);
            }
        }

        return this.buildOutputRecord(groups, dhToGroupKey, groupMaterials, matchedTxns, sapCodeSheetName ? 'Full SAP Dump (with SAP Code sheet)' : 'SAP Transaction Dump (Master SAP Code Mapping)');
    },

    /**
     * Format 2: Generic / Single-Sheet Stock Summary
     */
    parseGenericStockSheet(wb, sheetName, opts = {}) {
        const ws = wb.Sheets[sheetName];
        if (!ws) throw new Error(`Worksheet "${sheetName}" could not be opened.`);

        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
        if (rows.length < 2) {
            throw new Error(`Sheet "${sheetName}" does not contain enough data rows.`);
        }

        let headerRowIdx = 0;
        let cNameCol = -1, woCol = -1, matCol = -1, descCol = -1, uomCol = -1, grossCol = -1, mrnCol = -1, netCol = -1, postingDateCol = -1;

        for (let r = 0; r < Math.min(rows.length, 10); r++) {
            const h = (rows[r] || []).map(cell => String(cell || '').toLowerCase().trim());
            postingDateCol = h.findIndex(c => ['postingdate', 'pstngdate', 'budat'].includes(c.replace(/[^a-z]/g, '')));
            cNameCol = h.findIndex(c => c.includes('contractor') || c.includes('vendor') || c.includes('party') || c.includes('firm'));
            woCol = h.findIndex(c => c.includes('work order') || c.includes('wo') || c.includes('order no') || c.includes('doc header') || c.includes('header text'));
            matCol = h.findIndex(c => 
                c.includes('material') || 
                c.includes('sap code') || 
                c.includes('item code') || 
                c.includes('mat code') || 
                c.includes('row label') || 
                c.includes('item no') || 
                c.includes('mat no') || 
                c === 'code' || 
                c === 'item' || 
                c === 'material'
            );
            descCol = h.findIndex(c => c.includes('description') || c.includes('item name') || c.includes('particular') || c.includes('details'));
            uomCol = h.findIndex(c => c.includes('unit') || c.includes('uom'));
            
            // Net Issue column
            netCol = h.findIndex(c => 
                c.includes('net issue') || 
                c.includes('net qty') || 
                c.includes('net quantity') || 
                c.includes('total net') || 
                c.includes('balance issue') ||
                c === 'net' ||
                c === 'net issue'
            );

            // Gross Issue column
            grossCol = h.findIndex(c => 
                (c.includes('gross') && (c.includes('issue') || c.includes('qty'))) ||
                c.includes('issue qty') ||
                c.includes('issued qty') ||
                c.includes('issue quantity') ||
                c.includes('issued quantity') ||
                c.includes('total issue') ||
                c.includes('dispatched') ||
                c === 'issue' ||
                c === 'issued' ||
                c === 'gross'
            );

            // MRN / Return column
            mrnCol = h.findIndex(c => 
                c.includes('mrn') || 
                c.includes('return') || 
                c.includes('returned') || 
                c.includes('site return')
            );

            // Fallback quantity if neither gross nor net matched
            if (grossCol === -1 && netCol === -1) {
                const genericQty = h.findIndex(c => 
                    c.includes('qty') || 
                    c.includes('quantity') || 
                    c.includes('total') || 
                    c.includes('stock')
                );
                if (genericQty !== -1) {
                    grossCol = genericQty;
                    netCol = genericQty;
                }
            }

            if (matCol !== -1 && (grossCol !== -1 || netCol !== -1)) {
                headerRowIdx = r;
                break;
            }
        }

        if (matCol === -1) {
            throw new Error('Could not identify Material Code column in uploaded sheet. Please ensure headers like "Material", "Issue", "MRN", "Net Issue" exist.');
        }

        const fallbackName = opts.activeContractorName || 'Uploaded Stock';
        const fallbackWo = opts.activeWorkOrderNo || '';
        const fallbackId = opts.activeContractorId || '';

        const groups = {};
        const dhToGroupKey = {};
        const groupMaterials = {};
        let matchedTxns = 0;

        for (let r = headerRowIdx + 1; r < rows.length; r++) {
            const row = rows[r];
            if (!row || row.length === 0) continue;

            let mat = String(row[matCol] !== undefined ? row[matCol] : '').trim();
            mat = mat.replace(/\.0+$/, '');
            if (!mat || mat.toLowerCase() === 'total' || mat.toLowerCase() === 'sum') continue;

            const rowName = cNameCol !== -1 ? String(row[cNameCol] || '').trim() : '';
            const activeRow = cNameCol === -1 || this.normContractorName(rowName) === this.normContractorName(opts.activeContractorName);
            const wo = woCol !== -1 ? String(row[woCol] || '').trim() : (activeRow ? fallbackWo : '');
            const master = window.MasterSapCodeMapping;
            const mappedKey = master?.dhToGroupKey?.[wo] || master?.woToGroupKey?.[wo];
            const mappedName = mappedKey && (master.groups?.[mappedKey]?.displayName || mappedKey);
            const name = cNameCol !== -1 ? rowName : (mappedName || fallbackName);
            const desc = descCol !== -1 ? String(row[descCol] || '').trim() : mat;
            const uom = uomCol !== -1 ? String(row[uomCol] || '').trim() : 'No';

            let gross = grossCol !== -1 ? this.parseStockQuantity(row[grossCol]) : 0;
            let mrn = mrnCol !== -1 ? this.parseStockQuantity(row[mrnCol]) : 0;
            let net = netCol !== -1 ? this.parseStockQuantity(row[netCol]) : (gross - mrn);
            if (gross < 0 && mrnCol === -1 && (netCol === -1 || netCol === grossCol)) { mrn = -gross; gross = 0; }

            if (grossCol === -1 && netCol !== -1) gross = net + mrn;

            const key = this.normContractorName(name) || 'uploadedstock';
            const useActiveIdentity = (!mappedName && cNameCol === -1) || key === this.normContractorName(opts.activeContractorName);
            if (!groups[key]) {
                const rawNormsSet = new Set([this.normRawKey(name), key]);
                if (fallbackId && useActiveIdentity) {
                    rawNormsSet.add(fallbackId.toLowerCase().replace(/[^a-z0-9]/g, ''));
                }
                if (opts.activeContractorName && useActiveIdentity) {
                    rawNormsSet.add(this.normContractorName(opts.activeContractorName));
                    rawNormsSet.add(this.normRawKey(opts.activeContractorName));
                }
                groups[key] = {
                    key,
                    displayName: name,
                    vendorCode: '',
                    wos: new Set(),
                    dhs: new Set(),
                    rawNorms: rawNormsSet
                };
            }

            if (wo) {
                groups[key].dhs.add(wo);
                dhToGroupKey[wo] = key;
                const m = wo.match(/\b\d{8}\b/);
                if (m) {
                    groups[key].wos.add(m[0]);
                    dhToGroupKey[m[0]] = key;
                }
            } else if (fallbackWo && useActiveIdentity) {
                groups[key].dhs.add(fallbackWo);
                dhToGroupKey[fallbackWo] = key;
                const m = fallbackWo.match(/\b\d{8}\b/);
                if (m) {
                    groups[key].wos.add(m[0]);
                    dhToGroupKey[m[0]] = key;
                }
            }

            if (!groupMaterials[key]) groupMaterials[key] = {};
            if (!groupMaterials[key][mat]) {
                groupMaterials[key][mat] = {
                    code: mat,
                    desc,
                    uom,
                    grossIssue: 0,
                    mrnReturn: 0,
                    issuedQty: 0
                };
            }

            groupMaterials[key][mat].grossIssue += gross;
            groupMaterials[key][mat].mrnReturn += mrn;
            groupMaterials[key][mat].issuedQty += net;
            if (postingDateCol !== -1) {
                const dt = this.parseDateToYmd(row[postingDateCol]);
                const item = groupMaterials[key][mat];
                if (!item.daily) item.daily = {};
                if (!item.daily[dt]) item.daily[dt] = [0, 0];
                item.daily[dt][0] += gross;
                item.daily[dt][1] += mrn;
            }
            matchedTxns++;
        }

        return this.buildOutputRecord(groups, dhToGroupKey, groupMaterials, matchedTxns, 'Generic Stock Summary');
    },

    buildOutputRecord(groups, dhToGroupKey, groupMaterials, matchedTxns, source) {
        const outputData = {
            meta: {
                uploadedAt: new Date().toISOString(),
                source,
                matchedTxns,
                contractorsWithIssues: Object.keys(groupMaterials).length,
                consolidatedWorkOrders: Object.keys(dhToGroupKey).length
            },
            byDocHeader: {},
            byContractorNorm: {}
        };

        for (const [key, mats] of Object.entries(groupMaterials)) {
            const g = groups[key] || {};
            const cleanMats = {};
            let totalGross = 0;
            let totalMrn = 0;
            let totalNet = 0;

            for (const [code, item] of Object.entries(mats)) {
                const gross = Math.round(item.grossIssue * 1000) / 1000;
                const mrn = Math.round(item.mrnReturn * 1000) / 1000;
                const net = Math.round(item.issuedQty * 1000) / 1000;

                if (gross !== 0 || mrn !== 0 || net !== 0) {
                    const sortedDates = Object.keys(item.daily || {}).sort();
                    const txns = sortedDates.map(d => [
                        d,
                        Math.round(item.daily[d][0] * 1000) / 1000,
                        Math.round(item.daily[d][1] * 1000) / 1000
                    ]);

                    cleanMats[code] = {
                        code: item.code,
                        desc: item.desc,
                        uom: item.uom,
                        grossIssue: gross,
                        mrnReturn: mrn,
                        netIssue: net,
                        issuedQty: net,
                        txns: txns
                    };
                    totalGross += gross;
                    totalMrn += mrn;
                    totalNet += net;
                }
            }

            if (Object.keys(cleanMats).length > 0) {
                const wosArray = Array.from(g.wos || []);
                const dhsArray = Array.from(g.dhs || []);
                const docHeaderDisplay = wosArray.length > 0 ? wosArray.join(', ') : (dhsArray[0] || '');

                const cRecord = Object.freeze({
                    docHeader: docHeaderDisplay,
                    allWorkOrders: wosArray,
                    vendorCode: g.vendorCode || '',
                    contractorName: g.displayName || '',
                    materialCount: Object.keys(cleanMats).length,
                    totalGrossIssue: Math.round(totalGross * 1000) / 1000,
                    totalMrnReturn: Math.round(totalMrn * 1000) / 1000,
                    totalNetIssue: Math.round(totalNet * 1000) / 1000,
                    materials: cleanMats
                });

                outputData.byContractorNorm[key] = cRecord;
                if (g.rawNorms) {
                    g.rawNorms.forEach(rn => { outputData.byContractorNorm[rn] = cRecord; });
                }
                const stemKey = this.normStem(cRecord.contractorName || key);
                if (stemKey) outputData.byContractorNorm[stemKey] = cRecord;
                wosArray.forEach(wo => { outputData.byDocHeader[wo] = cRecord; });
                dhsArray.forEach(dh => { outputData.byDocHeader[dh] = cRecord; });
            }
        }

        for (const [dh, key] of Object.entries(dhToGroupKey)) {
            if (outputData.byContractorNorm[key] && !outputData.byDocHeader[dh]) {
                outputData.byDocHeader[dh] = outputData.byContractorNorm[key];
            }
        }

        // Freeze root structures to avoid Vue 2 deep-reactivity traversal freezes
        Object.freeze(outputData.byContractorNorm);
        Object.freeze(outputData.byDocHeader);
        Object.freeze(outputData);

        return outputData;
    },

    // ─── VUE METHODS (merged into allMethods) ─────────────────────────
    async handleStockFileUpload(e) {
        const file = e && e.target && e.target.files && e.target.files[0];
        if (!file) return;
        if (e.target) e.target.value = '';

        const name = file.name || 'file.xlsx';
        if (!window.StockImporterModule.stockFileExtension(name)) {
            this.showToast('Upload .xlsx, .xls, .xlsb, .csv or .zip stock file', 'Alert');
            return;
        }

        // Keep the File in the callback: the input has already been cleared.
        if (typeof this.checkAdminAccess === 'function' && !this.checkAdminAccess(() =>
            this.handleStockFileUpload({ target: { files: [file], value: '' } }))) return;

        this.stockUploading = true;
        this.showToast('Reading and parsing stock file: ' + name + ' (Please wait)...', '⏳');
        await new Promise(r => setTimeout(r, 100));

        try {
            const activeContractorName = this.selectedContractorName || (this.invoiceData && this.invoiceData.contractorName) || '';
            const activeContractorId = this.selectedContractorId || '';
            const activeWorkOrderNo = (this.invoiceData && this.invoiceData.workOrderNo) || (this.projectMeta && this.projectMeta.workOrderNo) || '';

            const stockData = await window.StockImporterModule.parseStockFile(file, {
                activeContractorName,
                activeContractorId,
                activeWorkOrderNo
            });
            if (!stockData?.meta?.matchedTxns) throw new Error('No material rows recognized; previous stock was retained');

            if (!window.DefaultContractorSapStock && window.ContractorSapStock) {
                window.DefaultContractorSapStock = window.ContractorSapStock;
            }

            if (typeof BillingStorage !== 'undefined') {
                const backup = await BillingStorage.setItem('billing_custom_sap_stock', stockData);
                if (!backup.saved) throw new Error('Local backup failed; stock was not sent online');
            }
            if (window.BillingCloudDatasets) await window.BillingCloudDatasets.save('stockMaster', stockData, file);

            // 1. Auto-extract and merge ALL SAP materials from the uploaded file into sapMaterialsMaster
            let newMatsAdded = 0;
            if (stockData && stockData.byContractorNorm && Array.isArray(this.sapMaterialsMaster)) {
                const existingCodes = new Set(this.sapMaterialsMaster.map(s => String(s && s.code).trim()));
                Object.values(stockData.byContractorNorm).forEach(cRecord => {
                    if (cRecord && cRecord.materials) {
                        Object.values(cRecord.materials).forEach(m => {
                            const codeStr = String(m && m.code || '').trim();
                            if (codeStr && !existingCodes.has(codeStr)) {
                                existingCodes.add(codeStr);
                                this.sapMaterialsMaster.push({
                                    code: codeStr,
                                    desc: m.desc || codeStr,
                                    uom: m.uom || 'No'
                                });
                                newMatsAdded++;
                            }
                        });
                    }
                });
                if (newMatsAdded > 0) {
                    this.sapMaterialsMaster = [...this.sapMaterialsMaster];
                }
            }

            // 2. Auto-extract and merge ALL Contractors from uploaded file into contractorsList
            let newContsAdded = 0;
            if (stockData && stockData.byContractorNorm && Array.isArray(this.contractorsList)) {
                const existingContKeys = new Set((this.contractorsList || []).map(c => window.StockImporterModule.normContractorName(c.name || c.id)));
                Object.values(stockData.byContractorNorm).forEach(cRecord => {
                    if (cRecord && cRecord.contractorName) {
                        const key = window.StockImporterModule.normContractorName(cRecord.contractorName);
                        if (key && !existingContKeys.has(key)) {
                            existingContKeys.add(key);
                            const newCont = {
                                id: key,
                                name: cRecord.contractorName,
                                pan: '',
                                gstin: '',
                                bankAccountName: cRecord.contractorName,
                                bankAccountNo: '',
                                bankIfsc: '',
                                bankName: '',
                                workOrderNo: cRecord.docHeader || '',
                                workOrderDate: '',
                                divisionName: '',
                                subDivName: '',
                                feederName: ''
                            };
                            this.contractorsList.push(newCont);
                            newContsAdded++;
                        }
                    }
                });
                if (newContsAdded > 0) {
                    this.contractorsList = [...this.contractorsList];
                }
            }

            window.ContractorSapStock = stockData;
            window.__customSapStock = stockData; // lazy default load ke aane par yahi restore rahega
            this.hasCustomStock = true;
            this.customStockMeta = stockData.meta;
            this.recoRevision = (this.recoRevision || 0) + 1;
            try {
                if (typeof this.syncDailyProgressContractorsList === 'function') {
                    this.syncDailyProgressContractorsList();
                }
            } catch (_) {}

            if (typeof this.saveToStorage === 'function') {
                this.saveToStorage();
            }

            if (!stockData || !stockData.meta || stockData.meta.matchedTxns === 0) {
                this.showToast('Warning: No items found in uploaded file. Please check Excel headers.', 'Alert');
                alert('Stock File Warning:\nNo material rows or quantities could be recognized in the uploaded Excel.\n\nPlease ensure your Excel has columns like:\n- Material (or SAP Code / Item Code)\n- Issue (or Issue Qty / Net Issue / Qty)');
                return;
            }

            this.$forceUpdate();
            const count = stockData.meta.contractorsWithIssues || Object.keys(stockData.byContractorNorm || {}).length;
            const extraMsg = [];
            if (newMatsAdded > 0) extraMsg.push(`${newMatsAdded} SAP codes added`);
            if (newContsAdded > 0) extraMsg.push(`${newContsAdded} contractors added`);
            const extraText = extraMsg.length ? ` (${extraMsg.join(', ')})` : '';
            this.showToast(`Stock Updated! ${count} contractors synced${extraText}.`, 'Check');
        } catch (err) {
            console.error('[StockUpload Error]:', err);
            if (/Admin verification required/i.test(err.message || '') && typeof this.openAdminModal === 'function') {
                this.isAdminElevated = false;
                this.openAdminModal(() => this.handleStockFileUpload({ target: { files: [file], value: '' } }));
            }
            this.showToast('Stock update failed: ' + (err.message || 'Unknown error'), 'Alert');
        } finally {
            this.stockUploading = false;
        }
    },

    onStockAsOnDateChange() {
        this.recoRevision = (this.recoRevision || 0) + 1;
        if (this.stockAsOnDate) {
            const disp = this.formatDisplayDate(this.stockAsOnDate);
            this.showToast(`📅 Stock filtered as-on ${disp}`, 'Check');
        }
    },

    formatDisplayDate(ymd) {
        if (!ymd) return '';
        const parts = String(ymd).split('-');
        if (parts.length === 3) {
            return `${parts[2]}-${parts[1]}-${parts[0]}`;
        }
        return ymd;
    },

    async resetStockDateAndDefault() {
        // User requested: Reset button should reset to current date (today) or latest date
        const today = (typeof this.todayDateStr === 'string' && this.todayDateStr) ? this.todayDateStr : new Date().toISOString().slice(0, 10);
        if (this.stockAsOnDate !== today) {
            this.stockAsOnDate = today;
            this.recoRevision = (this.recoRevision || 0) + 1;
            this.showToast('↺ Stock date reset to today (' + this.formatDisplayDate(today) + ')', 'Check');
        } else {
            this.stockAsOnDate = '';
            this.recoRevision = (this.recoRevision || 0) + 1;
            this.showToast('↺ Stock date filter cleared — Showing all latest stock', 'Check');
        }
    },

    async resetToDefaultStock() {
        if (!confirm('Are you sure you want to reset to the default built-in stock database?')) return;
        try {
            if (typeof BillingStorage !== 'undefined') {
                await BillingStorage.removeItem('billing_custom_sap_stock');
            }
            delete window.__customSapStock;
            window.__customSapStock = null;
            if (window.DefaultContractorSapStock) {
                window.ContractorSapStock = window.DefaultContractorSapStock;
            }
            this.hasCustomStock = false;
            this.customStockMeta = null;
            this.recoRevision = (this.recoRevision || 0) + 1;
            try {
                if (typeof this.syncDailyProgressContractorsList === 'function') {
                    this.syncDailyProgressContractorsList();
                }
            } catch (_) {}
            if (typeof this.saveToStorage === 'function') {
                this.saveToStorage();
            }
            this.$forceUpdate();
            this.showToast('Reset to default built-in stock database.', 'Check');
        } catch (e) {
            console.error('Reset stock error:', e);
        }
    }
};
