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
 *   POST /api/jobs/:id/apply-portal   candidatura em portal externo (dry-run: print sem enviar)
 *   POST /api/jobs/linkedin/apply     Fluxo A: Easy Apply no LinkedIn (nativo)
 */
import express, { Router } from 'express';

import { asyncRoute, notFound } from '../middleware/errors.mjs';
import { extractText, parseResume } from '../services/jobs/resumeParser.mjs';
import { searchJobs, saveJob, setJobStatus, scoreJob } from '../services/jobs/jobSearch.mjs';
import { listPortals } from '../services/jobs/portals/PortalsRegistry.js';
import { searchPortal, searchPortals, applyToPortal, portalQuota } from '../services/jobs/portals/portalApply.mjs';
import { LinkedInAdapter } from '../services/jobs/portals/LinkedInAdapter.js';

/** Fluxo A (LinkedIn): adapter nativo — nunca se mistura aos portais. */
const linkedIn = new LinkedInAdapter();

export function jobsRoutes(ctx) {
  const { store, logger, config } = ctx;
  const router = Router();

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
      const scored = scoreJob(job, resume);
      const updated = await store.patch('jobs.json', job.id, {
        matchScore: scored.matchScore,
        skillGaps: scored.skillGaps,
        matchedSkills: scored.matchedSkills,
        recommendation: scored.recommendation,
      });
      res.json({ job: updated });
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

  // ---- Fase 4: catálogo de portais (Fluxo B) ---------------------------
  router.get(
    '/jobs/portals',
    asyncRoute((req, res) => {
      res.json({ portals: listPortals(), quota: portalQuota(ctx) });
    })
  );

  // ---- Fase 4: busca em portal(is) externo(s) ---------------------------
  // Aceita o multi-select da UI (`portals: ['indeed','gupy']`) ou o atalho
  // de um portal só (`portalId`).
  router.post(
    '/jobs/portals/search',
    asyncRoute(async (req, res) => {
      const body = req.body ?? {};
      if (!String(body.query ?? body.title ?? '').trim()) {
        throw Object.assign(new Error('Informe o cargo desejado (query).'), { status: 400, code: 'bad_request' });
      }
      const multi = Array.isArray(body.portals) && body.portals.length > 0;
      if (!multi && !body.portalId) {
        throw Object.assign(new Error('Selecione ao menos um portal.'), { status: 400, code: 'bad_request' });
      }
      const result = multi
        ? await searchPortals(ctx, {
            portals: body.portals,
            country: String(body.country ?? 'BR'),
            query: String(body.query ?? body.title ?? ''),
            location: String(body.location ?? ''),
          })
        : await searchPortal(ctx, {
            portalId: String(body.portalId),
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
      const job = store.find('jobs.json', req.params.id) ?? req.body?.job;
      if (!job?.url) throw notFound('Job');
      const result = await applyToPortal(ctx, {
        job,
        portalId: req.body?.portalId ?? job.portal,
        dryRun: req.body?.dryRun,
        answers: req.body?.answers ?? {},
        country: req.body?.country,
      });
      if (job.id) await store.patch('jobs.json', job.id, { status: 'applied' }).catch(() => {});
      res.status(201).json(result);
    })
  );

  // ---- Fase 4: candidatura direta num resultado de busca (job no body) --
  router.post(
    '/jobs/portals/apply',
    asyncRoute(async (req, res) => {
      const job = req.body?.job ?? req.body ?? {};
      if (!job?.url) {
        throw Object.assign(new Error('job.url é obrigatório.'), { status: 400, code: 'bad_request' });
      }
      const result = await applyToPortal(ctx, {
        job,
        portalId: req.body?.portalId ?? req.body?.portal ?? job.portal,
        dryRun: req.body?.dryRun,
        answers: req.body?.answers ?? {},
        country: req.body?.country,
      });
      if (req.body?.id) await store.patch('jobs.json', req.body.id, { status: 'applied' }).catch(() => {});
      res.status(201).json(result);
    })
  );

  // ---- Fase 4: Fluxo A (LinkedIn nativo) --------------------------------
  router.post(
    '/jobs/linkedin/apply',
    asyncRoute(async (req, res) => {
      const job = store.find('jobs.json', req.body?.id ?? '') ?? req.body?.job;
      if (!job?.url) throw notFound('Job');
      const result = await linkedIn.applyToJob(ctx, { job, dryRun: req.body?.dryRun });
      if (job.id) await store.patch('jobs.json', job.id, { status: 'applied' }).catch(() => {});
      res.status(201).json(result);
    })
  );

  // ---- Fase 4: busca LinkedIn (atalho explícito do Fluxo A) -------------
  router.post(
    '/jobs/linkedin/search',
    asyncRoute(async (req, res) => {
      const result = await linkedIn.searchJobs(ctx, req.body ?? {});
      res.json(result);
    })
  );

  return router;
}
