/** Memuat semua deklarasi endpoint ke ROUTES. Urutan impor = urutan di dokumentasi. */
import './platform.ts';
import './integration.ts';
import './messaging.ts';
import './crm.ts';
import './ai.ts';
export { ROUTES, registerV1 } from './core.ts';
