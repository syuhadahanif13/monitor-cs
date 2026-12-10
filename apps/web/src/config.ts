// Company + instrument details printed on nota and XRF reports.
export const COMPANY = {
  nama: 'RAJA EMAS INDONESIA',
  alamat:
    'SEDAYU SQUARE, Ruko, Jln. Kamal Raya Jl. Outer Ring Road No.08 8, Kecamatan Cengkareng, Kota Jakarta Barat, Daerah Khusus Ibukota Jakarta 11730',
};

export const XRF_INSTRUMENT = {
  alat: 'LANscientific XRF',
  software: 'PEDX',
  catatan:
    'XRF mengukur kadar di permukaan pada titik yang ditembak; karena itu beberapa titik diuji dan kadar laporan adalah rata-rata seluruh titik.',
};

// Full logo (REI mark + "RAJA EMAS INDONESIA" on one line, light gold for dark backgrounds). Kept in the S3 bucket
// (brand/logo-rei.svg), served by the server; the server ships a copy for when the bucket does not have it.
export const LOGO_URL = '/files/brand/logo-rei.svg';
export const LOGO_MARK_URL = '/logo-rei-mark.png';
