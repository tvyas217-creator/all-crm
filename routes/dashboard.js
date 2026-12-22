'use strict';
const express = require('express');
const { getDb } = require('../db');
const { esc, istDate, istDayRange, addDaysIST, timeAgo } = require('../lib/util');
const { page, icon, avatar, pageHead, emptyState } = require('../lib/layout');
const { requireAuth } = require('../lib/auth');

const r = express.Router();

function feedRows(d, wsId, limit = 12) {
  return d.prepare(`SELECT c.*, u.name AS user_name, l.name AS lead_name, l.id AS lid, s.name AS status_name, s.color AS status_color
    FROM calls c JOIN users u ON u.id=c.user_id JOIN leads l ON l.id=c.lead_id LEFT JOIN statuses s ON s.id=c.status_id
    WHERE l.workspace_id=? AND c.state='completed' ORDER BY c.saved_at DESC LIMIT ?`).all(wsId, limit);
}

function feedHtml(rows) {
  if (!rows.length) return emptyState('phone', 'No call activity yet', 'Completed calls will appear here as your team starts calling.');
  return rows.map((c) => `<div class="leadrow">${avatar(c.user_name, 'sm')}<div class="info"><div class="nm" style="font-size:14.5px">${esc(c.user_name)} <span class="mut" style="font-weight:500">called</span> <a href="/leads/${c.lid}">${esc(c.lead_name)}</a></div>
    <div class="sub">${c.status_name ? `<span class="chip" style="background:${esc(c.status_color)}">${esc(c.status_name)}</span> ` : ''}${esc(c.remark || '')} · ${timeAgo(c.saved_at)}</div></div></div>`).join('');
}

// Calls per day for the last 7 IST days (oldest → today), scoped by SQL fragment.
function last7Days(d, today, whereSql, params) {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const date = addDaysIST(today, -i);
    const [a, b] = istDayRange(date);
    const c = d.prepare(`SELECT COUNT(*) c FROM calls c JOIN leads l ON l.id=c.lead_id WHERE c.state='completed' AND c.saved_at>=? AND c.saved_at<? AND ${whereSql}`).get(a, b, ...params).c;
    const label = i === 0 ? 'Today' : new Date(date + 'T12:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'Asia/Kolkata' });
    days.push({ label, c });
  }
  return days;
}

function barsHtml(days) {
  const max = Math.max(1, ...days.map((x) => x.c));
  return `<div class="bars">${days.map((x, i) => `<div class="bcol"><span class="bv">${x.c || ''}</span><div class="bar${i === days.length - 1 ? '' : ' alt'}" style="height:${Math.max(3, Math.round((x.c / max) * 100))}%" title="${esc(x.label)}: ${x.c} calls"></div><span class="bl">${esc(x.label)}</span></div>`).join('')}</div>`;
}

function statCard(cls, ic, n, label, delta = '') {
  return `<div class="stat ${cls}"><span class="ic">${icon(ic, 19)}</span><div class="n">${n}</div><div class="l">${label}</div>${delta ? `<div class="d">${delta}</div>` : ''}</div>`;
}

function fmtTalk(sec) {
  sec = Number(sec || 0);
  if (!sec) return '0 min';
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m} min`;
}

r.get('/', requireAuth, (req, res) => {
  const d = getDb();
  const u = req.user;
  const today = istDate();
  const [t0, t1] = istDayRange(today);
  const dow = (new Date(today + 'T12:00:00+05:30').getUTCDay() + 6) % 7; // 0=Mon
  const monday = addDaysIST(today, -dow);
  const [w0] = istDayRange(monday);
  const dateLine = new Date(today + 'T12:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

  let body = pageHead(`Welcome back, ${esc(u.name.split(' ')[0])}`, dateLine,
    `<a class="btn" href="/dialer">${icon('dialer', 18)} Start Calling</a><a class="btn ghost" href="/leads/new">${icon('plus', 18)} Add Lead</a>`);

  if (u.role === 'employee') {
    const myLeads = d.prepare('SELECT COUNT(*) c FROM leads WHERE assigned_to=?').get(u.id).c;
    const callsToday = d.prepare("SELECT COUNT(*) c, COALESCE(SUM(duration_sec),0) talk FROM calls WHERE user_id=? AND state='completed' AND saved_at>=? AND saved_at<?").get(u.id, t0, t1);
    const connToday = d.prepare(`SELECT COUNT(*) c FROM calls c JOIN statuses s ON s.id=c.status_id WHERE c.user_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<? AND s.counts_connected=1`).get(u.id, t0, t1).c;
    const fuDue = d.prepare('SELECT COUNT(*) c FROM follow_ups WHERE user_id=? AND done=0 AND due_at<?').get(u.id, t1).c;
    const fuOver = d.prepare('SELECT COUNT(*) c FROM follow_ups WHERE user_id=? AND done=0 AND due_at<?').get(u.id, t0).c;
    const pending = d.prepare("SELECT COUNT(*) c FROM calls WHERE user_id=? AND state='started'").get(u.id).c;
    const weekCalls = d.prepare("SELECT COUNT(*) c FROM calls WHERE user_id=? AND state='completed' AND saved_at>=?").get(u.id, w0).c;
    const weekConv = d.prepare(`SELECT COUNT(*) c FROM calls c JOIN leads l ON l.id=c.lead_id JOIN statuses s ON s.id=l.status_id WHERE c.user_id=? AND c.state='completed' AND c.saved_at>=? AND s.name='Converted'`).get(u.id, w0).c;
    const days = last7Days(d, today, 'c.user_id=?', [u.id]);
    body += `<div class="stats">
      ${statCard('', 'leads', myLeads, 'My Leads', `<a href="/leads?assigned=me">View my leads →</a>`)}
      ${statCard('green', 'phone', callsToday.c, "Today's Calls", `${connToday} connected · ${fmtTalk(callsToday.talk)} talk time`)}
      ${statCard('amber', 'followups', fuDue, 'Follow-ups Due', fuOver ? `<span class="overdue">${fuOver} overdue</span>` : 'Due by end of today')}
      ${statCard(pending ? 'red' : '', 'pending', pending, 'Pending Dispositions', pending ? `<a href="/pending">Fill now →</a>` : 'All caught up')}
    </div>
    ${fuOver ? `<div class="flash err">${fuOver} follow-up${fuOver === 1 ? ' is' : 's are'} overdue — please clear ${fuOver === 1 ? 'it' : 'them'} first. <a href="/followups?tab=overdue">View overdue →</a></div>` : ''}
    ${pending ? `<div class="flash err">${pending} call${pending === 1 ? '' : 's'} still need${pending === 1 ? 's' : ''} a status/remark. <a href="/pending">Fill now →</a></div>` : ''}
    <div class="cols"><div>
      <div class="card"><div class="rowflex" style="justify-content:space-between"><h3 style="margin:0">Calls — Last 7 Days</h3><span class="small mut">This week: <b>${weekCalls}</b> calls · <b>${weekConv}</b> converted</span></div>
      ${barsHtml(days)}
      <div class="rowflex" style="margin-top:14px"><a class="btn" href="/dialer">${icon('dialer', 18)} Start Calling</a><a class="btn ghost" href="/followups">${icon('followups', 18)} Follow-ups (${fuDue})</a><a class="btn ghost" href="/leads?assigned=me">${icon('leads', 18)} My Leads</a></div></div>
    </div><div>
      <div class="card flush"><div class="card-head"><h3>My Recent Activity</h3></div><div class="card-body" style="padding-top:6px;padding-bottom:8px"><div data-live-feed>${feedHtml(feedRows(d, u.workspace_id).filter((x) => x.user_id === u.id))}</div></div></div>
    </div></div>`;
  } else {
    const totalLeads = d.prepare('SELECT COUNT(*) c FROM leads WHERE workspace_id=?').get(u.workspace_id).c;
    const unassigned = d.prepare('SELECT COUNT(*) c FROM leads WHERE workspace_id=? AND assigned_to IS NULL').get(u.workspace_id).c;
    const callsToday = d.prepare(`SELECT COUNT(*) c, COALESCE(SUM(c.duration_sec),0) talk FROM calls c JOIN leads l ON l.id=c.lead_id WHERE l.workspace_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<?`).get(u.workspace_id, t0, t1);
    const connToday = d.prepare(`SELECT COUNT(*) c FROM calls c JOIN leads l ON l.id=c.lead_id JOIN statuses s ON s.id=c.status_id WHERE l.workspace_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<? AND s.counts_connected=1`).get(u.workspace_id, t0, t1).c;
    const fuOver = d.prepare(`SELECT COUNT(*) c FROM follow_ups f JOIN leads l ON l.id=f.lead_id WHERE l.workspace_id=? AND f.done=0 AND f.due_at<?`).get(u.workspace_id, t0).c;
    const funnel = d.prepare(`SELECT s.name, s.color, COUNT(l.id) c FROM statuses s LEFT JOIN leads l ON l.status_id=s.id AND l.workspace_id=? WHERE s.workspace_id=? GROUP BY s.id ORDER BY s.sort`).all(u.workspace_id, u.workspace_id);
    const team = d.prepare(`SELECT u2.id, u2.name,
      (SELECT COUNT(*) FROM calls c WHERE c.user_id=u2.id AND c.state='completed' AND c.saved_at>=? AND c.saved_at<?) AS calls_today,
      (SELECT COUNT(*) FROM leads l WHERE l.assigned_to=u2.id) AS leads_n
      FROM users u2 WHERE u2.workspace_id=? AND u2.role='employee' AND u2.active=1 ORDER BY calls_today DESC`).all(t0, t1, u.workspace_id);
    const days = last7Days(d, today, 'l.workspace_id=?', [u.workspace_id]);
    const connectRate = callsToday.c ? Math.round((connToday / callsToday.c) * 100) : 0;
    const funnelMax = Math.max(1, ...funnel.map((f) => f.c));
    body += `<div class="stats">
      ${statCard('', 'leads', totalLeads, 'Total Leads', unassigned ? `<span class="due-today">${unassigned} unassigned</span>` : 'All leads assigned')}
      ${statCard('green', 'phone', callsToday.c, "Today's Calls", `${fmtTalk(callsToday.talk)} talk time`)}
      ${statCard('', 'check', connToday, 'Connected Today', callsToday.c ? `${connectRate}% connect rate` : 'No calls yet today')}
      ${statCard(fuOver ? 'red' : '', 'followups', fuOver, 'Overdue Follow-ups', fuOver ? 'Needs attention' : 'All on track')}
    </div>
    <div class="cols"><div>
      <div class="card"><div class="rowflex" style="justify-content:space-between"><h3 style="margin:0">Calls — Last 7 Days</h3><a class="small" href="/reports">Full reports →</a></div>
      ${barsHtml(days)}</div>
      <div class="card"><h3 style="margin-top:0">Lead Status Funnel</h3>
      ${funnel.map((f) => `<div class="frow"><span class="fl">${esc(f.name)}</span><span class="ftrack"><span class="ffill" style="display:block;width:${Math.round((f.c / funnelMax) * 100)}%;background:${esc(f.color)}"></span></span><span class="fc">${f.c}</span></div>`).join('')}
      </div>
      <div class="card flush"><div class="card-head"><h3>Team — Today's Score</h3><a class="btn sm ghost" href="/team">${icon('team', 16)} Live Team Board</a></div>
      <div class="tblwrap"><table><thead><tr><th>Employee</th><th>Leads</th><th>Today's Calls</th></tr></thead><tbody>
      ${team.length ? team.map((t) => `<tr><td><span class="rowflex" style="gap:9px">${avatar(t.name, 'sm')}<b>${esc(t.name)}</b></span></td><td>${t.leads_n}</td><td><b>${t.calls_today}</b></td></tr>`).join('') : '<tr><td colspan="3" class="mut center" style="padding:22px">No employees yet. Add your team from Settings → Users.</td></tr>'}
      </tbody></table></div></div>
    </div><div>
      <div class="card flush"><div class="card-head"><h3>Live Activity</h3><span class="small mut">auto-refresh</span></div><div class="card-body" style="padding-top:6px;padding-bottom:8px"><div data-live-feed>${feedHtml(feedRows(d, u.workspace_id))}</div></div></div>
    </div></div>`;
  }
  body += `<script>setInterval(function(){fetch('/api/live').then(function(r){return r.json()}).then(function(j){document.querySelectorAll('[data-live-feed]').forEach(function(el){el.innerHTML=j.feedHtml})}).catch(function(){})},10000)</script>`;
  res.send(page(req, { title: 'Dashboard', body, active: 'home' }));
});

r.get('/more', requireAuth, (req, res) => {
  res.redirect('/');
});

module.exports = r;
