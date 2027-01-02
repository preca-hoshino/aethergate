-- Preserve every previous receipt. A legacy bill with credit still needs one
-- settlement of its remaining balance, never a second charge for the full total.
UPDATE billing_statements
SET status = CASE
        WHEN total_units <= 0 THEN 'void'
        WHEN paid_units >= total_units THEN 'paid'
        ELSE 'pending'
    END,
    updated_at = NOW()
WHERE status = 'partial';

ALTER TABLE billing_statements
    DROP CONSTRAINT IF EXISTS billing_statements_status_check,
    ADD CONSTRAINT billing_statements_status_check
        CHECK (status IN ('pending', 'paid', 'void', 'refunded'));

-- Old links for different amounts must not be reused at checkout.
UPDATE billing_payments p
SET status = 'expired'
FROM billing_statements s
WHERE p.statement_id = s.id
  AND p.status IN ('created', 'pending')
  AND (s.status IN ('void', 'paid') OR p.amount_units <> s.total_units - s.paid_units);
