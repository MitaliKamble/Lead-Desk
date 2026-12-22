import express from "express";
import { createMailer } from "./lib/mailer.js";
import { leadScope } from "./lib/access.js";
import { runDigest } from "./lib/digest.js";

const TEAMS = ["sales", "accounts"];

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function createApp({
  db,
  mailer = createMailer(db),
  clock = () => new Date(),
} = {}) {
  const app = express();
  app.use(express.json());

  function currentUser(req) {
    const id = Number(req.get("x-user-id"));
    if (!id) return null;
    return db.prepare("SELECT * FROM users WHERE id = ?").get(id) ?? null;
  }

  function requireUser(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not signed in" });
    req.user = user;
    next();
  }

  function findAccessibleLead(user, leadId) {
    const scope = leadScope(user);

    return db
      .prepare(
        `
      SELECT *
      FROM leads
      WHERE leads.id = ?
        AND (${scope.where})
    `,
      )
      .get(leadId, ...scope.params);
  }

  app.get("/api/health", (req, res) => res.json({ ok: true }));

  app.get("/api/users", (req, res) => {
    res.json(
      db.prepare("SELECT id, name, role, team FROM users ORDER BY id").all(),
    );
  });

  // Public enquiry form.
app.post("/api/leads", async (req, res) => {
  const { name, email, phone, message, team, submission_id } = req.body ?? {};

  if (!name?.trim() || !email?.includes("@") || !message?.trim()) {
    return res
      .status(400)
      .json({ error: "Name, a valid email and a message are required" });
  }

  const leadTeam = TEAMS.includes(team) ? team : "sales";

  // Insert only if this submission_id has not been used before.
  const result = db
    .prepare(`
      INSERT INTO leads (
        name, email, phone, message, team, submission_id
      )
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(submission_id)
      WHERE submission_id IS NOT NULL
      DO NOTHING
    `)
    .run(
      name.trim(),
      email.trim(),
      phone ?? null,
      message.trim(),
      leadTeam,
      submission_id ?? null,
    );

  // If no row was inserted, this submission already exists.
  if (result.changes === 0) {
    const existingLead = db
      .prepare("SELECT id FROM leads WHERE submission_id = ?")
      .get(submission_id);

    return res.status(200).json({
      id: existingLead.id,
      duplicate: true,
    });
  }

  // Send thank-you email only for a newly created lead.
  await mailer.send({
    to: email.trim(),
    subject: "Thanks for your enquiry",
    body: `Hi ${name.trim()}, thanks for getting in touch. Our ${leadTeam} team will reply shortly.`,
  });

  res.status(201).json({
    id: Number(result.lastInsertRowid),
    duplicate: false,
  });
});

  app.get("/api/stats", (req, res) => {
    const now = clock();

    // Convert current time to IST.
    const istNow = new Date(now.getTime() + IST_OFFSET_MS);

    // Get today's IST midnight.
    const today = new Date(
      Date.UTC(
        istNow.getUTCFullYear(),
        istNow.getUTCMonth(),
        istNow.getUTCDate(),
      ),
    );

    // Convert IST midnight boundaries into UTC.
    const start = new Date(today.getTime() - IST_OFFSET_MS);
    const end = new Date(today.getTime() + DAY_MS - IST_OFFSET_MS);

    // Count today's leads directly from the database.
    const result = db
      .prepare(
        `
    SELECT COUNT(*) AS leadsToday
    FROM leads
    WHERE created_at >= ?
      AND created_at < ?
  `,
      )
      .get(start.toISOString(), end.toISOString());

    res.json({ leadsToday: result.leadsToday });
  });

  app.get("/api/leads", requireUser, (req, res) => {
    const scope = leadScope(req.user);

    const leads = db
      .prepare(
        `
      SELECT
        leads.*,
        users.name AS owner_name,
        (
          SELECT COUNT(*)
          FROM notes
          WHERE notes.lead_id = leads.id
        ) AS notes_count
      FROM leads
      LEFT JOIN users ON users.id = leads.owner_id
      WHERE ${scope.where}
      ORDER BY leads.created_at DESC
    `,
      )
      .all(...scope.params);

    res.json(leads);
  });

  app.get("/api/leads/:id", requireUser, (req, res) => {
    const lead = findAccessibleLead(req.user, Number(req.params.id));

    if (!lead) {
      return res.status(404).json({ error: "Lead not found" });
    }

    const notes = db
      .prepare(
        `
      SELECT
        notes.id,
        notes.content AS text,
        notes.created_at,
        users.name AS author
      FROM notes
      JOIN users ON users.id = notes.author_id
      WHERE notes.lead_id = ?
      ORDER BY notes.created_at
    `,
      )
      .all(lead.id);

    res.json({ ...lead, notes });
  });

  app.post("/api/leads/:id/notes", requireUser, (req, res) => {
    const text = req.body?.text?.trim();

    if (!text) {
      return res.status(400).json({ error: "Note text is required" });
    }

    const lead = findAccessibleLead(req.user, Number(req.params.id));

    if (!lead) {
      return res.status(404).json({ error: "Lead not found" });
    }

    const result = db
      .prepare(
        `
      INSERT INTO notes (lead_id, author_id, body, content)
      VALUES (?, ?, ?, ?)
    `,
      )
      .run(lead.id, req.user.id, text, text);

    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });
  // Called by the scheduler every morning at 9:00 AM IST.
  app.post("/api/internal/digest", async (req, res) => {
    res.json(await runDigest(db, mailer, clock()));
  });

  return app;
}
