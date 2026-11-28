import express from 'express';
import { createTestPoll, getPollVotes } from '../services/pollService.js';

export const pollsRouter = express.Router();

pollsRouter.post('/test', async (req, res, next) => {
  try {
    const result = await createTestPoll({
      homeTeam: req.body?.homeTeam,
      awayTeam: req.body?.awayTeam,
      startsInMinutes: req.body?.startsInMinutes,
      finishesInMinutes: req.body?.finishesInMinutes,
      finalResult: req.body?.finalResult
    });

    res.json({
      ok: true,
      message: 'Enquete de teste criada. Os votos só serão aceitos antes do horário de início configurado.',
      result
    });
  } catch (error) {
    next(error);
  }
});

pollsRouter.get('/:id/votes', async (req, res, next) => {
  try {
    const pollId = Number(req.params.id);
    if (!Number.isInteger(pollId) || pollId <= 0) {
      return res.status(400).json({ ok: false, message: 'ID da enquete inválido.' });
    }

    const poll = await getPollVotes(pollId);
    if (!poll) {
      return res.status(404).json({ ok: false, message: 'Enquete não encontrada.' });
    }

    return res.json({ ok: true, poll });
  } catch (error) {
    next(error);
  }
});
