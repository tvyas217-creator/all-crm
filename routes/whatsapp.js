'use strict';
const express = require('express');
const { getDb } = require('../db');
const { esc, nowISO } = require('../lib/util');
const { page, info, icon, pageHead, emptyState } = require('../lib/layout');
const { requireAuth, requireRole } = require('../lib/auth');

const r = express.Router();
const admin = requireRole('admin');

r.get('/templates', requireAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const rows = d.prepare('SELECT * FROM whatsapp_templates WHERE workspace_id=? ORDER BY name').all(u.workspace_id);
  const vars = ['{{name}}', '{{city}}', '{{source}}', '{{mobile}}'];
  const body = `${pageHead(`WhatsApp Templates ${info('Templates are ready-made messages your team sends from a lead\'s page. Tapping WhatsApp opens the employee\'s own WhatsApp app (via wa.me) with the message filled in — the customer replies there as usual; nothing is sent automatically. Use {{name}}, {{city}}, {{source}} and {{mobile}} to personalize a message. Please message only customers who have agreed to be contacted.')}`,
    'Ready-made messages your team sends from a lead\'s page via the WhatsApp button (from the employee\'s own WhatsApp).',
    u.role === 'admin' ? `<a class="btn" href="#new-template">${icon('plus', 18)} New Template</a>` : '')}
  <div class="progressnote" style="background:var(--blue-soft);border-color:#bfdbfe;color:#1e3a8a">
    Personalize a message with variables — they are replaced with the lead's details when sending:
    ${vars.map((v) => `<span class="tag">${v}</span>`).join(' ')}
    <div class="small" style="margin-top:6px">Please message only customers who have agreed to be contacted. In Phase 3, bulk campaigns via the Official WhatsApp API will use these same templates — for opted-in contacts only.</div>
  </div>
  ${rows.length ? `<div class="grid2" style="gap:16px;align-items:start">${rows.map((t) => {
    const used = vars.filter((v) => String(t.body || '').includes(v));
    return `<div class="card flush" style="margin-bottom:0">
    <div class="card-head"><h3>${esc(t.name)}</h3>${used.map((v) => `<span class="tag">${v}</span>`).join('')}
    ${u.role === 'admin' ? `<form method="post" action="/templates/${t.id}/delete" style="margin:0" onsubmit="return confirm('Delete this template?')"><button class="btn danger-ghost sm" type="submit">Delete</button></form>` : ''}</div>
    <div class="card-body"><p style="white-space:pre-wrap;margin:0">${esc(t.body)}</p></div></div>`;
  }).join('')}</div>`
    : `<div class="card">${emptyState('templates', 'No templates yet', 'Create your first template below — for example a price list or a follow-up message — and your team can send it from any lead\'s page.', u.role === 'admin' ? '<a class="btn" href="#new-template">Create a Template</a>' : '')}</div>`}
  ${u.role === 'admin' ? `<div class="card" id="new-template" style="margin-top:16px"><h3 style="margin-top:0">New Template</h3>
  <form method="post" action="/templates">
  <label for="tpl_name">Template Name</label><input id="tpl_name" name="name" required placeholder="e.g. Price List">
  <label for="tpl_body">Message</label><textarea id="tpl_body" name="body" required rows="4" placeholder="Hello {{name}}, ..."></textarea>
  <p class="hint">Variables you can use: ${vars.map((v) => `<span class="tag">${v}</span>`).join(' ')}</p>
  <p style="margin-top:14px"><button class="btn" type="submit">${icon('plus', 18)} Add Template</button></p></form></div>` : ''}`;
  res.send(page(req, { title: 'WA Templates', body, active: 'templates' }));
});

r.post('/templates', requireAuth, admin, (req, res) => {
  const d = getDb();
  const name = String(req.body.name || '').trim(); const bodyTxt = String(req.body.body || '').trim();
  if (name && bodyTxt) d.prepare('INSERT INTO whatsapp_templates (workspace_id, name, body, created_at) VALUES (?,?,?,?)').run(req.user.workspace_id, name, bodyTxt, nowISO());
  res.redirect('/templates');
});

r.post('/templates/:id/delete', requireAuth, admin, (req, res) => {
  getDb().prepare('DELETE FROM whatsapp_templates WHERE id=? AND workspace_id=?').run(req.params.id, req.user.workspace_id);
  res.redirect('/templates');
});

module.exports = r;
