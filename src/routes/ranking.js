import express from 'express';
import { getRanking } from '../services/pollService.js';

export const rankingRouter = express.Router();

rankingRouter.get('/', async (_req, res, next) => {
  try {
    const ranking = await getRanking();
    res.json({ ok: true, ranking });
  } catch (error) {
    next(error);
  }
});
