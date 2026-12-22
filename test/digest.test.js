
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestWindow } from '../server/lib/digest.js';
import { startTestServer } from './helpers.js';

test('digest window uses correct IST boundaries regardless of server timezone', () => {
  const now = new Date('2026-12-22T03:30:00.000Z');

  const { ymd, start, end } = digestWindow(now);

  assert.equal(ymd, '2026-12-21');
  assert.equal(start.toISOString(), '2026-12-20T18:30:00.000Z');
  assert.equal(end.toISOString(), '2026-12-21T18:30:00.000Z');
});

test('daily digest includes leads submitted at 11:55 PM IST yesterday', async () => {
  const now = new Date('2026-12-22T03:30:00.000Z');

  const t = await startTestServer({
    clock: () => new Date(now),
  });

  try {
    // Insert a lead created at 11:55 PM IST on December 21.
    t.db.prepare(`
      INSERT INTO leads (name, email, message, team, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      'Late Night Customer',
      'late@mail.example',
      'Need product information',
      'sales',
      '2026-12-21T18:25:00.000Z',
    );

    // Run the digest at 9:00 AM IST on December 22.
    const res = await t.request('/api/internal/digest', {
      method: 'POST',
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.date, '2026-12-21');
    assert.equal(res.body.count, 1);

    // Verify that the email was generated with the lead details.
    const email = t.db.prepare(
      'SELECT * FROM outbox ORDER BY id DESC LIMIT 1'
    ).get();

    assert.ok(email);
    assert.equal(email.to_addr, 'sales-head@leaddesk.example');
    assert.match(email.body, /Late Night Customer/);
    assert.match(email.body, /late@mail\.example/);
  } finally {
    await t.close();
  }
});
