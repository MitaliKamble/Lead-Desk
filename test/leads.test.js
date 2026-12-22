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

