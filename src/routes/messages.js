import express from 'express';
import { env } from '../config/env.js';
import { sendText } from '../services/wahaService.js';

export const messagesRouter = express.Router();

messagesRouter.post('/send', async (req, res, next) => {
  try {
    const { text, chatId } = req.body || {};

    if (!text || typeof text !== 'string') {
      return res.status(400).json({
        ok: false,
        message: 'Informe o campo text no body da requisição.'
      });
    }

    const targetChatId = chatId || env.waha.chatId;

    const result = await sendText({
      chatId: targetChatId,
      text
    });

    return res.json({
      ok: true,
      chatId: targetChatId,
      result
    });
  } catch (error) {
    next(error);
  }
});
