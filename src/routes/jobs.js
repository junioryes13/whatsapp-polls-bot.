import express from 'express';
import {
  createDueMatchPolls,
  createTodayPolls,
  scoreDueRealPolls,
  scoreDueTestPolls,
  scoreFinishedPolls,
  syncTodayMatches
} from '../services/pollService.js';

export const jobsRouter = express.Router();

jobsRouter.post('/sync-today-matches', async (req, res, next) => {
  try {
    const result = await syncTodayMatches(req.body?.date);
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

jobsRouter.post('/create-due-polls', async (_req, res, next) => {
  try {
    const result = await createDueMatchPolls();
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

jobsRouter.post('/score-due-real', async (_req, res, next) => {
  try {
    const result = await scoreDueRealPolls();
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

// Mantido por compatibilidade: cria todas as enquetes do dia imediatamente.
jobsRouter.post('/create-today-polls', async (req, res, next) => {
  try {
    const result = await createTodayPolls(req.body?.date);
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

jobsRouter.post('/score-finished', async (_req, res, next) => {
  try {
    const result = await scoreFinishedPolls();
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

jobsRouter.post('/score-test', async (_req, res, next) => {
  try {
    const result = await scoreDueTestPolls();
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});
