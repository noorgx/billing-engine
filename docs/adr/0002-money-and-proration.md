# 0002. Money, periods and proration rules

Date: 2026-12-16. Status: accepted.

## Decision
- **Amounts:** integer minor units everywhere (`bigint` in Postgres, safe integers in TypeScript). Usage tiers may have fractional cents per unit; the line total is rounded once, half to even.
- **Periods:** calendar months from an anchor day that is kept: Jan 31, then Feb 28/29, then Mar 31.
- **Billing timing:** the fee is billed in advance for the period that starts; usage in arrears for the period that ended. Trials invoice nothing; billing starts at the trial end.
- **Proration:** a mid-period change credits the unused part of the old price and charges the rest of the period at the new one, by the second (`create_prorations`). Both lines stay on the next invoice so the customer sees what happened.
- **Credit:** a downgrade that nets negative is untaxed and becomes credit balance (`credit_balance >= 0` is a CHECK), applied first on later invoices.
- **Tax:** a per-customer rate on the positive subtotal. Real tax (VAT by country, US sales tax) belongs to Stripe Tax or Paddle as merchant of record.
- **The database checks the arithmetic:** `amount_due = greatest(total, 0) - credit_applied` is a CHECK constraint.
