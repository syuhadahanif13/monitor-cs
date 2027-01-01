import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import './styles.css';
import { startAutoUpdate, startChunkRecovery } from './autoUpdate';

// Installable on Android ("Instal aplikasi"): staff app starts at /admin, a customer tablet at its own link.
{
  const link = document.createElement('link');
  link.rel = 'manifest';
  const start = location.pathname.startsWith('/tablet') ? location.pathname : '/admin';
  link.href = `/api/manifest.webmanifest?start=${encodeURIComponent(start)}`;
  document.head.appendChild(link);
}

// Reload by itself when a new version is deployed (apps stay open for days)
startAutoUpdate();
// A deploy in progress can leave a page file missing for a moment: fetch it again and reload instead of a blank page
startChunkRecovery();

// Two sides, loaded separately so the customer tablet never downloads staff code.
// Admin / petugas
const Login = lazy(() => import('./pages/admin/Login'));
const Console = lazy(() => import('./pages/admin/Console'));
const Riwayat = lazy(() => import('./pages/admin/Riwayat'));
const Pengaturan = lazy(() => import('./pages/admin/Pengaturan'));
const Akun = lazy(() => import('./pages/admin/Akun'));
const Kamera = lazy(() => import('./pages/admin/Kamera'));
const Profil = lazy(() => import('./pages/admin/Profil'));
const LatihAir = lazy(() => import('./pages/admin/LatihAir'));
const Revisi = lazy(() => import('./pages/admin/Revisi'));
const Edge = lazy(() => import('./pages/admin/Edge'));
const Finance = lazy(() => import('./pages/admin/Finance'));
const Rekonsiliasi = lazy(() => import('./pages/admin/Rekonsiliasi'));
const UangMasuk = lazy(() => import('./pages/admin/UangMasuk'));
const KonfirmasiHarga = lazy(() => import('./pages/admin/KonfirmasiHarga'));
const Checker = lazy(() => import('./pages/admin/Checker'));
const HeadStore = lazy(() => import('./pages/admin/HeadStore'));
const PenugasanCounter = lazy(() => import('./pages/admin/PenugasanCounter'));
const Harga = lazy(() => import('./pages/admin/Harga'));
const Po = lazy(() => import('./pages/admin/Po'));
const Candidate = lazy(() => import('./pages/admin/Candidate'));
// Customer (no login: tablet uses the counter token in the URL, documents use signed links)
const Home = lazy(() => import('./pages/customer/Home'));
const Tablet = lazy(() => import('./pages/customer/Tablet'));
const TabletMasuk = lazy(() => import('./pages/customer/TabletMasuk'));
const Laporan = lazy(() => import('./pages/customer/Laporan'));
const Nota = lazy(() => import('./pages/customer/Nota'));
const HasilCek = lazy(() => import('./pages/customer/HasilCek'));
const Dokumen = lazy(() => import('./pages/customer/Dokumen'));
const SuratMutasi = lazy(() => import('./pages/customer/SuratMutasi'));
const Berkas = lazy(() => import('./pages/customer/Berkas'));

function LegacyTablet() {
  const { token } = useParams();
  return <Navigate to={`/tablet/${token}`} replace />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/admin/login" element={<Login />} />
          <Route path="/admin" element={<Console />} />
          <Route path="/admin/riwayat" element={<Riwayat />} />
          <Route path="/admin/candidate" element={<Candidate />} />
          <Route path="/admin/pengaturan" element={<Pengaturan />} />
          <Route path="/admin/akun" element={<Akun />} />
          <Route path="/admin/kamera" element={<Kamera />} />
          <Route path="/admin/profil" element={<Profil />} />
          <Route path="/admin/latih-air" element={<LatihAir />} />
          <Route path="/edge" element={<Edge />} />
          <Route path="/finance" element={<Finance />} />
          <Route path="/finance/rekonsiliasi" element={<Rekonsiliasi />} />
          <Route path="/finance/masuk" element={<UangMasuk />} />
          <Route path="/finance/harga" element={<KonfirmasiHarga />} />
          <Route path="/checker" element={<Checker />} />
          <Route path="/headstore" element={<HeadStore />} />
          <Route path="/headstore/counter" element={<PenugasanCounter />} />
          <Route path="/harga" element={<Harga />} />
          <Route path="/po" element={<Po />} />
          <Route path="/revisi/:id" element={<Revisi />} />

          <Route path="/" element={<Home />} />
          <Route path="/tablet" element={<TabletMasuk />} />
          <Route path="/tablet/:token" element={<Tablet />} />
          <Route path="/tampilan/:token" element={<LegacyTablet />} />
          <Route path="/laporan/:slug" element={<Laporan />} />
          <Route path="/nota/:slug" element={<Nota />} />
          <Route path="/hasil/:slug" element={<HasilCek />} />
          <Route path="/dokumen/:slug" element={<Dokumen />} />
          <Route path="/berkas/:slug" element={<Berkas />} />
          <Route path="/mutasi/:slug" element={<SuratMutasi />} />

          <Route path="/admin/*" element={<Navigate to="/admin" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
);
