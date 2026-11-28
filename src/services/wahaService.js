import axios from 'axios';
import { env } from '../config/env.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const client = axios.create({
  baseURL: env.waha.baseUrl,
  timeout: 20000,
  headers: env.waha.apiKey ? { 'X-Api-Key': env.waha.apiKey } : undefined
});

export async function sendText({ chatId = env.waha.chatId, text }) {
  const payload = {
    session: env.waha.session,
    chatId,
    text
  };

  const maxAttempts = 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const { data } = await client.post('/api/sendText', payload);
      return data;
    } catch (error) {
      const status = error?.response?.status;
      const message = error?.response?.data?.message || error?.message;
      console.error('[WAHA sendText] falha ao enviar mensagem', {
        attempt,
        maxAttempts,
        status,
        message,
        chatId
      });

      if (attempt < maxAttempts) {
        await sleep(1000);
        continue;
      }

      // Não derruba o webhook do bot se o WAHA/Chromium falhar em uma resposta.
      // A escolha/voto/palpite já pode ter sido salvo no banco, então retornar falha é mais seguro.
      return { failed: true, status, message };
    }
  }
}

export async function sendPoll({ chatId = env.waha.chatId, name, options, multipleAnswers = false }) {
  const { data } = await client.post('/api/sendPoll', {
    session: env.waha.session,
    chatId,
    poll: {
      name,
      options,
      multipleAnswers
    }
  });
  return data;
}


export async function pinMessage({ chatId = env.waha.chatId, messageId, duration = 86400 }) {
  if (!messageId) return { skipped: true, reason: 'messageId ausente' };
  const { data } = await client.post(`/api/${env.waha.session}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/pin`, {
    duration
  });
  return data;
}

export async function unpinMessage({ chatId = env.waha.chatId, messageId }) {
  if (!messageId) return { skipped: true, reason: 'messageId ausente' };
  const { data } = await client.post(`/api/${env.waha.session}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/unpin`);
  return data;
}

export async function forwardMessage({ chatId = env.waha.chatId, messageId }) {
  if (!messageId) return { skipped: true, reason: 'messageId ausente' };

  const payload = {
    session: env.waha.session,
    chatId,
    id: messageId,
    messageId
  };

  try {
    const { data } = await client.post('/api/forwardMessage', payload);
    return data;
  } catch (error) {
    const status = error?.response?.status;
    const message = error?.response?.data?.message || error?.message;
    console.error('[WAHA forwardMessage] falha ao encaminhar mensagem', {
      status,
      message,
      chatId,
      messageId
    });

    return { failed: true, status, message };
  }
}

