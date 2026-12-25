// Local dev server:  node server.js  ->  http://localhost:3000
// (Vercel deploy par api/index.js serverless function ki tarah chalta hai)
require('dotenv').config();
const express = require('express');
const path = require('path');
const apiApp = require('./api/index.js');

const https = require('https');

const app = express();

// API routes (/api/billing) — helmet/rate-limit/auth api/index.js ke andar.
// IMPORTANT: Agar local machine par Firebase/Drive OAuth credentials poore nahi hain,
// to live Vercel backend se transparently proxy karo taaki local dev me login,
// master data (/js/data/*) aur bills seamless chalein.
app.use((req, res, next) => {
  if (req.path === '/api' || req.path.startsWith('/api/') || req.path.startsWith('/js/data/') || ['/', '/index.html', '/old', '/old/index.html', '/mobile', '/mobile.html', '/Reconciliation%20master/index.html', '/Reconciliation master/index.html'].includes(req.path)) {
    const fs = require('fs');
    const hasFirebase = !!(
      process.env.FIREBASE_SERVICE_ACCOUNT ||
      process.env.FIREBASE_PROJECT_ID ||
      fs.existsSync(path.join(__dirname, 'serviceAccountKey.json')) ||
      fs.existsSync(path.join(__dirname, 'firebase-key.json'))
    );
    const hasDriveOAuth = !!(
      process.env.GOOGLE_DRIVE_CLIENT_ID &&
      process.env.GOOGLE_DRIVE_CLIENT_SECRET &&
      process.env.GOOGLE_DRIVE_REFRESH_TOKEN
    );
    if (hasDriveOAuth && (hasFirebase || process.env.MONGODB_URI)) {
      return apiApp(req, res, next);
    }
    if (process.env.BILLING_STORAGE_STAGING_PROJECT) {
      return res.status(503).json({ success: false, error: 'Staging database missing; production proxy is disabled for staging' });
    }
    const targetUrl = 'https://billing-pro-dusky.vercel.app' + req.originalUrl;
    const proxyHeaders = {
      ...req.headers,
      host: 'billing-pro-dusky.vercel.app'
    };
    if (proxyHeaders.origin) proxyHeaders.origin = 'https://billing-pro-dusky.vercel.app';
    if (proxyHeaders.referer) proxyHeaders.referer = 'https://billing-pro-dusky.vercel.app/';
    const clientReq = https.request(targetUrl, {
      method: req.method,
      headers: proxyHeaders
    }, (proxyRes) => {
      const respHeaders = { ...proxyRes.headers };
      // Allow HttpOnly session cookie on plain http://localhost during local dev
      if (Array.isArray(respHeaders['set-cookie'])) {
        respHeaders['set-cookie'] = respHeaders['set-cookie'].map(c =>
          c.replace(/;\s*Secure/gi, '').replace(/;\s*Domain=[^;]+/gi, '')
        );
      }
      delete respHeaders['strict-transport-security'];
      if (typeof respHeaders['content-security-policy'] === 'string') {
        respHeaders['content-security-policy'] = respHeaders['content-security-policy']
          .replace(/;?\s*upgrade-insecure-requests/gi, '');
      }
      res.writeHead(proxyRes.statusCode, respHeaders);
      proxyRes.pipe(res);
    });
    clientReq.on('error', (err) => {
      console.error('Local proxy error:', err.message);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Backend proxy error', details: err.message });
      }
    });
    req.pipe(clientReq);
    return;
  }
  next();
});

app.get(['/daily-progress', '/daily-progress.html'], (req, res) => res.sendFile(path.join(__dirname, 'daily-progress.html')));
app.get(['/daily-entry', '/daily-entry.html'], (req, res) => res.sendFile(path.join(__dirname, 'daily-entry.html')));
// Static frontend — poora folder serve MAT karo (xlsx/json/pdf/env leak hote hain).
// Sirf index.html serve karo; sensitive extensions/data files hard-block.
app.get(/^\/(?!api\/).*\.(xlsx|xls|json|pdf|txt|bat|env)$/i, (req, res) => res.status(403).send('Forbidden'));
const sendNoCacheHtml = (file) => (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, file));
};
const setVersionedCache = (req, res) => {
  if (req.query && req.query.v) {
    res.setHeader('Cache-Control', 'public, max-age=604800');
  } else {
    res.setHeader('Cache-Control', 'public, max-age=0');
  }
};
app.get(['/', '/index.html'], sendNoCacheHtml('index.html'));
// Alag mobile page — desktop index.html ko haath lagaye bina
app.get(['/mobile', '/mobile.html'], sendNoCacheHtml('mobile.html'));
app.use('/js', (req, res, next) => {
  if (req.url.includes('/data/') && !(req.query && req.query.v)) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  } else {
    setVersionedCache(req, res);
  }
  next();
}, express.static(path.join(__dirname, 'js'), { cacheControl: false }));
app.use('/css', (req, res, next) => { setVersionedCache(req, res); next(); }, express.static(path.join(__dirname, 'css'), { cacheControl: false }));
app.use((req, res, next) => {
  let p = '';
  try { p = decodeURI(req.url); } catch(e) { p = req.url; }
  if (p.startsWith('/Reconciliation master')) {
    if (p.includes('upload.php') || /\/data\.(js|json)$/i.test(p)) {
      return res.status(403).send('Forbidden: data scripts are blocked.');
    }
    setVersionedCache(req, res);
    return express.static(path.join(__dirname, 'Reconciliation master'), { cacheControl: false })(
      Object.assign(req, { url: p.replace('/Reconciliation master', '') || '/' }),
      res,
      next
    );
  }
  next();
});
// (dead /style.css route removed — style.css file hi nahi hai, css/ folder static serve hota hai)

app.use('/demo', express.static(path.join(__dirname, 'sap-ui-demo')));
app.get(['/old', '/old/index.html'], (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/{*rest}', (req, res, next) => apiApp(req, res, next));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Billing Pro local: http://localhost:${PORT}`));
