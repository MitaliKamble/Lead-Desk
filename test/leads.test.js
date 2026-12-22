import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

test('health check responds', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  await t.close();
});

test('enquiry form creates a lead and sends a thank-you email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'Test Person', email: 'test@mail.example', message: 'Hello' },
  });
  assert.equal(res.status, 201);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  await t.close();
});

test('enquiry form rejects a missing email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', { method: 'POST', body: { name: 'A', message: 'Hi' } });
  assert.equal(res.status, 400);
  await t.close();
});

test('admin can list leads', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  await t.request('/api/leads', { method: 'POST', body: { name: 'A', email: 'a@mail.example', message: 'Hi' } });
  const res = await t.request('/api/leads', { userId: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  await t.close();
});


test('stats returns the database count for today in IST', async () => {
  const now = new Date('2026-12-22T03:30:00.000Z');

  const t = await startTestServer({
    clock: () => new Date(now),
  });

  try {
    const insertLead = t.db.prepare(`
      INSERT INTO leads (name, email, message, team, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    // Inside December 22 in IST.
    insertLead.run(
      'Customer One',
      'one@mail.example',
      'Hello',
      'sales',
      '2026-12-21T18:35:00.000Z',
    );

    insertLead.run(
      'Customer Two',
      'two@mail.example',
      'Hello',
      'accounts',
      '2026-12-22T10:00:00.000Z',
    );

    // Outside December 22 in IST.
    insertLead.run(
      'Yesterday Customer',
      'old@mail.example',
      'Hello',
      'sales',
      '2026-12-21T18:29:59.000Z',
    );

    insertLead.run(
      'Tomorrow Customer',
      'future@mail.example',
      'Hello',
      'sales',
      '2026-12-22T18:30:00.000Z',
    );

    const res = await t.request('/api/stats');

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { leadsToday: 2 });
  } finally {
    await t.close();
  }
});


test('admin can list leads with owner name and notes count', async () => {
  const t = await startTestServer();

  try {
    addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
    addUser(t.db, { id: 2, role: 'member', team: 'sales' });

    const lead = t.db.prepare(`
      INSERT INTO leads (name, email, message, team, owner_id)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      'Test Customer',
      'customer@mail.example',
      'Need information',
      'sales',
      2,
    );

    const leadId = Number(lead.lastInsertRowid);

    t.db.prepare(`
      INSERT INTO notes (lead_id, author_id, body, content)
      VALUES (?, ?, ?, ?)
    `).run(leadId, 2, 'First note', 'First note');

    t.db.prepare(`
      INSERT INTO notes (lead_id, author_id, body, content)
      VALUES (?, ?, ?, ?)
    `).run(leadId, 2, 'Second note', 'Second note');

    const res = await t.request('/api/leads', {
      userId: 1,
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.length, 1);
    assert.equal(res.body[0].owner_name, 'User 2');
    assert.equal(res.body[0].notes_count, 2);
  } finally {
    await t.close();
  }
});

test('sales manager cannot access accounts leads', async () => {
  const t = await startTestServer();

  try {
    // Create users.
    addUser(t.db, { id: 1, role: 'manager', team: 'sales' });
    addUser(t.db, { id: 2, role: 'manager', team: 'accounts' });
    addUser(t.db, { id: 3, role: 'admin', team: 'sales' });

    // Create one Sales lead and one Accounts lead.
    const insertLead = t.db.prepare(`
      INSERT INTO leads (name, email, message, team)
      VALUES (?, ?, ?, ?)
    `);

    const salesLead = insertLead.run(
      'Sales Customer',
      'sales@mail.example',
      'Sales enquiry',
      'sales',
    );

    const accountsLead = insertLead.run(
      'Accounts Customer',
      'accounts@mail.example',
      'Accounts enquiry',
      'accounts',
    );

    const salesLeadId = Number(salesLead.lastInsertRowid);
    const accountsLeadId = Number(accountsLead.lastInsertRowid);

    // Sales manager should see only Sales leads.
    const listRes = await t.request('/api/leads', { userId: 1 });

    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.length, 1);
    assert.equal(listRes.body[0].team, 'sales');

    // Sales manager can access their own team's lead.
    const salesDetail = await t.request(
      `/api/leads/${salesLeadId}`,
      { userId: 1 },
    );

    assert.equal(salesDetail.status, 200);

    // Sales manager cannot view an Accounts lead.
    const accountsDetail = await t.request(
      `/api/leads/${accountsLeadId}`,
      { userId: 1 },
    );

    assert.equal(accountsDetail.status, 404);

    // Sales manager cannot add a note to an Accounts lead.
    const noteRes = await t.request(
      `/api/leads/${accountsLeadId}/notes`,
      {
        method: 'POST',
        userId: 1,
        body: { text: 'Unauthorized note' },
      },
    );

    assert.equal(noteRes.status, 404);

    // No unauthorized note should be inserted.
    const noteCount = t.db.prepare(`
      SELECT COUNT(*) AS count
      FROM notes
      WHERE lead_id = ?
    `).get(accountsLeadId);

    assert.equal(noteCount.count, 0);

    // Admin should still be able to access the Accounts lead.
    const adminDetail = await t.request(
      `/api/leads/${accountsLeadId}`,
      { userId: 3 },
    );

    assert.equal(adminDetail.status, 200);
  } finally {
    await t.close();
  }
});

test('duplicate submissions create only one lead and one thank-you email', async () => {
  const t = await startTestServer();

  try {
    const body = {
      name: 'Test Customer',
      email: 'customer@mail.example',
      message: 'Interested in your product',
      team: 'sales',
      submission_id: 'submission-123',
    };

    // Simulate two requests for the same form submission.
    const [firstRes, secondRes] = await Promise.all([
      t.request('/api/leads', {
        method: 'POST',
        body,
      }),
      t.request('/api/leads', {
        method: 'POST',
        body,
      }),
    ]);

    assert.equal(firstRes.status, 201);
    assert.equal(secondRes.status, 200);

    // Both responses should refer to the same lead.
    assert.equal(firstRes.body.id, secondRes.body.id);

    // Only one lead should be created.
    const leadCount = t.db
      .prepare('SELECT COUNT(*) AS count FROM leads')
      .get();

    assert.equal(leadCount.count, 1);

    // Only one thank-you email should be created.
    const emailCount = t.db
      .prepare('SELECT COUNT(*) AS count FROM outbox')
      .get();

    assert.equal(emailCount.count, 1);
  } finally {
    await t.close();
  }
});