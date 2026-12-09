/**
 * JobFinder — jobs routes (§5.3).
 *
 *   POST /api/resume                  upload resume (raw body PDF/DOCX/TXT)
 *   GET  /api/resume                  current parsed resume
 *   POST /api/jobs/search             { title, location, remote, salary } -> scored jobs
 *   GET  /api/jobs                    stored jobs (?status=saved&page=)
 *   POST /api/jobs                    save a search result { job }
 *   POST /api/jobs/:id/status         change status (saved/discarded/applied)
 *   POST /api/jobs/:id/match          re-score an existing job
 *   GET  /api/jobs/stats              dashboard counters
 *
 * Fase 4 (dois fluxos separados):
 *   GET  /api/jobs/portals            catálogo de portais (implementados vs stub)
 *   POST /api/jobs/portals/search     busca em portal externo (Indeed/Gupy)
 *   POST /api/jobs/:id/apply-portal   candidatura REAL em portal externo
 *   POST /api/jobs/linkedin/apply     Fluxo A: Easy Apply no LinkedIn (nativo)
 *
 * Tolerância de boot (0.1.31): o motor de portais é carregado via import
 * dinâmico em try/catch — se QUALQUER módulo de portais falhar (arquivo
 * ausente no runtime, dependência quebrada, JSON inválido), o servidor web
 * CONTINUA de pé e a stack completa vai para o jobfinder.log; as rotas de
 * portais respondem 501 com a mensagem do erro em vez de derrubar o processo.
 */
import express, { Router } from 'express';

import { asyncRoute, notFound } from '../middleware/errors.mjs';
import { extractText, parseResume } from '../services/jobs/resumeParser.mjs';
import { searchJobs, saveJob, setJobStatus, scoreJob } from '../services/jobs/jobSearch.mjs';

export async function jobsRoutes(ctx) {
  const { store, logger, config } = ctx;
  const router = Router();

  // Motor de portais: carregamento tolerante (forense do "servidor encerrou
  // com code 1"). Se o import de qualquer módulo de portais falhar, logamos
  // a STACK completa e seguimos de pé — as rotas de portais devolvem 501.
  let portals = null;
  try {
    const [registry, apply, linkedIn] = await Promise.all([
      import('../services/jobs/portals/PortalsRegistry.js'),
      import('../services/jobs/portals/portalApply.mjs'),
      import('../services/jobs/portals/LinkedInAdapter.js'),
    ]);
    portals = {
      listPortals: registry.listPortals,
      // Multi-portal: preferir a versão que aceita `portals: [...]` (busca em
      // uma única requisição com todos os portais selecionados).
      searchPortal: apply.searchPortals ?? apply.searchPortal,
      applyToPortal: apply.applyToPortal,
      portalQuota: apply.portalQuota,
      LinkedInAdapter: linkedIn.LinkedInAdapter,
    };
  } catch (err) {
    logger?.error('jobs', 'falha ao carregar o motor de portais (servidor segue de pé)', {
      message: err?.message,
      stack: err?.stack,
    });
  }

  /** Responde 501 quando o motor de portais não carregou. */
  const portalUnavailable = (res) =>
    res.status(501).json({
      error: {
        code: 'portal_unavailable',
        message: 'O motor de portais não carregou — veja o detalhe em jobfinder.log.',
      },
    });

  router.get(
    '/resume',
    asyncRoute((req, res) => {
      const resume = store.read('resume.json', null);
      res.json({ resume });
    })
  );

  router.post(
    '/resume',
    express.raw({ type: () => true, limit: '8mb' }),
    asyncRoute(async (req, res) => {
      const fileName = String(req.query.fileName ?? 'curriculo');
      const mimeType = String(req.query.mimeType ?? req.headers['content-type'] ?? '');
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''), 'utf8');
      if (!buffer.length) {
        throw Object.assign(new Error('Arquivo vazio.'), { status: 400, code: 'bad_request' });
      }
      const text = await extractText(buffer, mimeType || fileName);
      const parsed = parseResume(text);
      const resume = await store.update('resume.json', () => ({
        uploadedAt: new Date().toISOString(),
        fileName,
        mimeType: mimeType || null,
        text: parsed.text,
        skills: parsed.skills,
        titles: parsed.titles,
        yearsExperience: parsed.yearsExperience,
        education: parsed.education,
        languages: parsed.languages,
      }));
      logger.info('jobs', 'resume parsed', { fileName, chars: parsed.text.length, skills: parsed.skills.length });
      res.status(201).json({ resume });
    })
  );

  router.post(
    '/jobs/search',
    asyncRoute(async (req, res) => {
      const result = await searchJobs(ctx, req.body ?? {});
      res.json(result);
    })
  );

  router.get(
    '/jobs',
    asyncRoute((req, res) => {
      const { status, minScore } = req.query;
      const where = (job) => {
        if (status && job.status !== status) return false;
        if (minScore && (job.matchScore ?? 0) < Number(minScore)) return false;
        return true;
      };
      res.json(
        store.query('jobs.json', {
          where,
          sort: 'matchScore',
          order: 'desc',
          page: Number(req.query.page) || 1,
          limit: Number(req.query.limit) || 20,
        })
      );
    })
  );

  router.post(
    '/jobs',
    asyncRoute(async (req, res) => {
      const job = req.body?.job ?? req.body;
      const saved = await saveJob(ctx, job, req.body?.status ?? 'saved');
      res.status(201).json({ job: saved });
    })
  );

  router.post(
    '/jobs/:id/status',
    asyncRoute(async (req, res) => {
      const updated = await setJobStatus(ctx, req.params.id, req.body?.status);
      res.json({ job: updated });
    })
  );

  router.post(
    '/jobs/:id/match',
    asyncRoute(async (req, res) => {
      const job = store.find('jobs.json', req.params.id);
      if (!job) throw notFound('Job');
      const resume = store.read('resume.json', null);
      const scored = await scoreJob(ctx, job, resume);
      const updated = await store.patch('jobs.json', job.id, {
        matchScore: scored.matchScore,
        missingSkills: scored.missingSkills,
        matchedSkills: scored.matchedSkills,
        matchSummary: scored.matchSummary,
      });
      res.json({ job: updated });
    })
  );

  // ---- Fase 4: catálogo de portais (Fluxo B) ---------------------------
  router.get(
    '/jobs/portals',
    asyncRoute((req, res) => {
      if (!portals) return portalUnavailable(res);
      const keys = ctx.config?.portalApiKeys ?? {};
      // A UI mostra cadeado/aviso por portal: requiresKey sem chave configurada.
      const list = portals.listPortals().map((portal) => ({
        ...portal,
        keyConfigured: portal.requiresKey ? Boolean(keys[portal.id]) : true,
      }));
      res.json({ portals: list, quota: portals.portalQuota(ctx) });
    })
  );

  // ---- Fase 4: busca em portal externo ---------------------------------
  router.post(
    '/jobs/portals/search',
    asyncRoute(async (req, res) => {
      if (!portals) return portalUnavailable(res);
      const body = req.body ?? {};
      if (!body.portalId && !(Array.isArray(body.portals) && body.portals.length)) {
        throw Object.assign(new Error('portalId (ou portals: [...]) é obrigatório.'), { status: 400, code: 'bad_request' });
      }
      if (!String(body.query ?? body.title ?? '').trim()) {
        throw Object.assign(new Error('Informe o cargo desejado (query).'), { status: 400, code: 'bad_request' });
      }
      const ids = Array.isArray(body.portals) && body.portals.length ? body.portals : [String(body.portalId)];
      const result = await portals.searchPortal(ctx, {
        portals: ids,
        portalId: ids[0],
        country: String(body.country ?? 'BR'),
        query: String(body.query ?? body.title ?? ''),
        location: String(body.location ?? ''),
      });
      res.json(result);
    })
  );

  // ---- Fase 4: candidatura em portal externo --------------------------
  router.post(
    '/jobs/:id/apply-portal',
    asyncRoute(async (req, res) => {
      if (!portals) return portalUnavailable(res);
      const job = store.find('jobs.json', req.params.id) ?? req.body?.job;
      if (!job?.url) throw notFound('Job');
      const result = await portals.applyToPortal(ctx, {
        job,
        portalId: req.body?.portalId ?? job.portal,
        answers: req.body?.answers ?? {},
        country: req.body?.country,
      });
      if (job.id) await store.patch('jobs.json', job.id, { status: 'applied' }).catch(() => {});
      res.status(201).json(result);
    })
  );

  // ---- Fase 4: candidatura genérica (rota usada pela UI) ---------------
  router.post(
    '/jobs/portals/apply',
    asyncRoute(async (req, res) => {
      if (!portals) return portalUnavailable(res);
      const result = await portals.applyToPortal(ctx, req.body ?? {});
      res.status(201).json(result);
    })
  );

  // ---- Fase 4: Fluxo A (LinkedIn nativo) --------------------------------
  const linkedIn = portals ? new portals.LinkedInAdapter() : null;

  router.post(
    '/jobs/linkedin/apply',
    asyncRoute(async (req, res) => {
      if (!linkedIn) return portalUnavailable(res);
      const job = store.find('jobs.json', req.body?.id ?? '') ?? req.body?.job;
      if (!job?.url) throw notFound('Job');
      const result = await linkedIn.applyToJob(ctx, { job });
      if (job.id) await store.patch('jobs.json', job.id, { status: 'applied' }).catch(() => {});
      res.status(201).json(result);
    })
  );

  // ---- Fase 4: busca LinkedIn (atalho explícito do Fluxo A) -------------
  router.post(
    '/jobs/linkedin/search',
    asyncRoute(async (req, res) => {
      if (!linkedIn) return portalUnavailable(res);
      const result = await linkedIn.searchJobs(ctx, req.body ?? {});
      res.json(result);
    })
  );

  router.get(
    '/jobs/stats',
    asyncRoute((req, res) => {
      const jobs = store.list('jobs.json');
      const byStatus = {};
      let scoreSum = 0;
      let scored = 0;
      for (const job of jobs) {
        byStatus[job.status] = (byStatus[job.status] ?? 0) + 1;
        if (typeof job.matchScore === 'number' && job.matchScore > 0) {
          scoreSum += job.matchScore;
          scored += 1;
        }
      }
      const resume = store.read('resume.json', null);
      res.json({
        total: jobs.length,
        byStatus,
        averageScore: scored ? Math.round(scoreSum / scored) : 0,
        resumeLoaded: Boolean(resume?.text),
        skillsFound: resume?.skills?.length ?? 0,
      });
    })
  );

  return router;
}