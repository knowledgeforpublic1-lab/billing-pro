/**
 * @file Unified Database Adapter (Firebase Firestore Primary + MongoDB Fallback)
 * @description Supports Google Firebase Firestore as primary cloud database with
 * seamless fallback to MongoDB during migration.
 * 
 * Environment Variables for Firebase:
 * - Option 1 (Recommended for Vercel): FIREBASE_SERVICE_ACCOUNT (full JSON string or path)
 * - Option 2 (Individual vars): FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
 * - Option 3 (Local dev): serviceAccountKey.json file in project root
 */

const fs = require('fs');
const path = require('path');
const { cert, initializeApp, getApps, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const mongoose = require('mongoose');

const log = {
    info: (ctx, msg) => console.log(`[${new Date().toISOString()}] [INFO] [${ctx}] ${msg}`),
    warn: (ctx, msg) => console.warn(`[${new Date().toISOString()}] [WARN] [${ctx}] ${msg}`),
    error: (ctx, msg, err) => console.error(`[${new Date().toISOString()}] [ERROR] [${ctx}] ${msg}`, err || ''),
};

let firestoreDb = null;
let mongoDb = null;
let mongoConnecting = null;
let activeProvider = null; // 'firebase' | 'mongodb' | null
let lastFirebaseError = null;

// Mongoose Schemas (for fallback / migration)
const billingStateSchema = new mongoose.Schema({
    dataId: { type: String, default: 'main-billing-state', unique: true },
    billNo: { type: String, default: '' },
    raNo: { type: String, default: '' },
    workOrderNo: { type: String, default: '' },
    taxableAmount: { type: Number, default: 0 },
    gstAmount: { type: Number, default: 0 },
    grandTotal: { type: Number, default: 0 },
    billDate: { type: String, default: '' },
    contractorName: { type: String, default: '' },
    projectName: { type: String, default: '' },
    isFinalized: { type: Boolean, default: false },
    stateData: { type: Object, required: true },
    rev: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now },
    createdAt: { type: Date, default: Date.now }
});
const MongoBillingState = mongoose.models.BillingState || mongoose.model('BillingState', billingStateSchema);

const reconciliationStateSchema = new mongoose.Schema({
    dataId: { type: String, default: 'main-reconciliation-state', unique: true },
    stateData: { type: Object, required: true },
    rev: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now }
});
const MongoReconciliationState = mongoose.models.ReconciliationState || mongoose.model('ReconciliationState', reconciliationStateSchema);

const defaultConfigSchema = new mongoose.Schema({
    key: { type: String, unique: true },
    data: { type: Object },
    updatedAt: { type: Date, default: Date.now }
});
const MongoDefaultConfig = mongoose.models.DefaultConfig || mongoose.model('DefaultConfig', defaultConfigSchema);

/**
 * Initialize Firebase Firestore
 */
function tryInitFirebase() {
    if (firestoreDb) return firestoreDb;

    const saEnv = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
    const projectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
    const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
    let privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').trim();

    let credential = null;

    // 1. Check raw JSON or file path in FIREBASE_SERVICE_ACCOUNT
    if (saEnv) {
        try {
            let parsed = null;
            let str = saEnv;
            // Handle if base64 encoded
            if (!str.startsWith('{') && !str.startsWith('"') && /^[A-Za-z0-9+/=]+$/.test(str.replace(/\s+/g, ''))) {
                try {
                    const decoded = Buffer.from(str, 'base64').toString('utf8');
                    if (decoded.trim().startsWith('{')) {
                        str = decoded.trim();
                    }
                } catch (e) { }
            }
            if (str.startsWith('"') && str.endsWith('"')) {
                try { str = JSON.parse(str); } catch (e) { }
            }
            if (typeof str === 'string' && str.startsWith('{')) {
                parsed = JSON.parse(str);
            } else if (typeof str === 'object' && str !== null) {
                parsed = str;
            }

            if (parsed && (parsed.project_id || parsed.projectId)) {
                const pid = parsed.project_id || parsed.projectId;
                const pkey = parsed.private_key || parsed.privateKey;
                const email = parsed.client_email || parsed.clientEmail;
                credential = cert({
                    projectId: pid,
                    clientEmail: email,
                    privateKey: pkey ? (pkey.includes('\\n') ? pkey.replace(/\\n/g, '\n') : pkey) : undefined
                });
                log.info('DB-INIT', 'Firebase credential loaded from FIREBASE_SERVICE_ACCOUNT JSON env');
            } else if (!parsed) {
                const p = path.isAbsolute(saEnv) ? saEnv : path.join(__dirname, '..', saEnv);
                if (fs.existsSync(p)) {
                    const saJson = JSON.parse(fs.readFileSync(p, 'utf8'));
                    credential = cert(saJson);
                    log.info('DB-INIT', `Firebase credential loaded from file: ${saEnv}`);
                }
            } else {
                lastFirebaseError = `FIREBASE_SERVICE_ACCOUNT JSON missing project_id or credentials. Keys found: ${Object.keys(parsed).join(', ')}`;
            }
        } catch (err) {
            lastFirebaseError = `Error parsing FIREBASE_SERVICE_ACCOUNT: ${err.message}`;
            log.error('DB-INIT', 'Error parsing FIREBASE_SERVICE_ACCOUNT', err);
        }
    }

    // 2. Check individual env variables
    if (!credential && projectId && clientEmail && privateKey) {
        try {
            if (privateKey.includes('\\n')) {
                privateKey = privateKey.replace(/\\n/g, '\n');
            }
            credential = cert({
                projectId,
                clientEmail,
                privateKey
            });
            log.info('DB-INIT', 'Firebase credential loaded from individual environment variables');
        } catch (err) {
            log.error('DB-INIT', 'Error initializing Firebase from individual env vars', err);
        }
    }

    // 3. Check default local files (for local dev)
    if (!credential) {
        const rootDir = path.join(__dirname, '..');
        const defaultFiles = ['serviceAccountKey.json', 'firebase-service-account.json', 'firebase-key.json'];
        try {
            const rootFiles = fs.readdirSync(rootDir);
            const sdkFile = rootFiles.find(f => f.includes('firebase-adminsdk') && f.endsWith('.json'));
            if (sdkFile && !defaultFiles.includes(sdkFile)) {
                defaultFiles.unshift(sdkFile);
            }
        } catch (e) { }

        for (const fname of defaultFiles) {
            const p = path.join(rootDir, fname);
            if (fs.existsSync(p)) {
                try {
                    const saJson = JSON.parse(fs.readFileSync(p, 'utf8'));
                    credential = cert(saJson);
                    log.info('DB-INIT', `Firebase credential loaded from local ${fname}`);
                    break;
                } catch (err) {
                    log.warn('DB-INIT', `Failed reading ${fname}`, err);
                }
            }
        }
    }

    // 4. Default Application Credentials (GCP environment)
    if (!credential && projectId) {
        try {
            credential = applicationDefault();
            log.info('DB-INIT', 'Firebase using applicationDefault credentials');
        } catch (e) { }
    }

    if (!credential) {
        if (!lastFirebaseError) {
            lastFirebaseError = 'No valid Firebase credential generated from environment or files.';
        }
        return null;
    }

    try {
        const app = getApps().length ? getApps()[0] : initializeApp({
            credential,
            databaseURL: process.env.FIREBASE_DATABASE_URL
        });
        const db = getFirestore(app);
        try {
            db.settings({ ignoreUndefinedProperties: true });
        } catch (e) { }
        firestoreDb = db;
        activeProvider = 'firebase';
        lastFirebaseError = null;
        log.info('DB-INIT', '✅ Connected to Google Firebase Firestore successfully');
        return firestoreDb;
    } catch (err) {
        lastFirebaseError = `Failed initializing Firestore: ${err.message}`;
        log.error('DB-INIT', 'Failed initializing Firebase Firestore', err);
        return null;
    }
}

/**
 * Connect to MongoDB fallback
 */
async function tryConnectMongo() {
    if (mongoDb && mongoose.connection.readyState === 1) return mongoDb;
    if (mongoConnecting) return mongoConnecting;
    const uri = process.env.MONGODB_URI;
    if (!uri) return null;

    mongoConnecting = (async () => { try {
        log.info('DB-INIT', 'Connecting to MongoDB Atlas (fallback)...');
        mongoDb = await mongoose.connect(uri, { family: 4 });
        activeProvider = 'mongodb';
        log.info('DB-INIT', 'Connected to MongoDB Atlas fallback successfully');
        return mongoDb;
    } catch (err) {
        log.error('DB-INIT', 'Failed connecting to MongoDB Atlas fallback', err);
        return null;
    } finally { mongoConnecting = null; } })();
    return mongoConnecting;
}

/**
 * Connect to database (Firebase preferred, MongoDB fallback)
 */
async function connect() {
    const fb = tryInitFirebase();
    if (fb) {
        if (process.env.BILLING_STORAGE_STAGING_PROJECT && fb.projectId !== process.env.BILLING_STORAGE_STAGING_PROJECT) throw Object.assign(new Error('Staging authority mismatch; production credentials cannot be used for staging'), { status: 503 });
        activeProvider = 'firebase';
        return { provider: 'firebase', db: fb };
    }
    if (process.env.BILLING_STORAGE_AUTHORITY === 'firestore' || process.env.BILLING_DRIVE_MODULES || process.env.BILLING_STORAGE_STAGING_PROJECT) {
        throw Object.assign(new Error('Firestore storage authority unavailable; writable Mongo fallback is disabled'), { status: 503 });
    }

    const mg = await tryConnectMongo();
    if (mg) {
        activeProvider = 'mongodb';
        return { provider: 'mongodb', db: mg };
    }

    activeProvider = null;
    throw new Error('No database configured. Set FIREBASE_SERVICE_ACCOUNT, FIREBASE_PROJECT_ID or MONGODB_URI.');
}

function getProvider() {
    if (firestoreDb) return 'firebase';
    if (mongoose.connection && mongoose.connection.readyState === 1) return 'mongodb';
    return activeProvider || 'none';
}

function getErrorHint(err) {
    const msg = (err && err.message ? err.message : String(err || ''));
    if (/No database configured/i.test(msg) || /FIREBASE_SERVICE_ACCOUNT/i.test(msg)) {
        return 'Firebase credentials missing. Configure FIREBASE_SERVICE_ACCOUNT or FIREBASE_PROJECT_ID.';
    }
    if (/private_key/i.test(msg) || /PEM/i.test(msg)) {
        return 'Invalid Firebase private key format. Check escaped newlines (\\n).';
    }
    if (/permission-denied|PERMISSION_DENIED/i.test(msg)) {
        return 'Firebase Firestore permission denied. Check service account roles and security rules.';
    }
    if (/MONGODB_URI env is not defined/.test(msg)) {
        return 'Database configuration missing. Set FIREBASE_SERVICE_ACCOUNT or MONGODB_URI.';
    }
    if (/bad auth|authentication failed/i.test(msg)) {
        return 'Database authentication failed. Check the configured credentials.';
    }
    return 'Database error — logs me pura error dekho';
}

// Threshold below Firestore 1MB document limit (safety margin for metadata & UTF-8)
const FIRESTORE_MAX_DOC_BYTES = 700000;

function storageEntity(collection, id) {
    const kind = collection === 'billing_states' ? 'bill' : collection === 'reconciliation_states' ? 'reconciliation' : collection === 'daily_progress_control' && /^(shared_report_|entry_event_|report_)/.test(id) ? 'daily' : collection === 'default_configs' ? require('./storage-router').configKind(id) : null;
    return kind ? require('./drive-first-store').resource(kind, id) : null;
}
async function assertLegacyStorage(tx, collection, id) {
    const entity = storageEntity(collection, id);
    if (entity) await module.exports.storageRepository.assertLegacy(tx, entity);
}
async function writeFirestoreWithChunking(docRef, docData, expectedRev) {
    async function commit(value) {
        return firestoreDb.runTransaction(async transaction => {
            const current = await transaction.get(docRef);
            await assertLegacyStorage(transaction, docRef.parent.id, docRef.id);
            const membershipRef = firestoreDb.collection('billing_storage_control').doc('bill-membership');
            const membership = docRef.parent.id === 'billing_states' ? await transaction.get(membershipRef) : null;
            const revision = current.exists ? (current.data().rev || 0) : 0;
            if (expectedRev !== undefined && revision !== expectedRev) {
                const error = new Error('Cloud revision changed. Refresh before saving again.');
                error.status = 409;
                error.conflict = true;
                throw error;
            }
            transaction.set(docRef, value, { merge: expectedRev === undefined });
            if (membership) transaction.set(membershipRef, { revision: (membership.exists ? membership.data().revision : 0) + 1 });
        });
    }
    const serialized = JSON.stringify(docData);
    const byteLength = Buffer.byteLength(serialized, 'utf8');
    if (byteLength <= FIRESTORE_MAX_DOC_BYTES) {
        const toSave = { ...docData };
        if (toSave.updatedAt instanceof Date) toSave.updatedAt = toSave.updatedAt.toISOString();
        if (toSave.createdAt instanceof Date) toSave.createdAt = toSave.createdAt.toISOString();
        toSave._isChunked = false;
        await commit(toSave);
        return;
    }

    log.info('DB-CHUNK', `Document ${docRef.path} size (${byteLength} bytes) exceeds 700KB, writing in versioned chunks...`);
    const buf = Buffer.from(serialized, 'utf8');
    // Keep the original string-chunk format so the rollback build can still read
    // later saves. Move byte boundaries to the start of a UTF-8 code point.
    const parts = [];
    for (let start = 0; start < buf.length;) {
        let end = Math.min(start + FIRESTORE_MAX_DOC_BYTES, buf.length);
        while (end < buf.length && (buf[end] & 0xc0) === 0x80) end--;
        parts.push(buf.subarray(start, end).toString('utf8'));
        start = end;
    }
    const totalChunks = parts.length;
    const chunkVersion = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const chunksColl = docRef.collection('chunks');
    const writePromises = [];

    for (let i = 0; i < totalChunks; i++) {
        writePromises.push(chunksColl.doc(`${chunkVersion}_${i}`).set({
            chunk: parts[i],
            v: chunkVersion,
            i,
            total: totalChunks,
            createdAt: new Date().toISOString()
        }));
    }
    await Promise.all(writePromises);

    // Save metadata stub on the parent document
    const stub = { ...docData };
    delete stub.stateData;
    delete stub.data;
    stub._isChunked = true;
    stub.chunkVersion = chunkVersion;
    stub.totalChunks = totalChunks;
    stub.byteLength = byteLength;
    if (stub.updatedAt instanceof Date) stub.updatedAt = stub.updatedAt.toISOString();
    if (stub.createdAt instanceof Date) stub.createdAt = stub.createdAt.toISOString();
    await commit(stub);
    log.info('DB-CHUNK', `✓ Successfully saved ${docRef.path} across ${totalChunks} versioned chunks (v: ${chunkVersion})`);
}

async function readFirestoreWithChunking(docSnap) {
    if (!docSnap || !docSnap.exists) return null;
    const data = docSnap.data();
    if (!data || !data._isChunked) return data;

    const totalChunks = data.totalChunks || 0;
    const chunkVersion = data.chunkVersion;
    const chunksColl = docSnap.ref.collection('chunks');
    const readPromises = [];

    for (let i = 0; i < totalChunks; i++) {
        const docId = chunkVersion ? `${chunkVersion}_${i}` : String(i);
        readPromises.push(chunksColl.doc(docId).get());
    }
    const chunkSnaps = await Promise.all(readPromises);
    const buffers = [];
    for (let i = 0; i < chunkSnaps.length; i++) {
        const snap = chunkSnaps[i];
        if (!snap.exists) {
            log.error('DB-CHUNK', `Missing chunk ${i}/${totalChunks} for ${docSnap.ref.path}`);
            throw Object.assign(new Error('Stored snapshot chunk is missing'), { status: 503 });
        }
        const part = snap.data();
        buffers.push(Buffer.from(part.chunk || '', part.encoding === 'base64' ? 'base64' : 'utf8'));
    }
    try {
        const parsed = JSON.parse(Buffer.concat(buffers).toString('utf8'));
        const merged = { ...data, ...parsed };
        delete merged._isChunked;
        delete merged.totalChunks;
        delete merged.chunkVersion;
        delete merged.byteLength;
        return merged;
    } catch (e) {
        log.error('DB-CHUNK', `Error parsing chunked document ${docSnap.ref.path}`, e);
        throw Object.assign(new Error('Stored snapshot cannot be decoded'), { status: 503 });
    }
}

// ==========================================
// BILLING STATE OPERATIONS
// ==========================================

async function getBillingState(dataId) {
    await connect();
    if (activeProvider === 'firebase') {
        const docRef = firestoreDb.collection('billing_states').doc(dataId);
        const snap = await docRef.get();
        return await readFirestoreWithChunking(snap);
    } else {
        const doc = await MongoBillingState.findOne({ dataId }).lean();
        return doc;
    }
}

async function getLatestBillingState() {
    await connect();
    if (activeProvider === 'firebase') {
        const snap = await firestoreDb.collection('billing_states').orderBy('updatedAt', 'desc').limit(1).get();
        if (snap.empty) return null;
        return await readFirestoreWithChunking(snap.docs[0]);
    } else {
        const doc = await MongoBillingState.findOne({}).sort({ updatedAt: -1 }).lean();
        return doc;
    }
}

async function listBills() {
    await connect();
    if (activeProvider === 'firebase') {
        const snap = await firestoreDb.collection('billing_states').orderBy('updatedAt', 'desc').get();
        return snap.docs.map(doc => {
            const d = doc.data();
            const pm = (d.stateData && d.stateData.projectMeta) || {};
            const inv = (d.stateData && d.stateData.invoiceData) || {};

            let ra = String(d.raNo || pm.raNo || inv.raNo || '').trim();
            let billNo = String(d.billNo || pm.billNo || inv.invoiceNo || '').trim();
            if (billNo === 'Main Bill') billNo = '';

            let displayBillNo = '';
            if (billNo) {
                displayBillNo = billNo;
            } else if (ra) {
                displayBillNo = 'RA-' + ra.padStart(2, '0');
            } else {
                displayBillNo = d.dataId === 'main-billing-state' ? 'Main Bill' : 'Draft Bill';
            }

            const workOrderNo = d.workOrderNo || inv.workOrderNo || pm.workOrderNo || pm.poNo || inv.poNo || '—';
            const contractor = d.contractorName || inv.contractorName || inv.contractorFirm || pm.contractorName || pm.contractorFirm || 'Not Assigned';
            const billDate = d.billDate || inv.invoiceDate || pm.billDate || pm.date || '—';

            let taxable = Number(d.taxableAmount || 0);
            let gst = Number(d.gstAmount || 0);
            let grand = Number(d.grandTotal || 0);

            if (taxable === 0 && Array.isArray(inv.items) && inv.items.length > 0) {
                taxable = inv.items.reduce((s, it) => s + (Number(it.amount) || 0), 0);
                taxable = Math.round(taxable * 100) / 100;
            }

            if (gst === 0 && taxable > 0) {
                gst = (inv.gstType === 'NONE') ? 0 : Math.round(taxable * 0.18 * 100) / 100;
            }
            if (grand === 0 && taxable > 0) {
                grand = Math.round((taxable + gst) * 100) / 100;
            }

            return {
                dataId: d.dataId || 'main-billing-state',
                billNo: displayBillNo,
                raNo: ra,
                workOrderNo: workOrderNo,
                billDate: billDate,
                contractorName: contractor,
                projectName: d.projectName || pm.projectName || 'Billing Project',
                taxableAmount: taxable,
                gstAmount: gst,
                totalAmount: grand,
                grandTotal: grand,
                isFinalized: d.isFinalized !== undefined ? !!d.isFinalized : !!(d.stateData && d.stateData.isFinalized),
                rev: d.rev || 0,
                updatedAt: d.updatedAt || new Date().toISOString()
            };
        });
    } else {
        const docs = await MongoBillingState.find({})
            .select('dataId billNo raNo workOrderNo taxableAmount gstAmount grandTotal billDate contractorName projectName isFinalized rev updatedAt createdAt stateData.projectMeta stateData.invoiceData stateData.activities stateData.activityQuantities')
            .sort({ updatedAt: -1 })
            .lean();
        return docs.map(doc => {
            const pm = (doc.stateData && doc.stateData.projectMeta) || {};
            const inv = (doc.stateData && doc.stateData.invoiceData) || {};

            let ra = String(doc.raNo || pm.raNo || inv.raNo || '').trim();
            let billNo = String(doc.billNo || pm.billNo || inv.invoiceNo || '').trim();
            if (billNo === 'Main Bill') billNo = '';

            let displayBillNo = '';
            if (billNo) {
                displayBillNo = billNo;
            } else if (ra) {
                displayBillNo = 'RA-' + ra.padStart(2, '0');
            } else {
                displayBillNo = doc.dataId === 'main-billing-state' ? 'Main Bill' : 'Draft Bill';
            }

            const workOrderNo = doc.workOrderNo || inv.workOrderNo || pm.workOrderNo || pm.poNo || inv.poNo || '—';
            const contractor = doc.contractorName || inv.contractorName || inv.contractorFirm || pm.contractorName || pm.contractorFirm || 'Not Assigned';
            const billDate = doc.billDate || inv.invoiceDate || pm.billDate || pm.date || '—';

            let taxable = Number(doc.taxableAmount || 0);
            let gst = Number(doc.gstAmount || 0);
            let grand = Number(doc.grandTotal || 0);

            if (taxable === 0 && Array.isArray(inv.items) && inv.items.length > 0) {
                taxable = inv.items.reduce((s, it) => s + (Number(it.amount) || 0), 0);
                taxable = Math.round(taxable * 100) / 100;
            }

            if (gst === 0 && taxable > 0) {
                gst = (inv.gstType === 'NONE') ? 0 : Math.round(taxable * 0.18 * 100) / 100;
            }
            if (grand === 0 && taxable > 0) {
                grand = Math.round((taxable + gst) * 100) / 100;
            }

            return {
                dataId: doc.dataId || 'main-billing-state',
                billNo: displayBillNo,
                raNo: ra,
                workOrderNo: workOrderNo,
                billDate: billDate,
                contractorName: contractor,
                projectName: doc.projectName || pm.projectName || 'Billing Project',
                taxableAmount: taxable,
                gstAmount: gst,
                totalAmount: grand,
                grandTotal: grand,
                isFinalized: doc.isFinalized !== undefined ? !!doc.isFinalized : !!(doc.stateData && doc.stateData.isFinalized),
                rev: doc.rev || 0,
                updatedAt: doc.updatedAt || new Date()
            };
        });
    }
}

async function countBills() {
    await connect();
    if (activeProvider === 'firebase') {
        const snap = await firestoreDb.collection('billing_states').count().get();
        return snap.data().count;
    } else {
        return await MongoBillingState.countDocuments();
    }
}

async function deleteBillingState(dataId) {
    await connect();
    if (activeProvider === 'firebase') {
        const entity = storageEntity('billing_states', dataId);
        const state = await module.exports.storageRepository.read(entity);
        await module.exports.storageRepository.removeBill(entity, state.version);
    } else {
        await MongoBillingState.deleteOne({ dataId });
    }
}

async function saveBillingState(dataId, updateDoc, expectedRev = null) {
    await connect();
    if (activeProvider === 'firebase') {
        const docRef = firestoreDb.collection('billing_states').doc(dataId);
        await writeFirestoreWithChunking(docRef, updateDoc, expectedRev === null ? undefined : expectedRev);
    } else {
        if (expectedRev !== null && expectedRev > 0) {
            const res = await MongoBillingState.findOneAndUpdate(
                { dataId, rev: expectedRev },
                updateDoc,
                { new: true }
            );
            if (!res) {
                const currentDoc = await MongoBillingState.findOne({ dataId }).lean();
                if (currentDoc && currentDoc.rev !== expectedRev) {
                    const err = new Error(`Conflict: expected revision ${expectedRev} but found ${currentDoc.rev}`);
                    err.conflict = true;
                    err.status = 409;
                    err.currentData = currentDoc;
                    throw err;
                }
                // If doc did not exist yet, create it
                await MongoBillingState.create(updateDoc);
            }
        } else {
            await MongoBillingState.findOneAndUpdate(
                { dataId },
                updateDoc,
                { upsert: true, new: true, setDefaultsOnInsert: true }
            );
        }
    }
}

async function updateAllBillsPoleSchedules(poleSchedules) {
    await connect();
    if (activeProvider === 'firebase') {
        const snap = await firestoreDb.collection('billing_states').get();
        await firestoreDb.runTransaction(async batch => {
        const docs = await Promise.all(snap.docs.map(doc => batch.get(doc.ref)));
        for (const doc of docs) await assertLegacyStorage(batch, 'billing_states', doc.id);
        docs.forEach(doc => {
            const currentRev = (doc.data() && doc.data().rev) || 0;
            batch.update(doc.ref, {
                'stateData.poleSchedules': poleSchedules,
                updatedAt: new Date().toISOString(),
                rev: currentRev + 1
            });
        });
        });
    } else {
        await MongoBillingState.updateMany(
            {},
            { $set: { 'stateData.poleSchedules': poleSchedules, updatedAt: new Date() }, $inc: { rev: 1 } }
        );
    }
}

async function updateAllBillsActivities(activities) {
    await connect();
    if (activeProvider === 'firebase') {
        const snap = await firestoreDb.collection('billing_states').get();
        await firestoreDb.runTransaction(async batch => {
        const docs = await Promise.all(snap.docs.map(doc => batch.get(doc.ref)));
        for (const doc of docs) await assertLegacyStorage(batch, 'billing_states', doc.id);
        docs.forEach(doc => {
            const currentRev = (doc.data() && doc.data().rev) || 0;
            batch.update(doc.ref, {
                'stateData.activities': activities,
                updatedAt: new Date().toISOString(),
                rev: currentRev + 1
            });
        });
        });
    } else {
        await MongoBillingState.updateMany(
            {},
            { $set: { 'stateData.activities': activities, updatedAt: new Date() }, $inc: { rev: 1 } }
        );
    }
}

// ==========================================
// RECONCILIATION STATE OPERATIONS
// ==========================================

async function getReconciliationState() {
    await connect();
    if (activeProvider === 'firebase') {
        const snap = await firestoreDb.collection('reconciliation_states').doc('main-reconciliation-state').get();
        return await readFirestoreWithChunking(snap);
    } else {
        return await MongoReconciliationState.findOne({ dataId: 'main-reconciliation-state' }).lean();
    }
}

async function saveReconciliationState(stateData, nextRev, expectedRev) {
    await connect();
    const docData = {
        dataId: 'main-reconciliation-state',
        stateData,
        rev: nextRev,
        updatedAt: new Date().toISOString()
    };
    if (activeProvider === 'firebase') {
        const docRef = firestoreDb.collection('reconciliation_states').doc('main-reconciliation-state');
        await writeFirestoreWithChunking(docRef, docData, expectedRev);
    } else {
        const filter = { dataId: 'main-reconciliation-state' };
        if (expectedRev !== undefined) {
            if (expectedRev === 0) filter.$or = [{ rev: 0 }, { rev: { $exists: false } }];
            else filter.rev = expectedRev;
        }
        try {
            const saved = await MongoReconciliationState.findOneAndUpdate(
                filter, { stateData, rev: nextRev, updatedAt: new Date() },
                { upsert: expectedRev === undefined || expectedRev === 0, new: true }
            );
            if (!saved) { const error = new Error('Reconciliation changed. Refresh before uploading again.'); error.status = 409; throw error; }
        } catch (error) {
            if (error.code === 11000) error.status = 409;
            throw error;
        }
    }
}

// ==========================================
// DEFAULT CONFIG OPERATIONS
// ==========================================

async function getDefaultConfig(key) {
    await connect();
    if (activeProvider === 'firebase') {
        const snap = await firestoreDb.collection('default_configs').doc(key).get();
        const scope = require('./storage-context').getStore();
        if (scope?.authorizing) scope.authorizationWitnesses.set(snap.ref, snap.exists && snap.updateTime ? `${snap.updateTime.seconds}.${snap.updateTime.nanoseconds}` : null);
        if (!snap.exists) return null;
        return readFirestoreWithChunking(snap);
    } else {
        const doc = await MongoDefaultConfig.findOne({ key }).lean();
        if (doc && doc.data && typeof doc.data.__gzipJson === 'string') {
            const zlib = require('node:zlib');
            doc.data = JSON.parse(zlib.gunzipSync(Buffer.from(doc.data.__gzipJson, 'base64')).toString('utf8'));
        }
        return doc;
    }
}

async function saveDefaultConfig(key, data) {
    await connect();
    const docData = {
        key,
        data,
        updatedAt: new Date().toISOString()
    };
    if (activeProvider === 'firebase') {
        await writeFirestoreWithChunking(firestoreDb.collection('default_configs').doc(key), docData);
    } else {
        let storeData = data;
        if (data && typeof data === 'object') {
            const json = JSON.stringify(data);
            if (json.length > 4 * 1024 * 1024) {
                const zlib = require('node:zlib');
                storeData = { __gzipJson: zlib.gzipSync(Buffer.from(json, 'utf8')).toString('base64') };
            }
        }
        await MongoDefaultConfig.findOneAndUpdate(
            { key },
            { key, data: storeData, updatedAt: new Date() },
            { upsert: true, new: true }
        );
    }
}

async function patchDefaultConfig(key, changes) {
    await connect();
    if (activeProvider === 'firebase') {
        await firestoreDb.runTransaction(async tx => {
            await assertLegacyStorage(tx, 'default_configs', key);
            tx.set(firestoreDb.collection('default_configs').doc(key), { key, data: changes, updatedAt: new Date().toISOString() }, { merge: true });
        });
    } else {
        const fields = { updatedAt: new Date() };
        Object.entries(changes).forEach(([field, value]) => { fields['data.' + field] = value; });
        await MongoDefaultConfig.updateOne({ key }, { $set: fields });
    }
}

// Authentication reads need fresh values, but do not need transaction locks.
// Restrict this shortcut to auth keys; business records must retain Drive routing.
async function getDailyAuthRecord(key) {
    if (!/^dp_worker_(?:user_|session_|idx_email_|idx_mob_)[a-f0-9]{64}$/.test(key)) {
        throw Object.assign(new Error('Invalid worker authentication record'), { status: 400 });
    }
    await connect();
    if (activeProvider === 'firebase') {
        const ref = firestoreDb.collection('daily_progress_control').doc(key);
        const snap = await ref.get();
        const scope = require('./storage-context').getStore();
        if (scope?.authorizing) scope.authorizationWitnesses.set(ref, snap.exists && snap.updateTime ? `${snap.updateTime.seconds}.${snap.updateTime.nanoseconds}` : null);
        return snap.exists ? snap.data().value : null;
    }
    const row = await mongoose.connection.collection('daily_progress_control').findOne({ _id: key });
    return row ? row.value : null;
}

// Small coordination records only. Callbacks are pure: Firestore/CAS may retry them.
async function atomicDailyRecord(key, change) {
    await connect();
    if (activeProvider === 'firebase') {
        const ref = firestoreDb.collection('daily_progress_control').doc(key);
        return firestoreDb.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const scope = require('./storage-context').getStore();
            if (scope?.authorizing) scope.authorizationWitnesses.set(ref, snap.exists && snap.updateTime ? `${snap.updateTime.seconds}.${snap.updateTime.nanoseconds}` : null);
            const result = change(snap.exists ? snap.data().value : null);
            if (result.value !== undefined) {
                await assertLegacyStorage(tx, 'daily_progress_control', key);
                tx.set(ref, { value: result.value });
            }
            return result.result;
        });
    }
    const collection = mongoose.connection.collection('daily_progress_control');
    for (let attempt = 0; attempt < 30; attempt++) {
        const old = await collection.findOne({ _id: key });
        const result = change(old ? old.value : null);
        if (result.value === undefined) return result.result;
        try {
            if (!old) {
                await collection.insertOne({ _id: key, revision: 1, value: result.value });
                return result.result;
            }
            const update = await collection.updateOne({ _id: key, revision: old.revision }, {
                $set: { value: result.value }, $inc: { revision: 1 }
            });
            if (update.modifiedCount) return result.result;
        } catch (error) { if (error.code !== 11000) throw error; }
    }
    throw Object.assign(new Error('Concurrent update. Please try again.'), { status: 409 });
}
async function listDailyRecords(prefix, options = {}) {
    await connect();
    if (activeProvider === 'firebase') {
        let query = firestoreDb.collection('daily_progress_control')
            .orderBy('__name__').startAt(prefix).endAt(prefix + '\uf8ff');
        if (options.limit) query = query.limit(Math.min(1000, Math.max(1, options.limit)));
        const snap = await query.get();
        return snap.docs.map(doc => ({ key: doc.id, value: doc.data().value }));
    }
    const cursor = await mongoose.connection.collection('daily_progress_control')
        .find({ _id: { $gte: prefix, $lt: prefix + '\uffff' } });
    let query = cursor.sort({ _id: 1 });
    if (options.limit) query = query.limit(Math.min(1000, Math.max(1, options.limit)));
    const rows = await query.toArray();
    return rows.map(row => ({ key: row._id, value: row.value }));
}

async function listDailyReportsInRange({ startDate, endDate } = {}) {
    await connect();
    const hasStart = /^\d{4}-\d{2}-\d{2}$/.test(startDate || '');
    const hasEnd = /^\d{4}-\d{2}-\d{2}$/.test(endDate || '');
    if (activeProvider === 'firebase') {
        const snap = await firestoreDb.collection('daily_progress_control')
            .orderBy('__name__').startAt('report_').endAt('report_\uf8ff').get();
        return snap.docs.map(doc => ({ key: doc.id, value: doc.data().value })).filter(({ key, value }) => {
            if (!value || value.deleted) return false;
            const d = (value.baseReport && value.baseReport.date) || (key.split('_')[2] || '');
            if (hasStart && d < startDate) return false;
            if (hasEnd && d > endDate) return false;
            return true;
        });
    }
    const filter = {
        _id: { $gte: 'report_', $lt: 'report_\uffff' },
        'value.deleted': { $ne: true }
    };
    if (hasStart || hasEnd) {
        const dateCond = {};
        if (hasStart) dateCond.$gte = startDate;
        if (hasEnd) dateCond.$lte = endDate;
        filter.$or = [
            { 'value.baseReport.date': dateCond },
            { 'value.baseReport': { $exists: false } },
            { 'value.baseReport.date': { $exists: false } }
        ];
    }
    const cursor = await mongoose.connection.collection('daily_progress_control').find(filter);
    const rows = await cursor.sort({ _id: 1 }).toArray();
    return rows
        .map(row => ({ key: row._id, value: row.value }))
        .filter(({ key, value }) => {
            if (!value || value.deleted) return false;
            const d = (value.baseReport && value.baseReport.date) || (key.split('_')[2] || '');
            if (hasStart && d < startDate) return false;
            if (hasEnd && d > endDate) return false;
            return true;
        });
}

module.exports = {
    getDailyAuthRecord,
    atomicDailyRecord, listDailyRecords, listDailyReportsInRange,
    patchDefaultConfig,
    connect,
    getProvider,
    isConnected: () => Boolean(firestoreDb || (mongoDb && mongoose.connection && mongoose.connection.readyState === 1)),
    getErrorHint,
    // Billing State
    getBillingState,
    getLatestBillingState,
    listBills,
    countBills,
    deleteBillingState,
    saveBillingState,
    updateAllBillsPoleSchedules,
    updateAllBillsActivities,
    // Reconciliation State
    getReconciliationState,
    saveReconciliationState,
    // Default Config
    getDefaultConfig,
    saveDefaultConfig,
    // Direct instances (if needed for migration)
    getFirestoreInstance: () => firestoreDb,
    getMongoModels: () => ({ MongoBillingState, MongoReconciliationState, MongoDefaultConfig }),
    getFirebaseDebug: () => {
        const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
        return {
            hasEnv: Boolean(raw),
            len: raw.length,
            prefix: raw ? raw.substring(0, 15) : '',
            lastError: lastFirebaseError
        };
    }
};
const rawStorage = { ...module.exports };
Object.assign(module.exports, require('./storage-router')({ raw: rawStorage, readLegacy: readFirestoreWithChunking,
    drive: require('./daily-drive')({ folderEnv: 'BILLING_DRIVE_FOLDER_ID' }) }));
