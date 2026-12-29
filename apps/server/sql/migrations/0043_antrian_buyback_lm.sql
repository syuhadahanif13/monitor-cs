-- Ticket of the queue machine: jual split like transactions.buyback_lm (0042).
-- true = Buyback LM, false = Jual Perhiasan, null = other services, or the machine did not say.
ALTER TABLE antrian_panggilan ADD COLUMN IF NOT EXISTS buyback_lm boolean;
