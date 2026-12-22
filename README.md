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

### Issue 3: Leads List Takes Several Seconds

**Problem:**

The leads list API was taking several seconds to respond when there were a few hundred leads.

**Root Cause:**

The API was using the N+1 query approach. First, it fetched all leads from the database. Then, for every lead, it executed separate database queries to fetch the owner's name and count the notes.

For example, with 300 leads, the API could execute up to 601 database queries. Since the hosted SQLite database has network latency for each query, this caused slow API responses.

**Fix Implemented:**

- Replaced multiple database queries with a single SQL query.
- Used `LEFT JOIN` to retrieve the owner's name.
- Used a correlated subquery to calculate the notes count.
- Preserved the existing API response fields, including `owner_name` and `notes_count`.

**Test Added:**

Added a regression test named `admin can list leads with owner name and notes count`.

The test verifies that:
- The leads API returns the correct lead.
- The correct owner's name is returned.
- The correct number of notes is returned.

**Test Result:**

All 8 project tests passed successfully using `npm test`.

**Expected Improvement:**

The API now retrieves the required lead information in one SQL statement instead of making separate database round trips for each lead. This should reduce response time, particularly with hosted SQLite.

**Production Verification:**

The regression tests passed locally. Production performance still needs to be measured to confirm the actual improvement.

### Issue 4: Sales Manager Can See Accounts Leads

**Problem:**

A Sales manager could view leads belonging to the Accounts team, which caused an authorization and data-access issue.

**Root Cause:**

The `leadScope()` function returned `1 = 1` for both admins and managers. This condition allowed managers to access leads from every team instead of restricting them to their own team.

Additionally, the lead details and add-note API routes fetched records using only the lead ID without checking the user's team permissions.

**Fix Implemented:**

- Updated `leadScope()` to allow managers to access only leads belonging to their own team.
- Kept admin access to all leads.
- Restricted members to their own team's assigned or unassigned leads.
- Added a `findAccessibleLead()` helper to check permissions before returning lead details or adding notes.
- Returned a 404 response when a lead is inaccessible or does not exist.

**Test Added:**

Added a regression test named `sales manager cannot access accounts leads`.

The test verifies that:
- A Sales manager sees only Sales leads.
- A Sales manager can access Sales lead details.
- A Sales manager cannot access Accounts lead details.
- A Sales manager cannot add notes to Accounts leads.
- Unauthorized notes are not inserted.
- Admins can still access Accounts leads.

**Test Result:**

To be updated after running the complete test suite.

**Security Improvement:**

Lead access is now checked at the API level for listing leads, viewing lead details, and adding notes.

### Issue 6: Duplicate Lead Submissions and Thank-You Emails

**Problem:**

Some users received the thank-you email twice, and duplicate lead records appeared when they submitted the enquiry form multiple times.

**Root Cause:**

The backend processed every form submission as a new request. It did not check whether the same `submission_id` had already been submitted.

The thank-you email was also sent before inserting the lead, without checking for duplicate submissions.

**Fix Implemented:**

- Added a unique partial index on `leads.submission_id`.
- Used SQLite conflict handling to prevent duplicate lead insertion.
- Returned the existing lead ID when a duplicate submission was received.
- Sent the thank-you email only when a new lead was inserted.
- Preserved normal submissions that do not contain a `submission_id`.

**Test Added:**

Added a regression test named `duplicate submissions create only one lead and one thank-you email`.

The test simulates two simultaneous requests with the same submission ID and verifies:
- Only one lead is created.
- Both responses return the same lead ID.
- Only one thank-you email is added to the outbox.

**Test Result:**

To be updated after running the complete test suite.

**Expected Improvement:**

Repeated submissions using the same ID should no longer create duplicate leads or duplicate thank-you emails.