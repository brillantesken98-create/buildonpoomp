-- Records under which mode a draft was approved and the operator's signature
-- over (id, text, mode). An approval given while DRY_RUN was on is never
-- posted for real, and an approval that another database writer forged does
-- not verify.
ALTER TABLE poomp_drafts ADD COLUMN IF NOT EXISTS approved_mode TEXT CHECK (approved_mode IN ('dry', 'live'));
ALTER TABLE poomp_drafts ADD COLUMN IF NOT EXISTS approval_sig TEXT;
