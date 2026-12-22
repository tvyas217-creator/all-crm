'use strict';
const express = require('express');
const { getDb, touchLead } = require('../db');
const { esc, nowISO, fmtDT, fmtD, istDate, istDayRange, istToISO } = require('../lib/util');
const { page, info, icon, avatar, pageHead, emptyState } = require('../lib/layout');
const { requireAuth } = require('../lib/auth');

const r = express.Router();

r.get('/followups', requireAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const tab = ['today', 'overdue', 'upcoming'].includes(req.query.tab) ? req.query.tab : 'today';
  const today = istDate(); const [t0, t1] = istDayRange(today);
  const teamView = u.role !== 'employee' && req.query.scope === 'team';
  const conds = ['f.done=0'];
  const args = [];
  if (teamView) { conds.push('l.workspace_id=?'); args.push(u.workspace_id); }
  else { conds.push('f.user_id=?'); args.push(u.id); }
  if (tab === 'today') { conds.push('f.due_at>=? AND f.due_at<?'); args.push(t0, t1); }
  if (tab === 'overdue') { conds.push('f.due_at<?'); args.push(t0); }
  if (tab === 'upcoming') { conds.push('f.due_at>=?'); args.push(t1); }
  const rows = d.prepare(`SELECT f.*, l.name AS lead_name, l.mobile AS lead_mobile, un.name AS owner_name
    FROM follow_ups f JOIN leads l ON l.id=f.lead_id LEFT JOIN users un ON un.id=f.user_id
    WHERE ${conds.join(' AND ')} ORDER BY f.due_at ASC LIMIT 300`).all(...args);
  const counts = {
    today: d.prepare(`SELECT COUNT(*) c FROM follow_ups f JOIN leads l ON l.id=f.lead_id WHERE ${teamView ? 'l.workspace_id=?' : 'f.user_id=?'} AND f.done=0 AND f.due_at>=? AND f.due_at<?`).get(teamView ? u.workspace_id : u.id, t0, t1).c,
    overdue: d.prepare(`SELECT COUNT(*) c FROM follow_ups f JOIN leads l ON l.id=f.lead_id WHERE ${teamView ? 'l.workspace_id=?' : 'f.user_id=?'} AND f.done=0 AND f.due_at<?`).get(teamView ? u.workspace_id : u.id, t0).c,
    upcoming: d.prepare(`SELECT COUNT(*) c FROM follow_ups f JOIN leads l ON l.id=f.lead_id WHERE ${teamView ? 'l.workspace_id=?' : 'f.user_id=?'} AND f.done=0 AND f.due_at>=?`).get(teamView ? u.workspace_id : u.id, t1).c,
  };
  const groups = [];
  rows.forEach((f) => {
    const key = istDate(new Date(f.due_at));
    const g = groups[groups.length - 1];
    if (g && g.key === key) g.items.push(f);
    else groups.push({ key, label: key === today ? 'Today · ' + fmtD(f.due_at) : fmtD(f.due_at), items: [f] });
  });
  const emptyCopy = {
    today: ['Nothing due today', 'No follow-ups are scheduled for today. Check Upcoming to plan ahead, or set a follow-up from the after-call sheet.'],
    overdue: ['No overdue follow-ups', 'Nothing is overdue — every follow-up is on track. Great work!'],
    upcoming: ['Nothing upcoming', 'No future follow-ups are scheduled yet. They are created from the after-call sheet when you pick a follow-up date.'],
  }[tab];
  const body = `${pageHead('Follow-Ups', (teamView ? 'Whole team' : 'Your') + ' call reminders — call the lead, then mark Done or reschedule.' + info('Follow-ups are your call reminders, set from the after-call sheet. Today shows what is due today, Overdue shows missed ones, and Upcoming shows future ones. Mark a follow-up Done when finished, or Reschedule it to a later date. Managers can switch between their own follow-ups and the whole team\'s.'),
    u.role !== 'employee' ? `<a class="btn ghost" href="/followups?tab=${tab}${teamView ? '' : '&scope=team'}">${teamView ? 'Mine Only' : 'Whole Team'}</a>` : '')}
  <div class="tabs" role="tablist">
    <a class="${tab === 'today' ? 'on' : ''}" href="/followups?tab=today${teamView ? '&scope=team' : ''}">Today (${counts.today})</a>
    <a class="${tab === 'overdue' ? 'on' : ''}" href="/followups?tab=overdue${teamView ? '&scope=team' : ''}">Overdue (${counts.overdue})</a>
    <a class="${tab === 'upcoming' ? 'on' : ''}" href="/followups?tab=upcoming${teamView ? '&scope=team' : ''}">Upcoming (${counts.upcoming})</a>
  </div>
  ${rows.length ? groups.map((g) => `<div class="card flush"><div class="card-head"><h3 class="${tab === 'overdue' ? 'overdue' : tab === 'today' ? 'due-today' : ''}">${esc(g.label)}</h3><span class="mut small">${g.items.length} follow-up${g.items.length === 1 ? '' : 's'}</span></div>
    <div class="card-body" style="padding-top:6px;padding-bottom:6px">${g.items.map((f) => `<div style="border-bottom:1px solid var(--line2);padding-bottom:11px"><div class="leadrow" style="border-bottom:0;padding-bottom:6px">${avatar(f.lead_name)}
      <div class="info"><a class="nm" href="/leads/${f.lead_id}" style="color:var(--ink)">${esc(f.lead_name)}</a>
      <div class="sub">${esc(f.lead_mobile)} · <span class="${tab === 'overdue' ? 'overdue' : tab === 'today' ? 'due-today' : ''}">Due ${fmtDT(f.due_at)}</span>${teamView && f.owner_name ? ' · Owner: ' + esc(f.owner_name) : ''}</div>
      ${f.note ? `<div class="sub" style="white-space:normal">${esc(f.note)}</div>` : ''}</div>
      <form method="post" action="/calls/start" style="margin:0"><input type="hidden" name="lead_id" value="${f.lead_id}"><input type="hidden" name="return_to" value="/followups?tab=${tab}"><button class="callbtn" type="submit" title="Call ${esc(f.lead_name)}" aria-label="Call ${esc(f.lead_name)}">${icon('phone', 20)}</button></form>
    </div>
    <div class="rowflex" style="padding:0 4px">
      <form method="post" action="/followups/${f.id}/done" style="margin:0"><button class="btn sm" type="submit">${icon('check', 15)} Mark Done</button></form>
      <form method="post" action="/followups/${f.id}/reschedule" class="rowflex" style="margin:0"><input type="date" name="date" required style="min-height:38px;max-width:170px" aria-label="Reschedule date"><button class="btn sm ghost" type="submit">Reschedule</button></form>
    </div></div>`).join('')}</div></div>`).join('')
    : `<div class="card flush">${emptyState('followups', emptyCopy[0], emptyCopy[1], '<a class="btn ghost" href="/leads">View Leads</a>')}</div>`}`;
  res.send(page(req, { title: 'Follow-Ups', body, active: 'followups' }));
});

function ownFollowUp(d, u, id) {
  const f = d.prepare('SELECT f.*, l.workspace_id FROM follow_ups f JOIN leads l ON l.id=f.lead_id WHERE f.id=?').get(id);
  if (!f) return null;
  if (u.role === 'employee' && f.user_id !== u.id) return null;
  if (f.workspace_id !== u.workspace_id) return null;
  return f;
}

r.post('/followups/:id/done', requireAuth, (req, res) => {
  const d = getDb(); const f = ownFollowUp(d, req.user, req.params.id);
  if (f) { d.prepare('UPDATE follow_ups SET done=1, done_at=? WHERE id=?').run(nowISO(), f.id); touchLead(d, f.lead_id); }
  res.redirect(req.get('referer') || '/followups');
});

r.post('/followups/:id/reschedule', requireAuth, (req, res) => {
  const d = getDb(); const f = ownFollowUp(d, req.user, req.params.id);
  if (f && req.body.date) d.prepare('UPDATE follow_ups SET due_at=? WHERE id=?').run(istToISO(req.body.date, '10:00'), f.id);
  res.redirect(req.get('referer') || '/followups');
});

module.exports = r;
