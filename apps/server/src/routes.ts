// HTTP routes of the app, one module per area in src/routes/. Registered on the same Fastify instance, in this order
// (no plugin encapsulation: hooks and the error handler apply to every route, as before the split).
import type { FastifyInstance, FastifyReply } from 'fastify';
import { HttpError } from './routes/bersama.ts';
import { authRoutes } from './routes/auth.ts';
import { adminPusatRoutes } from './routes/admin-pusat.ts';
import { adminCabangRoutes } from './routes/admin-cabang.ts';
import { transaksiRoutes } from './routes/transaksi.ts';
import { financeRoutes } from './routes/finance.ts';
import { rekonsiliasiRoutes } from './routes/rekonsiliasi.ts';
import { uangMasukRoutes } from './routes/uangmasuk.ts';
import { konfirmasiHargaRoutes } from './routes/konfirmasiharga.ts';
import { headStoreRoutes } from './routes/headstore.ts';
import { revisiRoutes } from './routes/revisi.ts';
import { chatRoutes } from './routes/chat.ts';
import { checkerRoutes } from './routes/checker.ts';
import { itemRoutes } from './routes/items.ts';
import { pengukuranRoutes } from './routes/pengukuran.ts';
import { beliRoutes } from './routes/beli.ts';
import { poRoutes } from './routes/po.ts';
import { edgeRoutes } from './routes/edge.ts';
import { tabletRoutes } from './routes/tablet.ts';
import { publikRoutes } from './routes/publik.ts';
import { rapigRoutes } from './routes/rapig.ts';
import { websocketRoutes } from './routes/websocket.ts';

export async function routes(app: FastifyInstance) {
  app.setErrorHandler((err: any, _req, reply: FastifyReply) => {
    const status = err instanceof HttpError ? err.status : (err.statusCode ?? 500);
    if (status >= 500) app.log.error(err);
    reply.status(status).send({ error: status >= 500 ? 'Terjadi kesalahan server' : err.message });
  });

  await authRoutes(app);
  await adminPusatRoutes(app);
  await adminCabangRoutes(app);
  await transaksiRoutes(app);
  await financeRoutes(app);
  await rekonsiliasiRoutes(app);
  await uangMasukRoutes(app);
  await konfirmasiHargaRoutes(app);
  await headStoreRoutes(app);
  await revisiRoutes(app);
  await chatRoutes(app);
  await checkerRoutes(app);
  await itemRoutes(app);
  await pengukuranRoutes(app);
  await beliRoutes(app);
  await poRoutes(app);
  await edgeRoutes(app);
  await tabletRoutes(app);
  await publikRoutes(app);
  await rapigRoutes(app);
  await websocketRoutes(app);
}
