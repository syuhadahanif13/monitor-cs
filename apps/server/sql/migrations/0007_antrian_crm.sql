-- API CRM /queue-calls: ticket calls from the queue machine, pulled incrementally by updated_at like /visits.
-- A call changes when it is recalled, started, served, superseded or cancelled, and when the transaction that served
-- it changes the parts the CRM sees (customer, CS, status, type).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'antrian_panggilan' AND column_name = 'updated_at') THEN
    ALTER TABLE antrian_panggilan ADD COLUMN updated_at timestamptz;
    UPDATE antrian_panggilan SET updated_at = GREATEST(created_at, called_at, mulai_at);
    ALTER TABLE antrian_panggilan ALTER COLUMN updated_at SET DEFAULT now();
    ALTER TABLE antrian_panggilan ALTER COLUMN updated_at SET NOT NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS antrian_panggilan_updated_idx ON antrian_panggilan (updated_at, id);

DROP TRIGGER IF EXISTS crm_panggilan_touch ON antrian_panggilan;
CREATE TRIGGER crm_panggilan_touch BEFORE UPDATE ON antrian_panggilan FOR EACH ROW EXECUTE FUNCTION crm_touch_row();

CREATE OR REPLACE FUNCTION crm_touch_panggilan() RETURNS trigger AS $$
BEGIN
  IF NEW.customer IS DISTINCT FROM OLD.customer OR NEW.staff_id IS DISTINCT FROM OLD.staff_id
     OR NEW.status IS DISTINCT FROM OLD.status OR NEW.jenis IS DISTINCT FROM OLD.jenis OR NEW.no IS DISTINCT FROM OLD.no THEN
    UPDATE antrian_panggilan SET updated_at = clock_timestamp() WHERE tx_id = NEW.id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS crm_tx_panggilan ON transactions;
CREATE TRIGGER crm_tx_panggilan AFTER UPDATE ON transactions FOR EACH ROW EXECUTE FUNCTION crm_touch_panggilan();
