-- Penugasan counter oleh Head Store: satu CS aktif di cabangnya ditetapkan ke satu counter cabang itu.
-- Satu CS satu counter dan satu counter satu CS, sama seperti tablet (tablets). Selama penugasan berlaku, CS itu
-- hanya bisa memasang tablet di counter tugasnya, dan counter itu hanya bisa dipasangi tablet CS tersebut.
-- (Nomor 0024: 0021–0023 sudah dipakai cabang staging staff-event.)
CREATE TABLE IF NOT EXISTS counter_tugas (
  staff_id uuid PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
  counter_id uuid NOT NULL UNIQUE REFERENCES counters(id) ON DELETE CASCADE,
  oleh text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
