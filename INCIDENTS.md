:::writing{variant="document" id="63821"}
# Incident Reports – Lead Desk

## Issue 1: Late-night leads missing from the daily digest

**Problem:** Leads submitted late at night were sometimes missing from the next morning's daily digest.

**Root Cause:** The digest date calculation depended on the server's local timezone for one boundary while using an explicit IST timezone for the other. This made the calculation environment-dependent.

**Fix Implemented:**
- Updated `digestWindow()` to calculate IST calendar dates explicitly.
- Converted IST midnight boundaries into UTC timestamps.
- Changed the SQL date filter to use a half-open interval: `created_at >= start AND created_at < end`.

**Tests Added:**
- Verified the correct IST date boundaries.
- Added an integration test confirming that a lead submitted at 11:55 PM IST is included in the digest.

**Test Result:** Regression tests passed locally.

**Production Verification:** The timezone-independent fix was tested locally. The exact production cause still needs confirmation against the production runtime timezone and data.

---

## Issue 2: Leads Today counter sometimes drops to zero

**Problem:** The dashboard's Leads Today counter sometimes displayed zero on the live site.

**Root Cause:** The counter was maintained in a process-level JavaScript variable. AWS Lambda can run multiple independent instances, and instances can freeze or restart. Therefore, the in-memory counter was not shared or persistent.

**Fix Implemented:**
- Removed the in-memory `leadsToday` counter.
- Replaced it with a database `COUNT(*)` query.
- Calculated the current day's IST boundaries and converted them to UTC.
- Used a half-open date range to count only today's leads.

**Test Added:** Verified that the stats endpoint counts leads within the current IST day and excludes records outside that day.

**Test Result:** Regression tests passed locally.

**Production Verification:** Live Lambda behavior still needs verification.

---

## Issue 3: Leads list takes several seconds to load

**Problem:** The leads list API was slow when displaying a few hundred leads.

**Root Cause:** The API used the N+1 query approach. It first fetched all leads and then executed separate database queries for each lead to retrieve the owner's name and notes count. For 300 leads, this could result in up to 601 database queries.

Because the hosted SQLite database has network round-trip latency, these repeated queries increased response time.

**Fix Implemented:**
- Replaced multiple queries with a single SQL query.
- Used `LEFT JOIN` to retrieve the owner's name.
- Used a correlated subquery to calculate the notes count.
- Preserved the existing response fields.

**Test Added:** Verified that the leads API returns the correct owner name and notes count.

**Test Result:** Regression tests passed locally.

**Expected Improvement:** The API now uses one SQL statement instead of multiple database round trips. Production performance improvement has not yet been measured.

---

## Issue 4: Sales manager can see Accounts leads

**Problem:** A sales manager could access leads belonging to the Accounts team.

**Root Cause:** The `leadScope()` function allowed both admins and managers to view all leads without applying team restrictions.

The individual lead and notes routes also needed authorization checks to prevent access through a lead ID.

**Fix Implemented:**
- Allowed admins to access all leads.
- Restricted managers to leads belonging to their own team.
- Kept members restricted to their team's leads and the existing ownership rules.
- Added `findAccessibleLead()` to check access before returning a lead or adding a note.
- Returned 404 when a lead is outside the user's permitted scope.

**Test Added:** Verified that a sales manager cannot list, view, or add notes to Accounts leads, while an admin can still access them.

**Test Result:** Regression tests passed locally.

---

## Issue 5: Notes appear empty after migration

**Problem:** Existing notes appeared empty after the database migration.

**Root Cause:** The migration added a new `content` column and attempted to copy existing note data from `body`. However, the original update condition checked whether `content` was already NOT NULL. Newly added columns contained NULL values, so existing notes were not copied.

**Fix Implemented:**
- Corrected the migration update condition to copy existing values from `body` wherever `content` is NULL.
- Ensured existing note content is preserved during migration.

Corrected SQL:

```sql
UPDATE notes
SET content = body
WHERE content IS NULL
  AND body IS NOT NULL;
```

**Test:** A migration regression test still needs to verify that existing notes retain their content after the repair migration.

**Test Result:** Pending migration regression test.

---

## Issue 6: Duplicate lead submissions and thank-you emails

**Problem:** Some users received duplicate thank-you emails, and duplicate lead records appeared when they submitted the enquiry form multiple times.

**Root Cause:** The backend processed every form submission as a new request without checking whether the same submission ID had already been processed.

**Fix Implemented:**
- Added a unique partial index on `leads.submission_id`.
- Used SQLite conflict handling to prevent duplicate lead insertion.
- Returned the existing lead ID when a duplicate submission was received.
- Sent the thank-you email only when a new lead was successfully inserted.
- Kept the frontend submission ID unchanged for retries and generated a new ID after a successful submission.

**Test Added:** A regression test still needs to verify that two simultaneous requests with the same submission ID create only one lead and one thank-you email.

**Test Result:** Pending duplicate-submission regression test.

---

## Overall Test Status

The initial regression test suite passed locally with 9 tests and 0 failures.

Additional regression tests for Issue 5 (migration repair) and Issue 6 (duplicate submissions) are still pending.

Production behavior and performance should be verified separately after deployment.

:::