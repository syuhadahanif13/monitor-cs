import { createContext } from 'react';

/**
 * True while a document page (nota, hasil cek, laporan XRF, surat) is shown inside the combined page /berkas/<slug>:
 * it then leaves out its own print bar and links, and the combined page prints everything at once.
 */
export const DalamBerkas = createContext(false);
