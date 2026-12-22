-- Restore existing notes whose content is missing.
UPDATE notes
SET content = body
WHERE content IS NULL
  AND body IS NOT NULL;

-- Prevent duplicate lead submissions.
CREATE UNIQUE INDEX idx_leads_submission_id
ON leads(submission_id)
WHERE submission_id IS NOT NULL;