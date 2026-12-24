-- Survei layanan CS di tablet (mengikuti Google Form "Survey Layanan Customer Service"):
-- { disambut, pelayanan, fasilitas, hasilDiTablet, ditawariMinum, kritik }. rating (1-5) diisi dari jawaban pelayanan.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS survei jsonb;
