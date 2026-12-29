import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useNavigate } from 'react-router-dom';
import { api, gayaUtama, ingatPeran, peranTerakhir, setToken } from '../../api';
import ChatWidget, { ChatNavItem, PERAN_CHAT } from '../../components/Chat';

const COUNTER = ['cs', 'admin', 'superadmin'];
const ADMIN = ['admin', 'superadmin'];
const ITEMS = [
  { to: '/admin', label: 'Konsol', icon: 'point_of_sale', end: true, roles: COUNTER },
  { to: '/admin/riwayat', label: 'Riwayat', icon: 'history', roles: [...COUNTER, 'headstore', 'checker', 'finance'] },
  { to: '/admin/candidate', label: 'Candidate', icon: 'how_to_reg', roles: [...COUNTER, 'headstore'] },
  { to: '/admin/kamera', label: 'Kamera', icon: 'videocam', roles: COUNTER },
  { to: '/headstore', label: 'Head Store', icon: 'verified_user', roles: ['headstore', ...ADMIN], end: true },
  { to: '/headstore/counter', label: 'Penugasan', icon: 'assignment_ind', roles: ['headstore', ...ADMIN] },
  { to: '/finance', label: 'Finance', icon: 'payments', roles: ['finance', 'superadmin'], end: true },
  { to: '/finance/masuk', label: 'Uang masuk', icon: 'price_check', roles: ['superadmin'] },
  { to: '/finance/harga', label: 'Konfirmasi harga', icon: 'price_change', roles: ['superadmin'] },
  { to: '/finance/rekonsiliasi', label: 'Rekonsiliasi', icon: 'account_balance', roles: ['superadmin'] },
  { to: '/checker', label: 'Checker', icon: 'fact_check', roles: ['checker', 'headstore', ...ADMIN] },
  { to: '/edge', label: 'Edge', icon: 'router', roles: ['headstore', ...ADMIN] },
  { to: '/admin/akun', label: 'Akun', icon: 'group', roles: ['superadmin'] },
  { to: '/harga', label: 'Harga', icon: 'sell', roles: ['cs', 'headstore', 'admin'] },
  { to: '/po', label: 'PO', icon: 'inventory_2', roles: ['cs', 'headstore', 'admin', 'superadmin', 'finance'] },
  { to: '/admin/pengaturan', label: 'Pengaturan', icon: 'settings', roles: ADMIN },
  { to: '/admin/profil', label: 'Profil', icon: 'person', roles: [...COUNTER, 'headstore', 'checker', 'finance'] },
];
/** Menus for a server feature that may be off (Candidate: only where the rapig-system intake is configured). */
const FITUR: Record<string, 'candidate'> = { '/admin/candidate': 'candidate' };
let fiturCache: Promise<Record<string, boolean>> | null = null;
const fiturServer = () => (fiturCache ??= api<Record<string, boolean>>('/api/rapig/fitur').catch(() => ({})));
function useFitur() {
  const [f, setF] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let hidup = true;
    void fiturServer().then((x) => hidup && setF(x));
    return () => {
      hidup = false;
    };
  }, []);
  return f;
}
const NAMA_PERAN: Record<string, string> = { finance: 'Finance', headstore: 'Head Store', checker: 'Checker', admin: 'Admin cabang', superadmin: 'Admin pusat' };
/** One-page roles: nothing to switch to, so no menu (the logout button stays). Every role has Riwayat now. */
const NO_MENU: string[] = [];
/** CS (Figma "CS monitoring"): the three pages as a floating pill bar at the bottom, icons from the design. */
type NavBawah = { to: string; label: string; /** Figma icon in /figma-cs */ icon?: string; /** Material symbol, where Figma has none */ ms?: string; end?: boolean; roles?: string[] };
const CS_NAV: NavBawah[] = [
  { to: '/admin', label: 'Beranda', icon: 'nav-beranda', end: true },
  { to: '/admin/riwayat', label: 'Riwayat', icon: 'nav-riwayat' },
  { to: '/admin/candidate', label: 'Candidate', ms: 'how_to_reg' },
  { to: '/harga', label: 'Harga', ms: 'sell' },
  { to: '/po', label: 'PO', ms: 'inventory_2' },
  // Kamera: superadmin only
  { to: '/admin/kamera', label: 'Kamera', icon: 'nav-kamera', roles: ['superadmin'] },
  { to: '/admin/profil', label: 'Profil', icon: 'nav-profil' },
];
/** Head Store and Finance in the same layout as CS: their own pages in the bottom menu. */
const NAV_BAWAH: Record<string, NavBawah[]> = {
  cs: CS_NAV,
  headstore: [
    { to: '/headstore', label: 'Validasi', ms: 'verified_user', end: true },
    { to: '/headstore/counter', label: 'Counter', ms: 'assignment_ind' },
    { to: '/harga', label: 'Harga', ms: 'sell' },
    { to: '/po', label: 'PO', ms: 'inventory_2' },
    { to: '/admin/riwayat', label: 'Riwayat', icon: 'nav-riwayat' },
    { to: '/admin/candidate', label: 'Candidate', ms: 'how_to_reg' },
    { to: '/checker', label: 'Checker', ms: 'fact_check' },
    { to: '/edge', label: 'Edge', ms: 'router' },
    { to: '/admin/profil', label: 'Profil', icon: 'nav-profil' },
  ],
  finance: [
    { to: '/finance', label: 'Pembayaran', ms: 'payments', end: true },
    { to: '/finance/masuk', label: 'Uang masuk', ms: 'price_check' },
    { to: '/finance/harga', label: 'Harga', ms: 'price_change' },
    { to: '/po', label: 'PO', ms: 'inventory_2' },
    { to: '/admin/riwayat', label: 'Riwayat', icon: 'nav-riwayat' },
    { to: '/admin/profil', label: 'Profil', icon: 'nav-profil' },
  ],
};

/**
 * Staff/admin navigation: a row of menu links inside the app bar at the top (the TopBar's .topnav-slot),
 * like a website header. The logout button stays at the right end of the bar.
 */
export default function AdminLinks({ role, nama, akun }: { role?: string; /** CS: name in the header, opens the account menu */ nama?: string; /** CS: extra rows in the account menu */ akun?: ReactNode }) {
  const nav = useNavigate();
  const fitur = useFitur();
  const menu = !NO_MENU.includes(role ?? '');
  // the slot is in the app bar this button sits in; found after the bar is in the page
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.querySelector<HTMLElement>('.topbar .topnav-slot')), []);
  // Page layout for screens with this menu hangs on html/body.has-appnav. A class, not
  // body:has(.appnav): the WebView on Huawei tablets (no Google services) and older Android does not
  // support :has(), and every rule using it would be dropped there.
  useLayoutEffect(() => {
    document.documentElement.classList.add('has-appnav');
    document.body.classList.add('has-appnav');
    return () => {
      document.documentElement.classList.remove('has-appnav');
      document.body.classList.remove('has-appnav');
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle('no-menu', !menu);
    return () => document.body.classList.remove('no-menu');
  }, [menu]);
  // role still loading: the role last seen here, so the header does not switch when /api/me answers
  // CS, Head Store and Finance: the main (CS) header and bottom menu
  const peran = role ?? peranTerakhir() ?? '';
  const cs = gayaUtama(peran);
  useEffect(() => ingatPeran(role), [role]);
  useLayoutEffect(() => {
    document.body.classList.toggle('cs-nav-bawah', cs);
    return () => document.body.classList.remove('cs-nav-bawah');
  }, [cs]);
  // Head Store and Finance (Figma "Headstore monitoring", "Finance monitoring"): the menu sits in the header as a row of pills, the name and a logout
  // button on the right; narrow screens keep the bottom menu.
  // Every role but CS (checker, admin, admin pusat too): the same header.
  const atas = cs && peran !== 'cs';
  useLayoutEffect(() => {
    document.body.classList.toggle('hs-nav-atas', atas);
    return () => document.body.classList.remove('hs-nav-atas');
  }, [atas]);
  const menuIsi = (
    NAV_BAWAH[peran] ??
    (peran === 'cs' ? CS_NAV : ITEMS.filter((i) => i.roles.includes(peran)).map((i): NavBawah => ({ to: i.to, label: i.label, ms: i.icon, end: i.end })))
  )
    .filter((i) => !i.roles || i.roles.includes(role ?? ''))
    .filter((i) => !FITUR[i.to] || fitur[FITUR[i.to]]);
  // Many pages (admin pusat): the pills get a row of their own in the header, the bottom menu on phones scrolls sideways.
  const banyak = atas && menuIsi.length > 6;
  // Phones, header roles with chat (Finance, Head Store, …): "Pesan" sits in the bottom menu (before Profil) instead of the floating button
  const pesanDiNav = atas && PERAN_CHAT.includes(peran);
  useLayoutEffect(() => {
    document.body.classList.toggle('chat-di-nav', pesanDiNav);
    return () => document.body.classList.remove('chat-di-nav');
  }, [pesanDiNav]);
  useLayoutEffect(() => {
    document.body.classList.toggle('hs-nav-banyak', banyak);
    return () => document.body.classList.remove('hs-nav-banyak');
  }, [banyak]);
  const keluar = () => {
    setToken(null);
    nav('/admin/login');
  };
  // CS bottom menu folds to the Beranda button at the bottom left once the page is scrolled down (or any inner area
  // sideways), so it covers less of the work. It stays folded on scrolling back up: only a tap on it opens it.
  const [lipat, setLipat] = useState(false);
  useEffect(() => {
    if (!cs) return;
    let y = window.scrollY;
    const geser = (e: Event) => {
      if (e.target === document || e.target === document.documentElement) {
        const ny = window.scrollY;
        if (ny > y + 6) setLipat(true);
        y = ny;
      } else if (e.target instanceof HTMLElement && !e.target.closest('.cs-nav, .cs-akun-menu')) setLipat(true);
    };
    window.addEventListener('scroll', geser, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', geser, { capture: true });
  }, [cs]);
  const akunRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!cs) return;
    // the account menu closes on a click elsewhere
    const tutup = (e: MouseEvent) => {
      const d = akunRef.current;
      if (d?.open && !d.contains(e.target as Node)) d.open = false;
    };
    document.addEventListener('click', tutup);
    return () => document.removeEventListener('click', tutup);
  }, [cs]);
  return (
    <>
      {atas ? (
        <span className="hs-akun">
          <span className="hs-nama">{nama || NAMA_PERAN[peran] || 'Akun'}</span>
          <button type="button" className="hs-keluar" title="Keluar" aria-label="Keluar" onClick={keluar}>
            <img src="/figma-cs/keluar.svg" alt="" width={20} height={20} />
          </button>
        </span>
      ) : cs ? (
        <details className="cs-akun" ref={akunRef}>
          <summary title="Akun">{nama || 'Akun'}</summary>
          <div className="cs-akun-menu">
            {akun}
            <NavLink to="/admin/profil" className="cs-akun-profil">
              <span className="ms" aria-hidden>
                person
              </span>
              Profil saya
            </NavLink>
            <button type="button" className="cs-akun-keluar" onClick={keluar}>
              <span className="ms" aria-hidden>
                logout
              </span>
              Keluar
            </button>
          </div>
        </details>
      ) : (
      <button
        type="button"
        className="icon-btn on-dark"
        title="Keluar"
        aria-label="Keluar"
        onClick={keluar}
      >
        <span className="ms">logout</span>
      </button>
      )}
      {cs &&
        createPortal(
          <nav
            className={`cs-nav ${lipat ? 'lipat' : ''}`}
            aria-label="Menu"
            title={lipat ? 'Buka menu' : undefined}
            onClickCapture={(e) => {
              // folded: a tap opens the menu instead of following the Beranda link
              if (!lipat) return;
              e.preventDefault();
              e.stopPropagation();
              setLipat(false);
            }}
          >
            {menuIsi.map((i, n) => (
              <Fragment key={i.to}>
                {pesanDiNav && n === menuIsi.length - 1 && <ChatNavItem />}
                <NavLink to={i.to} end={i.end} className="cs-nav-item">
                  {i.icon ? (
                    <i aria-hidden style={{ WebkitMaskImage: `url(/figma-cs/${i.icon}.svg)`, maskImage: `url(/figma-cs/${i.icon}.svg)` }} />
                  ) : (
                    <span className="ms" aria-hidden>
                      {i.ms}
                    </span>
                  )}
                  {i.label}
                </NavLink>
              </Fragment>
            ))}
          </nav>,
          document.body,
        )}
      {role && PERAN_CHAT.includes(role) && <ChatWidget role={role} />}
      {atas &&
        slot &&
        createPortal(
          <nav className="hs-topnav" aria-label="Menu">
            {menuIsi.map((i) => (
              <NavLink key={i.to} to={i.to} end={i.end} className="hs-topnav-item">
                {i.label}
              </NavLink>
            ))}
          </nav>,
          slot,
        )}
      {menu &&
        !cs &&
        slot &&
        createPortal(
          <nav className="topnav" aria-label="Menu petugas">
            {ITEMS.filter((i) => i.roles.includes(role ?? 'cs') && (!FITUR[i.to] || fitur[FITUR[i.to]])).map((i) => (
              <NavLink key={i.to} to={i.to} end={i.end} className="topnav-item">
                {i.label}
              </NavLink>
            ))}
          </nav>,
          slot,
        )}
    </>
  );
}
