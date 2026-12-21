// Rapig staging: karyawan/cabang/customer dibaca dari worker Rapig-monitor, candidate customer dari
// antrian diverifikasi CS lewat intake rapig-system. Semua wajib login staff; tanpa env RAPIG_*
// endpoint ini menjawab 503 dan tidak mengubah perilaku lama.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { rapigCandidates, rapigList, rapigStats, rapigVerify, type RapigEntity } from '../rapig.ts';
import { staffOf } from './bersama.ts';

const limitOf = (req: FastifyRequest) => Number((req.query as { limit?: string }).limit) || 100;

export async function rapigRoutes(app: FastifyInstance) {
  app.get('/api/rapig/stats', async (req) => {
    staffOf(req);
    return rapigStats();
  });

  const list = (entity: RapigEntity) => async (req: FastifyRequest) => {
    staffOf(req);
    return rapigList(entity, limitOf(req));
  };
  app.get('/api/rapig/employees', list('karyawan'));
  app.get('/api/rapig/branches', list('cabang'));
  app.get('/api/rapig/customers', list('customer'));

  // Candidate customer dari antrian untuk verifikasi CS.
  app.get('/api/rapig/candidates', async (req) => {
    staffOf(req);
    return rapigCandidates();
  });

  app.post('/api/rapig/candidates/:id/verify', async (req, reply) => {
    const s = staffOf(req);
    const { id } = req.params as { id: string };
    const hasil = await rapigVerify(id, s.nama || s.sid || 'monitor-cs');
    return reply.code(202).send(hasil);
  });
}
