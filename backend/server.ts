import express from 'express';
import type { ErrorRequestHandler, Response } from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { bulkIssue, getCertificate, HttpError, listCertificates, listCourseLearners, positiveInt, readFilters, revoke } from './certificates.ts';
import type { ActorContext } from './certificates.ts';
import { digest, initialize } from './db.ts';

type Principal = ActorContext & { email: string; role: string; name: string };

export function createServer(databasePath: string) {
  const db = initialize(databasePath);
  const app = express();
  app.disable('x-powered-by');
  const api = express.Router();
  let exportsInProgress = 0;

  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const credential = req.get('authorization')?.match(/^Bearer ([!-~]{1,256})$/i)?.[1];
    const actor = credential && db.prepare(`
      SELECT a.id AS actorId, t.id AS tenantId, t.time_zone AS timeZone, a.email, a.role, t.name
      FROM admins a JOIN tenants t ON t.id = a.tenant_id
      WHERE a.token_hash = ? AND a.disabled_at_utc IS NULL`).get(digest(credential)) as Principal | undefined;
    if (!actor) {
      res.set('WWW-Authenticate', 'Bearer');
      return next(new HttpError(401, 'UNAUTHENTICATED', 'A valid demo identity is required.'));
    }
    if (actor.role !== 'TENANT_ADMIN') return next(new HttpError(403, 'FORBIDDEN', 'Access denied.'));
    res.locals.actor = actor;
    next();
  });
  api.use(express.json({ limit: '16kb' }));
  const actorFor = (res: Response) => res.locals.actor as Principal;

  api.get('/me', (_req, res) => {
    const actor = actorFor(res);
    res.json({ email: actor.email, role: actor.role,
      tenant: { id: actor.tenantId, name: actor.name, timeZone: actor.timeZone } });
  });
  api.get('/courses', (_req, res) => {
    const items = db.prepare('SELECT id, title FROM courses WHERE tenant_id = ? ORDER BY title, id')
      .all(actorFor(res).tenantId);
    res.json({ items });
  });
  api.get('/courses/:id/learners', (req, res) => {
    res.json(listCourseLearners(db, actorFor(res).tenantId, positiveInt(req.params.id),
      positiveInt(req.query.page ?? 1), positiveInt(req.query.pageSize ?? 10)));
  });
  api.get('/certificates', (req, res) => {
    const filters = readFilters(req.query, true);
    res.json(listCertificates(db, actorFor(res), filters,
      positiveInt(req.query.page ?? 1), positiveInt(req.query.pageSize ?? 25)));
  });
  api.get('/certificates/export', async (req, res) => {
    const filters = readFilters(req.query, false);
    const tenantId = actorFor(res).tenantId;
    if (exportsInProgress >= 2) {
      throw new HttpError(503, 'EXPORT_BUSY', 'Two exports are running. Please try again shortly.');
    }
    exportsInProgress++;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), 'ocean-ai-export-'));
      const outputPath = join(directory, 'certificates.csv');
      if (res.destroyed) return;
      await new Promise<void>((done, fail) => {
        const worker = new Worker(new URL('./export-worker.ts', import.meta.url), {
          workerData: { databasePath, outputPath, tenantId, filters },
        });
        const cancel = () => { void worker.terminate(); };
        res.once('close', cancel);
        worker.once('error', fail);
        worker.once('exit', (code) => {
          res.off('close', cancel);
          if (code === 0 || res.destroyed) done();
          else fail(new Error(`CSV worker exited with code ${code}`));
        });
      });
      if (!res.destroyed) {
        await new Promise<void>((done, fail) => {
          res.download(outputPath, 'certificates.csv', (error) => {
            if (error && !res.destroyed) fail(error);
            else done();
          });
        });
      }
    } finally {
      exportsInProgress--;
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  });
  api.post('/certificates/bulk-issue', (req, res) => {
    res.json(bulkIssue(db, actorFor(res), req.get('idempotency-key'), req.body));
  });
  api.get('/certificates/:id', (req, res) => {
    res.json(getCertificate(db, actorFor(res), positiveInt(req.params.id)));
  });
  api.post('/certificates/:id/revoke', (req, res) => {
    res.json(revoke(db, actorFor(res), positiveInt(req.params.id)));
  });
  api.use(() => { throw new HttpError(404, 'NOT_FOUND', 'Resource not found.'); });
  app.use('/api', api);
  app.use(express.static(fileURLToPath(new URL('../frontend/dist', import.meta.url))));

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
    } else if (error.status === 400 || error.status === 413) {
      res.status(error.status).json({ error: { code: 'INVALID_INPUT', message: 'Invalid request body.' } });
    } else if (typeof error.errcode === 'number' && (error.errcode & 255) === 5) {
      res.status(503).json({ error: { code: 'DB_BUSY', message: 'Please retry the request.' } });
    } else {
      console.error(error);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'The request could not be completed.' } });
    }
  };
  app.use(errors);
  return { app, close: () => db.close() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const databasePath = resolve(process.env.OCEAN_AI_DB ?? 'data/demo.sqlite');
  const port = Number(process.env.PORT ?? 3000);
  const { app, close } = createServer(databasePath);
  const server = app.listen(port, '127.0.0.1');
  server.once('listening', () => {
    const address = server.address();
    if (address && typeof address !== 'string') {
      console.log(`Certificate console: http://127.0.0.1:${address.port}`);
    }
  });
  server.once('error', (error) => {
    console.error(`Could not start the certificate console: ${error.message}`);
    close();
    process.exitCode = 1;
  });
  server.on('close', close);
}
