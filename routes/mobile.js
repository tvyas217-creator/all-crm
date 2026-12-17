'use strict';
// Mobile JSON API for the All CRM Android app (com.wappblaster.allcrm).
// Additive only: same session-cookie auth as the web UI, JSON in/out.
// The web routes are untouched; this file only adds /api/mobile/* endpoints.
const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb, touchLead, logEvent, audit } = require('../db');
const { nowISO, istDate, addDaysIST, istToISO, istDayRange } = require('../lib/util');
const { canAccessLead } = require('../lib/auth');
const { workspaceAccess } = require('../lib/plans');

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
  return { pending, due_today: dueToday, overdue, my_leads: myLeads, calls_today: callsToday, connected_today: connectedToday };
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
  const calls = d.prepare(`SELECT c.id, c.direction, c.state, c.remark, c.duration_sec, c.started_at, c.saved_at,
      c.follow_up_at, s.name AS status_name, s.color AS status_color, un.name AS user_name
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
  return {
    session_id: s.id,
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
  const ids = d.prepare(`SELECT id FROM leads WHERE ${conds.join(' AND ')} ORDER BY last_activity_at ASC, id ASC LIMIT 500`)
    .all(...args).map((x) => x.id);
  if (!ids.length) return res.status(400).json({ ok: false, error: 'no_leads', msg: 'No leads found for this filter.' });
  const sid = d.prepare(`INSERT INTO dialer_sessions (user_id, workspace_id, filters, queue, redial, attempts, stats, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(u.id, u.workspace_id,
    JSON.stringify({ status_id: (req.body || {}).status_id || '', source: (req.body || {}).source || '', via: 'app' }),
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

module.exports = r;
