'use strict';
require('./lib/replication').bootstrap(); // restore DB from replica (if configured) before anything opens it
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const { openDb } = require('./db');
const { loadUser } = require('./lib/auth');

openDb(); // creates schema + seed on first boot

// PWA icons are generated artifacts (not kept in git) — regenerate at boot if missing.
if (!require('fs').existsSync(path.join(__dirname, 'public', 'icon-192.png'))) {
  try { require('./tools/gen-icons'); } catch (e) { console.error('icon generation failed', e); }
}

const app = express();
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false })); // inline CSS/JS app — CSP off for Phase 1, other headers on
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.json({ limit: '20mb' })); // base64 file uploads (import / restore)
app.use(session({
  secret: process.env.SESSION_SECRET || 'all-crm-dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { sameSite: 'lax', maxAge: 7 * 24 * 3600 * 1000 },
}));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use(loadUser);

app.use('/', require('./routes/auth'));
app.use('/', require('./routes/mobile'));
app.use('/', require('./routes/api'));
app.use('/', require('./routes/dashboard'));
app.use('/', require('./routes/leads'));
app.use('/', require('./routes/calls'));
app.use('/', require('./routes/dialer'));
app.use('/', require('./routes/followups'));
app.use('/', require('./routes/imports'));
app.use('/', require('./routes/monitor'));
app.use('/', require('./routes/whatsapp'));
app.use('/', require('./routes/recordings'));
app.use('/', require('./routes/settings'));
app.use('/', require('./routes/super'));

app.use((req, res) => {
  if (!req.user) return res.redirect('/login');
  res.status(404).send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found · All CRM</title></head><body style="font-family:system-ui,sans-serif;background:#f4f6fb;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0"><div style="text-align:center;padding:30px"><div style="font-size:52px;font-weight:800;color:#059669">404</div><h1 style="font-size:20px;margin:8px 0">Page not found</h1><p style="color:#64748b">The page you are looking for does not exist.</p><p><a href="/" style="display:inline-block;background:#059669;color:#fff;padding:11px 22px;border-radius:10px;text-decoration:none;font-weight:700">Go to Dashboard</a></p></div></body></html>');
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Something went wrong · All CRM</title></head><body style="font-family:system-ui,sans-serif;background:#f4f6fb;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0"><div style="text-align:center;padding:30px"><div style="font-size:52px;font-weight:800;color:#dc2626">500</div><h1 style="font-size:20px;margin:8px 0">Something went wrong</h1><p style="color:#64748b">A server error occurred. Please try again in a little while.</p><p><a href="/" style="display:inline-block;background:#059669;color:#fff;padding:11px 22px;border-radius:10px;text-decoration:none;font-weight:700">Go to Dashboard</a></p></div></body></html>');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('All CRM chal raha hai → http://localhost:' + PORT);
  // RMDialer recording sync: every 15 minutes, for workspaces with a token.
  try { require('./lib/rmdialer-sync').startScheduler(); } catch (e) { console.error('rmdialer sync scheduler failed to start', e); }
});
