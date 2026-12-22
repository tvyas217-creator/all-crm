'use strict';
const express = require('express');
const { getDb } = require('../db');
const { esc, nowISO, fmtDT } = require('../lib/util');
const { page, statusChip, info, icon, avatar, pageHead } = require('../lib/layout');
const { requireAuth } = require('../lib/auth');

const r = express.Router();

function activeSession(d, userId) {
  return d.prepare("SELECT * FROM dialer_sessions WHERE user_id=? AND state='active' ORDER BY id DESC").get(userId);
}

r.get('/dialer', requireAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const s = activeSession(d, u.id);
  const sts = d.prepare('SELECT * FROM statuses WHERE workspace_id=? ORDER BY sort').all(u.workspace_id);
  const body = `${pageHead('Auto Dialer', 'Work through your leads one by one — call, save the status, and the next lead appears automatically.' + info('A calling session works through your leads one by one: tap Call, talk via your own SIM, save the status, and the next lead appears automatically. Leads marked Not Picked, Busy or Switched Off go into the redial queue and come back at the end of the session — redial attempts per session can be set in Settings.'))}
  ${s ? `<div class="card" style="border-color:#a7f3d0;background:var(--primary-soft)"><h3 style="margin-top:0">A Session Is Already Running</h3>
    <p class="mut" style="margin-top:0">${JSON.parse(s.queue).length} leads left in the queue · redial queue: ${JSON.parse(s.redial).length}</p>
    <div class="rowflex"><a class="btn" href="/dialer/session">Resume Session →</a>
    <form method="post" action="/dialer/end" style="margin:0"><button class="btn danger-ghost" type="submit">End Session</button></form></div></div>` : ''}
  <div class="card"><div class="card-head" style="padding:0 0 14px"><h3>New Calling Session</h3></div>
    <p class="mut">Choose a filter — leads appear one by one in the session. Tap Call and your phone's dialer opens (the call goes via your SIM); come back, save the status, and the next lead appears automatically. Leads marked Not Picked / Busy / Switched Off go to the redial queue and return at the end of the session.</p>
    <form method="post" action="/dialer/start">
      <div class="grid2">
      <div><label>Status Filter</label>
      <select name="status_id"><option value="">All Statuses</option>${sts.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>
      <div class="hint">Only leads currently in this status will be queued.</div></div>
      <div><label>Source Filter (optional)</label>
      <input name="source" placeholder="e.g. IndiaMART">
      <div class="hint">Leave blank to include every source.</div></div>
      ${u.role !== 'employee' ? `<div><label>Whose leads?</label><select name="scope"><option value="mine">Only mine</option><option value="all">Whole workspace</option><option value="unassigned">Only unassigned</option></select></div>` : ''}
      </div>
      <p style="margin:18px 0 0"><button class="btn lg block" type="submit">${icon('dialer', 19)} Start Calling Session</button></p>
    </form></div>
  <div class="grid3">
    <div class="card" style="margin-bottom:0"><h3 style="margin-top:0">1. Call</h3><p class="mut small" style="margin:0">The lead appears with a big Call button. Your phone dialer opens and the call goes through your own SIM.</p></div>
    <div class="card" style="margin-bottom:0"><h3 style="margin-top:0">2. Save the outcome</h3><p class="mut small" style="margin:0">Pick the status, add a remark and set a follow-up if needed — it takes 2–3 taps.</p></div>
    <div class="card" style="margin-bottom:0"><h3 style="margin-top:0">3. Next lead</h3><p class="mut small" style="margin:0">The next lead loads automatically. Not Picked / Busy / Switched Off leads return via the redial queue.</p></div>
  </div>`;
  res.send(page(req, { title: 'Auto Dialer', body, active: 'dialer' }));
});

r.post('/dialer/start', requireAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const old = activeSession(d, u.id);
  if (old) d.prepare("UPDATE dialer_sessions SET state='ended', ended_at=? WHERE id=?").run(nowISO(), old.id);
  const conds = ['workspace_id=?']; const args = [u.workspace_id];
  if (u.role === 'employee' || req.body.scope === 'mine') { conds.push('assigned_to=?'); args.push(u.id); }
  else if (req.body.scope === 'unassigned') conds.push('assigned_to IS NULL');
  if (req.body.status_id) { conds.push('status_id=?'); args.push(Number(req.body.status_id)); }
  if (req.body.source) { conds.push('source=?'); args.push(String(req.body.source).trim()); }
  const ids = d.prepare(`SELECT id FROM leads WHERE ${conds.join(' AND ')} ORDER BY last_activity_at ASC, id ASC LIMIT 500`).all(...args).map((x) => x.id);
  if (!ids.length) { req.session.flash = { type: 'err', msg: 'No leads found for this filter.' }; return res.redirect('/dialer'); }
  d.prepare(`INSERT INTO dialer_sessions (user_id, workspace_id, filters, queue, redial, attempts, stats, created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(u.id, u.workspace_id, JSON.stringify({ status_id: req.body.status_id || '', source: req.body.source || '' }),
      JSON.stringify(ids), '[]', '{}', JSON.stringify({ attempted: 0, connected: 0, followups: 0, skipped: 0 }), nowISO());
  res.redirect('/dialer/session');
});

function summaryHtml(s) {
  const st = JSON.parse(s.stats || '{}');
  return `${pageHead('Session Summary', 'Here is how this calling session went.')}
  <div class="card">
  <div class="stats">
    <div class="stat"><span class="ic">${icon('phone', 19)}</span><div class="n">${st.attempted || 0}</div><div class="l">Calls Attempted</div></div>
    <div class="stat green"><span class="ic">${icon('check', 19)}</span><div class="n">${st.connected || 0}</div><div class="l">Connected</div></div>
    <div class="stat amber"><span class="ic">${icon('followups', 19)}</span><div class="n">${st.followups || 0}</div><div class="l">Follow-ups Set</div></div>
    <div class="stat"><span class="ic">${icon('chart', 19)}</span><div class="n">${st.skipped || 0}</div><div class="l">Skipped</div></div>
  </div>
  <form method="post" action="/dialer/end" style="margin:0"><button class="btn lg block" type="submit">Close Session</button></form>
  <p class="center" style="margin:14px 0 0"><a href="/dialer">Start a new session →</a></p></div>`;
}

r.get('/dialer/session', requireAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const s = activeSession(d, u.id);
  if (!s) { req.session.flash = { type: 'err', msg: 'No active session.' }; return res.redirect('/dialer'); }
  let queue = JSON.parse(s.queue); const redial = JSON.parse(s.redial);
  let lead = null;
  if (s.current_lead_id) lead = d.prepare('SELECT * FROM leads WHERE id=?').get(s.current_lead_id);
  if (!lead) {
    while (queue.length && !lead) {
      const id = queue.shift();
      lead = d.prepare('SELECT * FROM leads WHERE id=?').get(id);
    }
    if (!lead && redial.length) {
      queue = redial.slice();
      d.prepare("UPDATE dialer_sessions SET queue=?, redial='[]' WHERE id=?").run(JSON.stringify(queue), s.id);
      return res.redirect('/dialer/session');
    }
    d.prepare('UPDATE dialer_sessions SET queue=?, current_lead_id=? WHERE id=?').run(JSON.stringify(queue), lead ? lead.id : null, s.id);
  }
  if (!lead) return res.send(page(req, { title: 'Session Summary', body: summaryHtml(s), active: 'dialer' }));

  const st = lead.status_id ? d.prepare('SELECT * FROM statuses WHERE id=?').get(lead.status_id) : null;
  const lastCall = d.prepare("SELECT c.*, s2.name AS status_name FROM calls c LEFT JOIN statuses s2 ON s2.id=c.status_id WHERE c.lead_id=? AND c.state='completed' ORDER BY c.saved_at DESC LIMIT 1").get(lead.id);
  const fus = d.prepare('SELECT * FROM follow_ups WHERE lead_id=? ORDER BY due_at DESC LIMIT 3').all(lead.id);
  const remaining = queue.length + redial.length + 1;
  const sessStats = JSON.parse(s.stats || '{}');
  const doneCount = (sessStats.attempted || 0) + (sessStats.skipped || 0);
  const totalCount = doneCount + remaining;
  const pct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;
  const body = `<div class="rowflex" style="justify-content:space-between;margin-bottom:8px">
    <span class="small mut" style="font-weight:700">CALLING SESSION</span>
    <span class="small mut"><b style="color:var(--ink)">${remaining}</b> lead${remaining === 1 ? '' : 's'} remaining${redial.length ? ' · redial: ' + redial.length : ''} · ${doneCount} done</span></div>
  <div class="progress" style="margin-bottom:16px" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Session progress"><i style="width:${pct}%"></i></div>
  <div class="dialer-hero"><div class="bigcall" style="padding:10px 6px">
    <div class="rowflex" style="justify-content:center">${avatar(lead.name, 'lg')}</div>
    <div class="rowflex" style="justify-content:center;margin-top:12px">${statusChip(st)}<span class="prio-${lead.priority}">${lead.priority} priority</span></div>
    <h1 style="color:#fff;font-size:28px;margin:10px 0 0">${esc(lead.name)}</h1>
    <div class="num">+91 ${esc(lead.mobile)}</div>
    <p class="mut" style="margin:4px 0 0">${esc(lead.city || '')}${lead.city && lead.source ? ' · ' : ''}${esc(lead.source || '')} · <a href="/leads/${lead.id}" target="_blank">Full record →</a></p>
  </div></div>
  <div class="card">
    ${lastCall ? `<p style="margin-top:0"><b>Last call:</b> ${esc(lastCall.status_name || '')} — ${esc(lastCall.remark || 'no remark')} <span class="mut">(${fmtDT(lastCall.saved_at)})</span></p>` : '<p class="mut" style="margin-top:0">This will be the first call to this lead.</p>'}
    ${fus.length ? `<p><b>Follow-up history:</b><br>${fus.map((f) => `${fmtDT(f.due_at)} — ${f.done ? '<span class="due-today">done</span>' : '<span class="overdue">pending</span>'}`).join('<br>')}</p>` : ''}
    <form method="post" action="/calls/start" style="margin:0"><input type="hidden" name="lead_id" value="${lead.id}"><input type="hidden" name="via" value="session"><input type="hidden" name="return_to" value="/dialer/session">
      <button class="btn lg block" type="submit" style="min-height:62px;font-size:20px">${icon('phone', 21)} Call Now</button></form>
    <div class="rowflex" style="margin-top:10px">
      <form method="post" action="/dialer/skip" style="flex:1;margin:0"><button class="btn ghost block" type="submit">Skip — Next Lead</button></form>
      <form method="post" action="/dialer/end" style="flex:1;margin:0"><button class="btn danger-ghost block" type="submit">End Session</button></form>
    </div>
  </div>`;
  res.send(page(req, { title: 'Dialer — ' + lead.name, body, active: 'dialer' }));
});

r.post('/dialer/skip', requireAuth, (req, res) => {
  const d = getDb(); const s = activeSession(d, req.user.id);
  if (s) {
    const stats = JSON.parse(s.stats || '{}'); stats.skipped = (stats.skipped || 0) + 1;
    d.prepare('UPDATE dialer_sessions SET current_lead_id=NULL, stats=? WHERE id=?').run(JSON.stringify(stats), s.id);
  }
  res.redirect('/dialer/session');
});

r.post('/dialer/end', requireAuth, (req, res) => {
  const d = getDb(); const s = activeSession(d, req.user.id);
  if (!s) return res.redirect('/dialer');
  d.prepare("UPDATE dialer_sessions SET state='ended', ended_at=? WHERE id=?").run(nowISO(), s.id);
  res.send(page(req, { title: 'Session Summary', body: summaryHtml(s), active: 'dialer' }));
});

module.exports = r;
