# Lead Desk

Lead Desk collects enquiries from the contact forms on client websites, lists them for the sales and accounts teams, and emails the sales head a summary of the previous day's leads every morning.

## Requirements

- Node.js 22.13 or later (the app uses the built-in `node:sqlite` module)
- npm

No accounts, API keys or paid services are needed.

## Setup

```bash
npm install
npm run seed      # creates data/lead-desk.db with sample users and leads
```

Run the API and the web app in two terminals:

```bash
npm run server    # API on http://localhost:4000
npm run web       # web app on http://localhost:5173
```

Run the tests:

```bash
npm test
```

## Using the app

There is no login screen. Pick a user from the "Signed in as" menu at the top; the web app sends that user's id in the `x-user-id` header.

| User | Role | Team |
|---|---|---|
| Asha Rao | admin | sales |
| Ravi Menon | manager | sales |
| Meera Shah | manager | accounts |
| Kabir Singh | member | sales |
| Neha Iyer | member | accounts |

The "Enquiry form" page is the same form that is embedded on client websites.

Emails are not really sent. They are written to the `outbox` table, so you can see them with any SQLite viewer or with:

```bash
node -e "const {DatabaseSync}=require('node:sqlite');console.table(new DatabaseSync('data/lead-desk.db').prepare('select * from outbox order by id desc limit 10').all())"
```

## Project layout

```
server/
  app.js              routes
  db.js               database connection and migration runner
  migrate.js          applies pending migrations (npm run migrate)
  seed.js             sample data
  lib/access.js       who can see which leads
  lib/digest.js       daily lead summary
  lib/mailer.js       email sending
  migrations/         SQL migrations, applied in name order
web/src/              React app
test/                 tests (node:test)
```

## Database changes

Add a new numbered file to `server/migrations/`. The runner records each applied file in `schema_migrations` and never runs it again, so a migration that has already run in production must not be edited.

## Production

- The API runs on AWS Lambda in the Mumbai region (ap-south-1), so the server clock is in IST.
- Lambda runs several copies of the API at the same time and routes each request to any of them. Copies that sit idle are frozen and later shut down.
- The database is a hosted SQLite service. Every query is a network round trip of about 10 ms.
- A scheduler calls `POST /api/internal/digest` every day at 9:00 AM IST.
- The enquiry form is embedded on several client websites. Mobile users on slow connections often tap Send more than once.
- Migrations `001` to `003` have all been applied in production.

### Issue 1: Late-night leads missing from the daily digest

**Root cause investigated:** The digest calculation used the server's local timezone to calculate the start boundary, while the end boundary explicitly used IST. This made the calculation dependent on the server timezone.

**Fix implemented:**
- Updated `digestWindow()` to calculate IST calendar dates explicitly.
- Converted IST midnight boundaries into UTC timestamps.
- Changed the SQL date filter to a half-open interval (`created_at >= start AND created_at < end`).

**Tests added:**
- Verified the correct IST date boundaries.
- Added an integration test proving that a lead submitted at 11:55 PM IST is included in the next morning's digest.

**Test result:** All 6 project tests passed locally.

**Production verification:** The timezone-independent fix has been tested locally. The original production incident's exact cause still needs confirmation against production runtime configuration and data.

### Issue 2: Leads Today counter sometimes drops to zero

**Root cause:** The dashboard counter was maintained in a process-level JavaScript variable. AWS Lambda can run multiple instances independently, and instances can freeze or restart. Therefore, the in-memory counter was not shared or persistent.

**Fix implemented:**
- Removed the in-memory `leadsToday` counter.
- Replaced it with a database `COUNT(*)` query.
- Calculated the current day's IST boundaries and converted them to UTC.
- Used a half-open date range to count only today's leads.

**Test added:** Verified that the stats endpoint counts leads within the current IST day and excludes records outside that day.

**Test result:** All 7 project tests passed locally.

**Production verification:** Local regression tests pass. Live Lambda behavior still needs verification.
