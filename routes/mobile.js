'use strict';
// Mobile JSON API for the All CRM Android app (com.wappblaster.allcrm).
// Additive only: same session-cookie auth as the web UI, JSON in/out.
// The web routes are untouched; this file only adds /api/mobile/* endpoints.
const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb, touchLead, logEvent, audit } = require('../db');
const { nowISO, istDate, addDaysIST, istToISO, istDayRange } = require('../lib/util');
const fs = require('fs');
const path = require('path');
const { canAccessLead } = require('../lib/auth');
const { workspaceAccess } = require('../lib/plans');
const { cleanMobile, validMobile, DATA_DIR } = (() => {
  const u = require('../lib/util');
  const dbm = require('../db');
  return { cleanMobile: u.cleanMobile, validMobile: u.validMobile, DATA_DIR: dbm.DATA_DIR };
})();

// App call recordings (v2): additive table, created if missing. Files live
// under DATA_DIR/app-recordings so they survive with the DB volume.
function ensureRecordingTable(d) {
  d.exec(`CREATE TABLE IF NOT EXISTS app_recordings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL,
    call_id INTEGER,
    lead_id INTEGER,
    user_id INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    duration_sec INTEGER,
    size_bytes INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_app_rec_call ON app_recordings(call_id);
  CREATE INDEX IF NOT EXISTS idx_app_rec_lead ON app_recordings(lead_id);`);
}
try { ensureRecordingTable(getDb()); } catch (e) { /* created lazily on first use */ }

// Synced phone call log (v2.1): additive table, created if missing. The app
// reads the phone's own call log (READ_CALL_LOG permission — no default
// dialer role needed) and syncs entries here, deduped per user.
function ensureCallLogTable(d) {
  d.exec(`CREATE TABLE IF NOT EXISTS app_call_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    lead_id INTEGER,
    number TEXT NOT NULL,
    number10 TEXT NOT NULL,
    type TEXT NOT NULL,
    started_at_ms INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    dedupe_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, dedupe_key)
  );
  CREATE INDEX IF NOT EXISTS idx_app_call_log_user_time ON app_call_log(user_id, started_at_ms);
  CREATE INDEX IF NOT EXISTS idx_app_call_log_ws ON app_call_log(workspace_id, started_at_ms);`);
}
try { ensureCallLogTable(getDb()); } catch (e) { /* created lazily on first use */ }

const CALL_LOG_TYPES = ['incoming', 'outgoing', 'missed', 'rejected', 'blocked', 'voicemail', 'answered_externally'];

// Automatic phone-call statistics from the synced call log.
// connected = talked (duration > 0); missed = missed type;
// not_connected = everything else that never connected (no answer, busy,
// rejected, blocked...). Ranges are IST calendar ranges, same as dashboard.
function callLogStats(d, userId, t0, t1) {
  ensureCallLogTable(d);
  const row = d.prepare(`SELECT COUNT(*) total,
      COALESCE(SUM(duration_sec),0) talk_sec,
      SUM(CASE WHEN duration_sec>0 THEN 1 ELSE 0 END) connected,
      SUM(CASE WHEN type='missed' THEN 1 ELSE 0 END) missed,
      SUM(CASE WHEN type='incoming' THEN 1 ELSE 0 END) incoming,
      SUM(CASE WHEN type='outgoing' THEN 1 ELSE 0 END) outgoing,
      SUM(CASE WHEN type='rejected' THEN 1 ELSE 0 END) rejected,
      MAX(started_at) last_call_at
    FROM app_call_log
    WHERE user_id=? AND started_at>=? AND started_at<?`).get(userId, t0, t1);
  const total = row.total || 0;
  const connected = row.connected || 0;
  const missed = row.missed || 0;
  const lastSync = d.prepare('SELECT MAX(created_at) c FROM app_call_log WHERE user_id=?').get(userId).c;
  return {
    total,
    connected,
    not_connected: Math.max(0, total - connected - missed),
    missed,
    incoming: row.incoming || 0,
    outgoing: row.outgoing || 0,
    rejected: row.rejected || 0,
    talk_sec: row.talk_sec || 0,
    last_call_at: row.last_call_at || null,
    last_synced_at: lastSync || null,
  };
}


const r = express.Router();

function jsonAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ ok: false, error: 'login_required', msg: 'Please log in again.' });
  next();
}

function statuses(d, wsId) {
  return d.prepare('SELECT id, name, color, counts_connected, sort FROM statuses WHERE workspace_id=? ORDER BY sort').all(wsId);
}

function userPayload(d, u) {
  const ws = d.prepare('SELECT id, name FROM workspaces WHERE id=?').get(u.workspace_id);
  return {
    id: u.id, name: u.name, email: u.email, role: u.role,
    workspace_id: u.workspace_id, workspace_name: ws ? ws.name : '',
  };
}

function counts(d, u) {
  const [t0, t1] = istDayRange(istDate());
  const pending = d.prepare("SELECT COUNT(*) c FROM calls WHERE user_id=? AND state='started'").get(u.id).c;
  const dueToday = d.prepare('SELECT COUNT(*) c FROM follow_ups WHERE user_id=? AND done=0 AND due_at>=? AND due_at<?').get(u.id, t0, t1).c;
  const overdue = d.prepare('SELECT COUNT(*) c FROM follow_ups WHERE user_id=? AND done=0 AND due_at<?').get(u.id, t0).c;
  const myLeads = d.prepare('SELECT COUNT(*) c FROM leads WHERE workspace_id=? AND assigned_to=?').get(u.workspace_id, u.id).c;
  const [d0, d1] = [t0, t1];
  const callsToday = d.prepare("SELECT COUNT(*) c FROM calls WHERE user_id=? AND state='completed' AND saved_at>=? AND saved_at<?").get(u.id, d0, d1).c;
  const connectedToday = d.prepare(`SELECT COUNT(*) c FROM calls c JOIN statuses s ON s.id=c.status_id
    WHERE c.user_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<? AND s.counts_connected=1`).get(u.id, d0, d1).c;
  const talkToday = d.prepare("SELECT COALESCE(SUM(duration_sec),0) s FROM calls WHERE user_id=? AND state='completed' AND saved_at>=? AND saved_at<?").get(u.id, d0, d1).s;
  return { pending, due_today: dueToday, overdue, my_leads: myLeads, calls_today: callsToday, connected_today: connectedToday, talk_time_today: talkToday };
}

function leadRow(l) {
  return {
    id: l.id, name: l.name, mobile: l.mobile, alt_mobile: l.alt_mobile || null,
    email: l.email || null, city: l.city || null, source: l.source || null,
    status_id: l.status_id, status_name: l.status_name || null, status_color: l.status_color || null,
    assigned_to: l.assigned_to, assignee_name: l.assignee_name || null,
    priority: l.priority, last_activity_at: l.last_activity_at, created_at: l.created_at,
  };
}

const LEAD_SELECT = `SELECT l.*, s.name AS status_name, s.color AS status_color, au.name AS assignee_name
  FROM leads l LEFT JOIN statuses s ON s.id=l.status_id LEFT JOIN users au ON au.id=l.assigned_to`;

// ---------------- Auth ----------------
r.post('/api/mobile/login', (req, res) => {
  const d = getDb();
  const email = String((req.body || {}).email || '').trim().toLowerCase();
  const u = d.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!u || !bcrypt.compareSync(String((req.body || {}).password || ''), u.password_hash)) {
    return res.status(401).json({ ok: false, error: 'bad_credentials', msg: 'Incorrect email or password.' });
  }
  if (!u.active) {
    return res.status(403).json({ ok: false, error: 'deactivated', msg: 'This account has been deactivated. Please contact your admin.' });
  }
  const acc = workspaceAccess(d, u.workspace_id);
  if (!acc.ok) return res.status(403).json({ ok: false, error: 'workspace_blocked', msg: acc.msg });
  req.session.userId = u.id;
  d.prepare('UPDATE users SET last_login_at=?, last_active_at=? WHERE id=?').run(nowISO(), nowISO(), u.id);
  audit(d, u.workspace_id, u.id, 'login', u.email + ' (mobile app)');
  res.json({ ok: true, user: userPayload(d, u), statuses: statuses(d, u.workspace_id), counts: counts(d, u) });
});

r.post('/api/mobile/logout', (req, res) => {
  if (req.session) req.session.destroy(() => res.json({ ok: true }));
  else res.json({ ok: true });
});

r.get('/api/mobile/me', jsonAuth, (req, res) => {
  const d = getDb();
  res.json({ ok: true, user: userPayload(d, req.user), statuses: statuses(d, req.user.workspace_id), counts: counts(d, req.user) });
});

// Presence heartbeat: keeps last_active_at fresh. "On a call" on the team
// board is derived from started call rows, which the app creates before
// dialling — so no separate state is stored here.
r.post('/api/mobile/presence', jsonAuth, (req, res) => {
  const d = getDb();
  d.prepare('UPDATE users SET last_active_at=? WHERE id=?').run(nowISO(), req.user.id);
  res.json({ ok: true });
});

// ---------------- Leads ----------------
r.get('/api/mobile/leads', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const conds = ['l.workspace_id=?']; const args = [u.workspace_id];
  if (u.role === 'employee') { conds.push('l.assigned_to=?'); args.push(u.id); }
  else if (req.query.scope === 'mine') { conds.push('l.assigned_to=?'); args.push(u.id); }
  else if (req.query.scope === 'unassigned') conds.push('l.assigned_to IS NULL');
  const q = String(req.query.q || '').trim();
  if (q) { conds.push('(l.name LIKE ? OR l.mobile LIKE ?)'); args.push('%' + q + '%', '%' + q + '%'); }
  if (req.query.status_id) { conds.push('l.status_id=?'); args.push(Number(req.query.status_id)); }
  if (req.query.source) { conds.push('l.source=?'); args.push(String(req.query.source)); }
  if (req.query.priority) { conds.push('l.priority=?'); args.push(String(req.query.priority)); }
  const where = conds.join(' AND ');
  const total = d.prepare(`SELECT COUNT(*) c FROM leads l WHERE ${where}`).get(...args).c;
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const rows = d.prepare(`${LEAD_SELECT} WHERE ${where} ORDER BY l.last_activity_at DESC, l.id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset);
  res.json({ ok: true, total, leads: rows.map(leadRow) });
});

r.get('/api/mobile/leads/:id', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const lead = d.prepare(`${LEAD_SELECT} WHERE l.id=?`).get(Number(req.params.id));
  if (!lead || !canAccessLead(u, lead)) return res.status(404).json({ ok: false, error: 'not_found', msg: 'Lead not found.' });
  ensureRecordingTable(d);
  const calls = d.prepare(`SELECT c.id, c.direction, c.state, c.remark, c.duration_sec, c.started_at, c.saved_at,
      c.follow_up_at, s.name AS status_name, s.color AS status_color, un.name AS user_name,
      (SELECT ar.id FROM app_recordings ar WHERE ar.call_id=c.id ORDER BY ar.id DESC LIMIT 1) AS recording_id
    FROM calls c LEFT JOIN statuses s ON s.id=c.status_id LEFT JOIN users un ON un.id=c.user_id
    WHERE c.lead_id=? AND c.state='completed' ORDER BY c.saved_at DESC LIMIT 20`).all(lead.id);
  const fus = d.prepare('SELECT id, due_at, done, note FROM follow_ups WHERE lead_id=? ORDER BY due_at DESC LIMIT 10').all(lead.id);
  const events = d.prepare(`SELECT e.type, e.text, e.created_at, un.name AS user_name
    FROM timeline_events e LEFT JOIN users un ON un.id=e.user_id
    WHERE e.lead_id=? ORDER BY e.id DESC LIMIT 20`).all(lead.id);
  const custom = d.prepare(`SELECT cf.name, v.value FROM custom_fields cf
    LEFT JOIN lead_custom_values v ON v.field_id=cf.id AND v.lead_id=?
    WHERE cf.workspace_id=? ORDER BY cf.sort, cf.id`).all(lead.id, u.workspace_id)
    .filter((x) => x.value);
  res.json({ ok: true, lead: leadRow(lead), calls, follow_ups: fus, events, custom });
});

r.post('/api/mobile/leads/:id/note', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const lead = d.prepare('SELECT * FROM leads WHERE id=?').get(Number(req.params.id));
  if (!canAccessLead(u, lead)) return res.status(404).json({ ok: false, error: 'not_found', msg: 'Lead not found.' });
  const text = String((req.body || {}).text || '').trim();
  if (!text) return res.status(400).json({ ok: false, error: 'empty', msg: 'Note is empty.' });
  logEvent(d, lead.id, u.id, 'note', text);
  touchLead(d, lead.id);
  res.json({ ok: true });
});

// ---------------- Calls ----------------
function activeSession(d, userId) {
  return d.prepare("SELECT * FROM dialer_sessions WHERE user_id=? AND state='active' ORDER BY id DESC").get(userId);
}

r.post('/api/mobile/calls/start', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const lead = d.prepare('SELECT * FROM leads WHERE id=?').get(Number((req.body || {}).lead_id));
  if (!canAccessLead(u, lead)) return res.status(404).json({ ok: false, error: 'not_found', msg: 'Lead not found.' });
  let sessionId = null;
  if ((req.body || {}).via === 'session') {
    const s = activeSession(d, u.id);
    if (s) {
      sessionId = s.id;
      d.prepare('UPDATE dialer_sessions SET current_lead_id=? WHERE id=?').run(lead.id, s.id);
    }
  }
  const callId = d.prepare(`INSERT INTO calls (lead_id, user_id, direction, state, started_at, created_via, session_id)
    VALUES (?,?, 'outgoing', 'started', ?, 'app', ?)`).run(lead.id, u.id, nowISO(), sessionId).lastInsertRowid;
  d.prepare('UPDATE users SET last_active_at=? WHERE id=?').run(nowISO(), u.id);
  res.json({ ok: true, call_id: callId, session_id: sessionId, lead: { id: lead.id, name: lead.name, mobile: lead.mobile } });
});

r.get('/api/mobile/pending', jsonAuth, (req, res) => {
  const d = getDb();
  const rows = d.prepare(`SELECT c.id AS call_id, c.started_at, c.session_id, l.id AS lead_id, l.name AS lead_name, l.mobile
    FROM calls c JOIN leads l ON l.id=c.lead_id
    WHERE c.user_id=? AND c.state='started' ORDER BY c.started_at DESC`).all(req.user.id);
  res.json({ ok: true, pending: rows });
});

r.post('/api/mobile/calls/:id/complete', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const call = d.prepare('SELECT * FROM calls WHERE id=?').get(Number(req.params.id));
  if (!call || call.user_id !== u.id || call.state !== 'started') {
    return res.status(404).json({ ok: false, error: 'not_found', msg: 'This call was not found for disposition.' });
  }
  const lead = d.prepare('SELECT * FROM leads WHERE id=?').get(call.lead_id);
  const st = d.prepare('SELECT * FROM statuses WHERE id=? AND workspace_id=?').get(Number((req.body || {}).status_id), u.workspace_id);
  if (!st) return res.status(400).json({ ok: false, error: 'no_status', msg: 'Please choose a status.' });

  let fuAt = null;
  const today = istDate();
  const fu = (req.body || {}).fu;
  if (fu === 'tomorrow') fuAt = istToISO(addDaysIST(today, 1), '10:00');
  else if (fu === '2days') fuAt = istToISO(addDaysIST(today, 2), '10:00');
  else if (fu === 'week') fuAt = istToISO(addDaysIST(today, 7), '10:00');
  else if (fu === 'custom' && req.body.fu_custom) {
    const t = new Date(req.body.fu_custom);
    if (!Number.isNaN(t.getTime())) fuAt = t.toISOString();
  }

  const durRaw = (req.body || {}).duration_sec;
  const dur = durRaw === null || durRaw === undefined || durRaw === ''
    ? null : Math.max(0, parseInt(durRaw, 10) || 0);
  const remark = String((req.body || {}).remark || '').trim() || null;

  d.prepare("UPDATE calls SET state='completed', status_id=?, remark=?, duration_sec=?, saved_at=?, follow_up_at=? WHERE id=?")
    .run(st.id, remark, dur, nowISO(), fuAt, call.id);
  if (fuAt) {
    d.prepare('INSERT INTO follow_ups (lead_id, user_id, call_id, due_at, note, created_at) VALUES (?,?,?,?,?,?)')
      .run(lead.id, u.id, call.id, fuAt, remark, nowISO());
  }
  const oldSt = lead.status_id ? d.prepare('SELECT name FROM statuses WHERE id=?').get(lead.status_id) : null;
  if (lead.status_id !== st.id) {
    d.prepare('UPDATE leads SET status_id=? WHERE id=?').run(st.id, lead.id);
    logEvent(d, lead.id, u.id, 'status', `Status: ${oldSt ? oldSt.name : '—'} → ${st.name} (after the call)`);
  }
  touchLead(d, lead.id);

  // Dialer session bookkeeping (same as web).
  if (call.session_id) {
    const s = d.prepare('SELECT * FROM dialer_sessions WHERE id=?').get(call.session_id);
    if (s && s.state === 'active') {
      const stats = JSON.parse(s.stats || '{}');
      const attempts = JSON.parse(s.attempts || '{}');
      stats.attempted = (stats.attempted || 0) + 1;
      if (st.counts_connected) stats.connected = (stats.connected || 0) + 1;
      if (fuAt) stats.followups = (stats.followups || 0) + 1;
      attempts[lead.id] = (attempts[lead.id] || 0) + 1;
      let redial = JSON.parse(s.redial || '[]');
      const ws = d.prepare('SELECT redial_attempts FROM workspaces WHERE id=?').get(u.workspace_id);
      if (['Not Picked', 'Busy', 'Switched Off'].includes(st.name) && attempts[lead.id] <= (ws ? ws.redial_attempts : 2)) {
        if (!redial.includes(lead.id)) redial.push(lead.id);
      }
      d.prepare('UPDATE dialer_sessions SET stats=?, attempts=?, redial=?, current_lead_id=NULL WHERE id=?')
        .run(JSON.stringify(stats), JSON.stringify(attempts), JSON.stringify(redial), s.id);
    }
  }
  res.json({ ok: true, counts: counts(d, u) });
});

r.post('/api/mobile/calls/:id/cancel', jsonAuth, (req, res) => {
  const d = getDb();
  const call = d.prepare('SELECT * FROM calls WHERE id=?').get(Number(req.params.id));
  if (call && call.user_id === req.user.id && call.state === 'started') {
    d.prepare("UPDATE calls SET state='cancelled' WHERE id=?").run(call.id);
    if (call.session_id) {
      d.prepare('UPDATE dialer_sessions SET current_lead_id=NULL WHERE id=? AND current_lead_id=?')
        .run(call.session_id, call.lead_id);
    }
  }
  res.json({ ok: true });
});

// ---------------- Auto dialer ----------------
function sessionState(d, s) {
  // Advance the queue exactly like the web session page: current lead first,
  // then queue, then the redial queue rolls into the main queue.
  let queue = JSON.parse(s.queue || '[]');
  const redial = JSON.parse(s.redial || '[]');
  let lead = null;
  if (s.current_lead_id) lead = d.prepare(`${LEAD_SELECT} WHERE l.id=?`).get(s.current_lead_id);
  if (!lead) {
    while (queue.length && !lead) {
      const id = queue.shift();
      lead = d.prepare(`${LEAD_SELECT} WHERE l.id=?`).get(id);
    }
    if (!lead && redial.length) {
      queue = redial.slice();
      d.prepare("UPDATE dialer_sessions SET queue=?, redial='[]', current_lead_id=NULL WHERE id=?")
        .run(JSON.stringify(queue), s.id);
      return sessionState(d, d.prepare('SELECT * FROM dialer_sessions WHERE id=?').get(s.id));
    }
    d.prepare('UPDATE dialer_sessions SET queue=?, current_lead_id=? WHERE id=?')
      .run(JSON.stringify(queue), lead ? lead.id : null, s.id);
    s = d.prepare('SELECT * FROM dialer_sessions WHERE id=?').get(s.id);
  }
  const stats = JSON.parse(s.stats || '{}');
  const remaining = (lead ? 1 : 0) + JSON.parse(s.queue || '[]').length + JSON.parse(s.redial || '[]').length;
  let lastCall = null;
  if (lead) {
    lastCall = d.prepare(`SELECT c.remark, c.saved_at, s2.name AS status_name FROM calls c
      LEFT JOIN statuses s2 ON s2.id=c.status_id
      WHERE c.lead_id=? AND c.state='completed' ORDER BY c.saved_at DESC LIMIT 1`).get(lead.id) || null;
  }
  let campaignName = null; let gapSec = 3;
  try {
    const f = JSON.parse(s.filters || '{}');
    campaignName = f.name || null;
    if (Number.isFinite(f.gap_sec)) gapSec = Math.min(30, Math.max(0, f.gap_sec));
  } catch (e) { /* old sessions */ }
  return {
    session_id: s.id,
    campaign_name: campaignName,
    gap_sec: gapSec,
    lead: lead ? leadRow(lead) : null,
    last_call: lastCall,
    remaining,
    redial_count: JSON.parse(s.redial || '[]').length,
    stats: {
      attempted: stats.attempted || 0, connected: stats.connected || 0,
      followups: stats.followups || 0, skipped: stats.skipped || 0,
    },
    done: !lead,
  };
}

r.post('/api/mobile/dialer/start', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const old = activeSession(d, u.id);
  if (old) d.prepare("UPDATE dialer_sessions SET state='ended', ended_at=? WHERE id=?").run(nowISO(), old.id);
  const conds = ['workspace_id=?']; const args = [u.workspace_id];
  if (u.role === 'employee' || (req.body || {}).scope === 'mine') { conds.push('assigned_to=?'); args.push(u.id); }
  else if ((req.body || {}).scope === 'unassigned') conds.push('assigned_to IS NULL');
  if ((req.body || {}).status_id) { conds.push('status_id=?'); args.push(Number(req.body.status_id)); }
  if ((req.body || {}).source) { conds.push('source=?'); args.push(String(req.body.source).trim()); }
  if (['Hot', 'Warm', 'Cold'].includes((req.body || {}).priority)) { conds.push('priority=?'); args.push(req.body.priority); }
  const ids = d.prepare(`SELECT id FROM leads WHERE ${conds.join(' AND ')} ORDER BY last_activity_at ASC, id ASC LIMIT 500`)
    .all(...args).map((x) => x.id);
  if (!ids.length) return res.status(400).json({ ok: false, error: 'no_leads', msg: 'No leads found for this filter. Try a wider filter.' });
  const gapRaw = parseInt((req.body || {}).gap_sec, 10);
  const gapSec = Number.isFinite(gapRaw) ? Math.min(30, Math.max(0, gapRaw)) : 3;
  const sid = d.prepare(`INSERT INTO dialer_sessions (user_id, workspace_id, filters, queue, redial, attempts, stats, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(u.id, u.workspace_id,
    JSON.stringify({
      name: String((req.body || {}).name || '').trim().slice(0, 80) || null,
      status_id: (req.body || {}).status_id || '', source: (req.body || {}).source || '',
      priority: (req.body || {}).priority || '', gap_sec: gapSec, via: 'app',
    }),
    JSON.stringify(ids), '[]', '{}', JSON.stringify({ attempted: 0, connected: 0, followups: 0, skipped: 0 }), nowISO()).lastInsertRowid;
  const s = d.prepare('SELECT * FROM dialer_sessions WHERE id=?').get(sid);
  res.json({ ok: true, ...sessionState(d, s) });
});

r.get('/api/mobile/dialer/session', jsonAuth, (req, res) => {
  const d = getDb();
  const s = activeSession(d, req.user.id);
  if (!s) return res.json({ ok: true, session_id: null, lead: null, done: true, remaining: 0, redial_count: 0, stats: null });
  res.json({ ok: true, ...sessionState(d, s) });
});

r.post('/api/mobile/dialer/skip', jsonAuth, (req, res) => {
  const d = getDb();
  const s = activeSession(d, req.user.id);
  if (!s) return res.status(400).json({ ok: false, error: 'no_session', msg: 'No active session.' });
  const stats = JSON.parse(s.stats || '{}');
  stats.skipped = (stats.skipped || 0) + 1;
  d.prepare('UPDATE dialer_sessions SET current_lead_id=NULL, stats=? WHERE id=?').run(JSON.stringify(stats), s.id);
  res.json({ ok: true, ...sessionState(d, d.prepare('SELECT * FROM dialer_sessions WHERE id=?').get(s.id)) });
});

r.post('/api/mobile/dialer/end', jsonAuth, (req, res) => {
  const d = getDb();
  const s = activeSession(d, req.user.id);
  if (!s) return res.json({ ok: true, stats: null });
  const stats = JSON.parse(s.stats || '{}');
  d.prepare("UPDATE dialer_sessions SET state='ended', ended_at=?, current_lead_id=NULL WHERE id=?").run(nowISO(), s.id);
  res.json({
    ok: true,
    stats: {
      attempted: stats.attempted || 0, connected: stats.connected || 0,
      followups: stats.followups || 0, skipped: stats.skipped || 0,
    },
  });
});

// ---------------- Follow-ups ----------------
r.get('/api/mobile/followups', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const tab = ['today', 'overdue', 'upcoming'].includes(req.query.tab) ? req.query.tab : 'today';
  const [t0, t1] = istDayRange(istDate());
  const conds = ['f.done=0', 'f.user_id=?']; const args = [u.id];
  if (tab === 'today') { conds.push('f.due_at>=? AND f.due_at<?'); args.push(t0, t1); }
  if (tab === 'overdue') { conds.push('f.due_at<?'); args.push(t0); }
  if (tab === 'upcoming') { conds.push('f.due_at>=?'); args.push(t1); }
  const rows = d.prepare(`SELECT f.id, f.lead_id, f.due_at, f.note, l.name AS lead_name, l.mobile AS lead_mobile,
      s.name AS status_name, s.color AS status_color
    FROM follow_ups f JOIN leads l ON l.id=f.lead_id LEFT JOIN statuses s ON s.id=l.status_id
    WHERE ${conds.join(' AND ')} ORDER BY f.due_at ASC LIMIT 300`).all(...args);
  res.json({ ok: true, tab, follow_ups: rows, counts: counts(d, u) });
});

function ownFollowUp(d, u, id) {
  const f = d.prepare('SELECT f.*, l.workspace_id FROM follow_ups f JOIN leads l ON l.id=f.lead_id WHERE f.id=?').get(id);
  if (!f) return null;
  if (u.role === 'employee' && f.user_id !== u.id) return null;
  if (f.workspace_id !== u.workspace_id) return null;
  return f;
}

r.post('/api/mobile/followups/:id/done', jsonAuth, (req, res) => {
  const d = getDb();
  const f = ownFollowUp(d, req.user, Number(req.params.id));
  if (f) {
    d.prepare('UPDATE follow_ups SET done=1, done_at=? WHERE id=?').run(nowISO(), f.id);
    touchLead(d, f.lead_id);
  }
  res.json({ ok: true, counts: counts(d, req.user) });
});

r.post('/api/mobile/followups/:id/reschedule', jsonAuth, (req, res) => {
  const d = getDb();
  const f = ownFollowUp(d, req.user, Number(req.params.id));
  const date = String((req.body || {}).date || '');
  if (f && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    d.prepare('UPDATE follow_ups SET due_at=? WHERE id=?').run(istToISO(date, '10:00'), f.id);
  }
  res.json({ ok: true, counts: counts(d, req.user) });
});

// ============================================================
// v2 additions (22 Dec 2026): dashboard/reports, call history,
// WhatsApp templates, add/edit lead, schedule follow-up, team
// live view, lead sources, app call-recording upload/playback.
// All additive; v1 app keeps working against these routes.
// ============================================================

function rangeBounds(range) {
  const today = istDate();
  if (range === 'week') {
    const [s] = istDayRange(addDaysIST(today, -6));
    const [, e] = istDayRange(today);
    return [s, e];
  }
  if (range === 'month') {
    const [s] = istDayRange(today.slice(0, 8) + '01');
    const [, e] = istDayRange(today);
    return [s, e];
  }
  return istDayRange(today); // today
}

function userStats(d, userId, t0, t1) {
  const row = d.prepare(`SELECT COUNT(*) calls,
      COALESCE(SUM(c.duration_sec),0) talk_sec,
      SUM(CASE WHEN s.counts_connected=1 THEN 1 ELSE 0 END) connected,
      SUM(CASE WHEN s.name='Converted' THEN 1 ELSE 0 END) converted
    FROM calls c LEFT JOIN statuses s ON s.id=c.status_id
    WHERE c.user_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<?`).get(userId, t0, t1);
  const fus = d.prepare('SELECT COUNT(*) c FROM follow_ups WHERE user_id=? AND created_at>=? AND created_at<?').get(userId, t0, t1).c;
  return {
    calls: row.calls || 0,
    connected: row.connected || 0,
    talk_sec: row.talk_sec || 0,
    converted: row.converted || 0,
    followups_set: fus,
  };
}

r.get('/api/mobile/dashboard', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const range = ['today', 'week', 'month'].includes(req.query.range) ? req.query.range : 'today';
  const [t0, t1] = rangeBounds(range);
  const mine = userStats(d, u.id, t0, t1);

  // Status breakdown of my calls in range
  const breakdown = d.prepare(`SELECT s.name, s.color, COUNT(*) c
    FROM calls c JOIN statuses s ON s.id=c.status_id
    WHERE c.user_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<?
    GROUP BY s.id ORDER BY c DESC`).all(u.id, t0, t1);

  // Last 7 days (IST) daily calls/connected for the mini chart
  const daily = [];
  for (let i = 6; i >= 0; i--) {
    const date = addDaysIST(istDate(), -i);
    const [s, e] = istDayRange(date);
    const row = d.prepare(`SELECT COUNT(*) calls,
        SUM(CASE WHEN st.counts_connected=1 THEN 1 ELSE 0 END) connected
      FROM calls c LEFT JOIN statuses st ON st.id=c.status_id
      WHERE c.user_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<?`).get(u.id, s, e);
    daily.push({ date, calls: row.calls || 0, connected: row.connected || 0 });
  }

  let team = null;
  if (u.role !== 'employee') {
    const users = d.prepare('SELECT id, name, role, last_active_at FROM users WHERE workspace_id=? AND active=1 ORDER BY name').all(u.workspace_id);
    team = users.map((x) => {
      const st = userStats(d, x.id, t0, t1);
      const onCall = d.prepare(`SELECT l.name AS lead_name FROM calls c JOIN leads l ON l.id=c.lead_id
        WHERE c.user_id=? AND c.state='started' ORDER BY c.started_at DESC LIMIT 1`).get(x.id);
      return {
        id: x.id, name: x.name, role: x.role, last_active_at: x.last_active_at,
        on_call: !!onCall, on_call_lead: onCall ? onCall.lead_name : null,
        call_log: callLogStats(d, x.id, t0, t1), ...st,
      };
    }).sort((a, b) => b.calls - a.calls);
  }

  res.json({ ok: true, range, mine, call_log: callLogStats(d, u.id, t0, t1), breakdown, daily, team, counts: counts(d, u) });
});

// Call history (mine, or team for manager/admin; optional user_id filter)
r.get('/api/mobile/calls', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  ensureRecordingTable(d);
  const [t0, t1] = rangeBounds(['today', 'week', 'month', 'all'].includes(req.query.range) ? req.query.range : 'week');
  const conds = ["c.state='completed'", 'l.workspace_id=?'];
  const args = [u.workspace_id];
  if (req.query.range !== 'all') { conds.push('c.saved_at>=? AND c.saved_at<?'); args.push(t0, t1); }
  if (u.role === 'employee' || req.query.scope !== 'team') { conds.push('c.user_id=?'); args.push(u.id); }
  if (req.query.user_id && u.role !== 'employee') { conds.push('c.user_id=?'); args.push(Number(req.query.user_id)); }
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const where = conds.join(' AND ');
  const total = d.prepare(`SELECT COUNT(*) c FROM calls c JOIN leads l ON l.id=c.lead_id WHERE ${where}`).get(...args).c;
  const rows = d.prepare(`SELECT c.id, c.lead_id, c.direction, c.remark, c.duration_sec, c.started_at, c.saved_at,
      c.follow_up_at, l.name AS lead_name, l.mobile AS lead_mobile,
      s.name AS status_name, s.color AS status_color, un.name AS user_name,
      (SELECT ar.id FROM app_recordings ar WHERE ar.call_id=c.id ORDER BY ar.id DESC LIMIT 1) AS recording_id
    FROM calls c JOIN leads l ON l.id=c.lead_id
    LEFT JOIN statuses s ON s.id=c.status_id LEFT JOIN users un ON un.id=c.user_id
    WHERE ${where} ORDER BY c.saved_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  res.json({ ok: true, total, calls: rows });
});

// WhatsApp templates + send log (message itself goes via wa.me from the phone)
r.get('/api/mobile/templates', jsonAuth, (req, res) => {
  const d = getDb();
  const rows = d.prepare('SELECT id, name, body FROM whatsapp_templates WHERE workspace_id=? AND active=1 ORDER BY name')
    .all(req.user.workspace_id);
  res.json({ ok: true, templates: rows });
});

r.post('/api/mobile/leads/:id/whatsapp-log', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const lead = d.prepare('SELECT * FROM leads WHERE id=?').get(Number(req.params.id));
  if (!canAccessLead(u, lead)) return res.status(404).json({ ok: false, error: 'not_found', msg: 'Lead not found.' });
  const templateId = (req.body || {}).template_id ? Number(req.body.template_id) : null;
  const message = String((req.body || {}).message || '').slice(0, 2000) || null;
  d.prepare('INSERT INTO whatsapp_logs (lead_id, user_id, template_id, message, created_at) VALUES (?,?,?,?,?)')
    .run(lead.id, u.id, templateId, message, nowISO());
  logEvent(d, lead.id, u.id, 'whatsapp', 'WhatsApp message sent from the app');
  touchLead(d, lead.id);
  res.json({ ok: true });
});

// Distinct lead sources (campaign filter)
r.get('/api/mobile/sources', jsonAuth, (req, res) => {
  const d = getDb();
  const rows = d.prepare(`SELECT source, COUNT(*) c FROM leads
    WHERE workspace_id=? AND source IS NOT NULL AND source<>''
    GROUP BY source ORDER BY c DESC LIMIT 50`).all(req.user.workspace_id);
  res.json({ ok: true, sources: rows });
});

// Team live view (manager/admin)
r.get('/api/mobile/team', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  if (u.role === 'employee') return res.status(403).json({ ok: false, error: 'forbidden', msg: 'Team view is for managers and admins.' });
  const [t0, t1] = istDayRange(istDate());
  const users = d.prepare('SELECT id, name, email, role, last_active_at FROM users WHERE workspace_id=? AND active=1 ORDER BY name').all(u.workspace_id);
  const team = users.map((x) => {
    const st = userStats(d, x.id, t0, t1);
    const onCall = d.prepare(`SELECT l.name AS lead_name, c.started_at FROM calls c JOIN leads l ON l.id=c.lead_id
      WHERE c.user_id=? AND c.state='started' ORDER BY c.started_at DESC LIMIT 1`).get(x.id);
    const myLeads = d.prepare('SELECT COUNT(*) c FROM leads WHERE workspace_id=? AND assigned_to=?').get(u.workspace_id, x.id).c;
    return {
      id: x.id, name: x.name, email: x.email, role: x.role, last_active_at: x.last_active_at,
      on_call: !!onCall, on_call_lead: onCall ? onCall.lead_name : null,
      on_call_since: onCall ? onCall.started_at : null, my_leads: myLeads, ...st,
    };
  });
  res.json({ ok: true, team });
});

// Users list for assignment picker (manager/admin; employees get just self)
r.get('/api/mobile/users', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  if (u.role === 'employee') return res.json({ ok: true, users: [{ id: u.id, name: u.name, role: u.role }] });
  const rows = d.prepare('SELECT id, name, role FROM users WHERE workspace_id=? AND active=1 ORDER BY name').all(u.workspace_id);
  res.json({ ok: true, users: rows });
});

// Add lead from the app
r.post('/api/mobile/leads', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const mobile = cleanMobile(b.mobile);
  if (!name) return res.status(400).json({ ok: false, error: 'no_name', msg: 'Please enter the lead name.' });
  if (!validMobile(mobile)) return res.status(400).json({ ok: false, error: 'bad_mobile', msg: 'Please enter a valid 10-digit mobile number.' });
  const dup = d.prepare('SELECT id, name FROM leads WHERE workspace_id=? AND mobile=?').get(u.workspace_id, mobile);
  if (dup && !b.force) {
    return res.status(409).json({
      ok: false, error: 'duplicate', msg: `This number already exists as "${dup.name}".`,
      existing: { id: dup.id, name: dup.name },
    });
  }
  let assignedTo = u.id;
  if (b.assigned_to && u.role !== 'employee') {
    const target = d.prepare('SELECT id FROM users WHERE id=? AND workspace_id=? AND active=1').get(Number(b.assigned_to), u.workspace_id);
    if (target) assignedTo = target.id;
  }
  let statusId = b.status_id ? Number(b.status_id) : null;
  if (statusId && !d.prepare('SELECT id FROM statuses WHERE id=? AND workspace_id=?').get(statusId, u.workspace_id)) statusId = null;
  if (!statusId) {
    const first = d.prepare('SELECT id FROM statuses WHERE workspace_id=? ORDER BY sort LIMIT 1').get(u.workspace_id);
    statusId = first ? first.id : null;
  }
  const priority = ['Hot', 'Warm', 'Cold'].includes(b.priority) ? b.priority : 'Warm';
  const now = nowISO();
  const id = d.prepare(`INSERT INTO leads (workspace_id, name, mobile, alt_mobile, email, city, source,
      status_id, assigned_to, priority, created_by, created_at, updated_at, last_activity_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    u.workspace_id, name, mobile,
    b.alt_mobile ? cleanMobile(b.alt_mobile) : null,
    String(b.email || '').trim() || null,
    String(b.city || '').trim() || null,
    String(b.source || '').trim() || 'App',
    statusId, assignedTo, priority, u.id, now, now, now).lastInsertRowid;
  logEvent(d, id, u.id, 'created', 'Lead added from the app');
  const lead = d.prepare(`${LEAD_SELECT} WHERE l.id=?`).get(id);
  res.json({ ok: true, lead: leadRow(lead) });
});

// Edit lead from the app
r.post('/api/mobile/leads/:id/update', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const lead = d.prepare('SELECT * FROM leads WHERE id=?').get(Number(req.params.id));
  if (!canAccessLead(u, lead)) return res.status(404).json({ ok: false, error: 'not_found', msg: 'Lead not found.' });
  const b = req.body || {};
  const sets = []; const args = [];
  if (b.name !== undefined) {
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ ok: false, error: 'no_name', msg: 'Name cannot be empty.' });
    sets.push('name=?'); args.push(name);
  }
  if (b.mobile !== undefined) {
    const mobile = cleanMobile(b.mobile);
    if (!validMobile(mobile)) return res.status(400).json({ ok: false, error: 'bad_mobile', msg: 'Please enter a valid 10-digit mobile number.' });
    sets.push('mobile=?'); args.push(mobile);
  }
  if (b.alt_mobile !== undefined) { sets.push('alt_mobile=?'); args.push(b.alt_mobile ? cleanMobile(b.alt_mobile) : null); }
  if (b.email !== undefined) { sets.push('email=?'); args.push(String(b.email || '').trim() || null); }
  if (b.city !== undefined) { sets.push('city=?'); args.push(String(b.city || '').trim() || null); }
  if (b.source !== undefined) { sets.push('source=?'); args.push(String(b.source || '').trim() || null); }
  if (['Hot', 'Warm', 'Cold'].includes(b.priority)) { sets.push('priority=?'); args.push(b.priority); }
  if (b.status_id) {
    const st = d.prepare('SELECT * FROM statuses WHERE id=? AND workspace_id=?').get(Number(b.status_id), u.workspace_id);
    if (st && lead.status_id !== st.id) {
      sets.push('status_id=?'); args.push(st.id);
      const oldSt = lead.status_id ? d.prepare('SELECT name FROM statuses WHERE id=?').get(lead.status_id) : null;
      logEvent(d, lead.id, u.id, 'status', `Status: ${oldSt ? oldSt.name : '—'} → ${st.name} (from the app)`);
    }
  }
  if (b.assigned_to && u.role !== 'employee') {
    const target = d.prepare('SELECT id, name FROM users WHERE id=? AND workspace_id=? AND active=1').get(Number(b.assigned_to), u.workspace_id);
    if (target && lead.assigned_to !== target.id) {
      sets.push('assigned_to=?'); args.push(target.id);
      logEvent(d, lead.id, u.id, 'assign', `Assigned to ${target.name} (from the app)`);
    }
  }
  if (sets.length) {
    sets.push('updated_at=?'); args.push(nowISO());
    d.prepare(`UPDATE leads SET ${sets.join(', ')} WHERE id=?`).run(...args, lead.id);
    touchLead(d, lead.id);
  }
  const fresh = d.prepare(`${LEAD_SELECT} WHERE l.id=?`).get(lead.id);
  res.json({ ok: true, lead: leadRow(fresh) });
});

// Schedule a follow-up directly (date + optional time, IST)
r.post('/api/mobile/leads/:id/followup', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const lead = d.prepare('SELECT * FROM leads WHERE id=?').get(Number(req.params.id));
  if (!canAccessLead(u, lead)) return res.status(404).json({ ok: false, error: 'not_found', msg: 'Lead not found.' });
  const b = req.body || {};
  let dueAt = null;
  if (b.due_at) {
    const t = new Date(b.due_at);
    if (!Number.isNaN(t.getTime())) dueAt = t.toISOString();
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) {
    const time = /^\d{2}:\d{2}$/.test(String(b.time || '')) ? b.time : '10:00';
    dueAt = istToISO(b.date, time);
  }
  if (!dueAt) return res.status(400).json({ ok: false, error: 'no_date', msg: 'Please choose a follow-up date.' });
  const note = String(b.note || '').trim() || null;
  const id = d.prepare('INSERT INTO follow_ups (lead_id, user_id, due_at, note, created_at) VALUES (?,?,?,?,?)')
    .run(lead.id, u.id, dueAt, note, nowISO()).lastInsertRowid;
  logEvent(d, lead.id, u.id, 'followup', 'Follow-up scheduled from the app');
  touchLead(d, lead.id);
  res.json({ ok: true, follow_up_id: id, due_at: dueAt, counts: counts(d, u) });
});

// Upcoming follow-ups for reminder scheduling on the phone (next 7 days)
r.get('/api/mobile/reminders', jsonAuth, (req, res) => {
  const d = getDb();
  const rows = d.prepare(`SELECT f.id, f.lead_id, f.due_at, f.note, l.name AS lead_name, l.mobile AS lead_mobile
    FROM follow_ups f JOIN leads l ON l.id=f.lead_id
    WHERE f.user_id=? AND f.done=0 AND f.due_at>=? AND f.due_at<?
    ORDER BY f.due_at ASC LIMIT 100`)
    .all(req.user.id, new Date(Date.now() - 3600e3).toISOString(), new Date(Date.now() + 7 * 86400e3).toISOString());
  res.json({ ok: true, reminders: rows });
});

// ---- App call recording upload / playback ----
// The phone records with the microphone (legitimate API only). What is
// captured depends on the phone: the caller's own voice always, the
// customer's voice only if the mic can hear it (e.g. speakerphone).
r.post('/api/mobile/calls/:id/recording', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  ensureRecordingTable(d);
  const call = d.prepare('SELECT * FROM calls WHERE id=?').get(Number(req.params.id));
  if (!call || call.user_id !== u.id) {
    return res.status(404).json({ ok: false, error: 'not_found', msg: 'Call not found.' });
  }
  const b64 = String((req.body || {}).audio_base64 || '');
  if (!b64) return res.status(400).json({ ok: false, error: 'no_audio', msg: 'No recording data received.' });
  let buf;
  try { buf = Buffer.from(b64, 'base64'); } catch (e) { buf = null; }
  if (!buf || buf.length < 1000) return res.status(400).json({ ok: false, error: 'bad_audio', msg: 'Recording data looks empty.' });
  if (buf.length > 12 * 1024 * 1024) return res.status(413).json({ ok: false, error: 'too_big', msg: 'Recording is too large to upload.' });
  const dir = path.join(DATA_DIR, 'app-recordings');
  fs.mkdirSync(dir, { recursive: true });
  const fileName = `call-${call.id}-${Date.now()}.m4a`;
  fs.writeFileSync(path.join(dir, fileName), buf);
  const dur = Math.max(0, parseInt((req.body || {}).duration_sec, 10) || 0) || null;
  const id = d.prepare(`INSERT INTO app_recordings (workspace_id, call_id, lead_id, user_id, file_name, duration_sec, size_bytes, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(u.workspace_id, call.id, call.lead_id, u.id, fileName, dur, buf.length, nowISO()).lastInsertRowid;
  res.json({ ok: true, recording_id: id });
});

r.get('/api/mobile/recordings/:id/audio', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  ensureRecordingTable(d);
  const rec = d.prepare('SELECT * FROM app_recordings WHERE id=?').get(Number(req.params.id));
  if (!rec || rec.workspace_id !== u.workspace_id) return res.status(404).json({ ok: false, msg: 'Recording not found.' });
  if (u.role === 'employee' && rec.user_id !== u.id) return res.status(403).json({ ok: false, msg: 'You can only play your own recordings.' });
  const file = path.join(DATA_DIR, 'app-recordings', path.basename(rec.file_name));
  if (!fs.existsSync(file)) return res.status(404).json({ ok: false, msg: 'Recording file is missing on the server.' });
  res.setHeader('Content-Type', 'audio/mp4');
  res.setHeader('Content-Length', fs.statSync(file).size);
  fs.createReadStream(file).pipe(res);
});


// ---- Phone call-log sync + automatic statistics (v2.1) ----
// The app sends entries from the phone's own call log. Dedupe key is
// number10|started_at_ms|type per user, so re-sending is always safe.
// Numbers are matched to CRM leads in the same workspace (mobile or
// alt_mobile), preferring a lead assigned to the syncing user.
r.post('/api/mobile/call-log/sync', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  ensureCallLogTable(d);
  const entries = Array.isArray((req.body || {}).entries) ? req.body.entries : null;
  if (!entries) return res.status(400).json({ ok: false, error: 'no_entries', msg: 'No call log entries received.' });
  if (entries.length > 500) return res.status(400).json({ ok: false, error: 'too_many', msg: 'Please sync at most 500 entries at a time.' });
  const now = nowISO();
  const maxMs = Date.now() + 86400e3; // tolerate small clock differences
  const findLead = d.prepare(`SELECT id FROM leads WHERE workspace_id=? AND (mobile=? OR alt_mobile=?)
    ORDER BY (assigned_to=?) DESC, id ASC LIMIT 1`);
  const insert = d.prepare(`INSERT OR IGNORE INTO app_call_log
    (workspace_id, user_id, lead_id, number, number10, type, started_at_ms, started_at, duration_sec, dedupe_key, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  let inserted = 0; let duplicates = 0; let skipped = 0; let matched = 0;
  const tx = d.transaction((rows) => {
    for (const e of rows) {
      const type = String((e || {}).type || '').toLowerCase();
      const startedMs = Math.floor(Number((e || {}).started_at_ms));
      const digits = String((e || {}).number || '').replace(/\D/g, '');
      if (!CALL_LOG_TYPES.includes(type) || !Number.isFinite(startedMs) || startedMs <= 0 ||
          startedMs > maxMs || digits.length < 7) { skipped++; continue; }
      const number10 = digits.slice(-10);
      const duration = Math.min(86400, Math.max(0, Math.floor(Number(e.duration_sec) || 0)));
      const lead = number10.length === 10 ? findLead.get(u.workspace_id, number10, number10, u.id) : null;
      const info = insert.run(
        u.workspace_id, u.id, lead ? lead.id : null,
        String(e.number).slice(0, 32), number10, type,
        startedMs, new Date(startedMs).toISOString(), duration,
        `${number10}|${startedMs}|${type}`, now);
      if (info.changes > 0) { inserted++; if (lead) matched++; } else duplicates++;
    }
  });
  tx(entries);
  const last = d.prepare('SELECT MAX(started_at_ms) m FROM app_call_log WHERE user_id=?').get(u.id).m;
  res.json({ ok: true, inserted, duplicates, skipped, matched_leads: matched, last_started_at_ms: last || null });
});

// Automatic statistics: total / connected / not connected / missed /
// incoming / outgoing / total talk time (today | week | month, IST).
// Managers/admins may pass scope=team or user_id for a team member.
r.get('/api/mobile/call-log/stats', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const range = ['today', 'week', 'month'].includes(req.query.range) ? req.query.range : 'today';
  const [t0, t1] = rangeBounds(range);
  let targetId = u.id;
  if (req.query.user_id && u.role !== 'employee') {
    const target = d.prepare('SELECT id FROM users WHERE id=? AND workspace_id=?').get(Number(req.query.user_id), u.workspace_id);
    if (target) targetId = target.id;
  }
  res.json({ ok: true, range, user_id: targetId, stats: callLogStats(d, targetId, t0, t1) });
});

// Synced call-log entries, newest first, with matched lead if any.
r.get('/api/mobile/call-log', jsonAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  ensureCallLogTable(d);
  const range = ['today', 'week', 'month', 'all'].includes(req.query.range) ? req.query.range : 'week';
  const conds = ['cl.workspace_id=?'];
  const args = [u.workspace_id];
  if (u.role === 'employee' || req.query.scope !== 'team') { conds.push('cl.user_id=?'); args.push(u.id); }
  if (req.query.user_id && u.role !== 'employee') { conds.push('cl.user_id=?'); args.push(Number(req.query.user_id)); }
  if (range !== 'all') {
    const [t0, t1] = rangeBounds(range);
    conds.push('cl.started_at>=? AND cl.started_at<?'); args.push(t0, t1);
  }
  if (CALL_LOG_TYPES.includes(String(req.query.type || ''))) { conds.push('cl.type=?'); args.push(req.query.type); }
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const where = conds.join(' AND ');
  const total = d.prepare(`SELECT COUNT(*) c FROM app_call_log cl WHERE ${where}`).get(...args).c;
  const rows = d.prepare(`SELECT cl.id, cl.lead_id, cl.number, cl.number10, cl.type,
      cl.started_at_ms, cl.started_at, cl.duration_sec, cl.user_id,
      l.name AS lead_name, un.name AS user_name
    FROM app_call_log cl
    LEFT JOIN leads l ON l.id=cl.lead_id
    LEFT JOIN users un ON un.id=cl.user_id
    WHERE ${where} ORDER BY cl.started_at_ms DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  res.json({ ok: true, total, entries: rows });
});

module.exports = r;
