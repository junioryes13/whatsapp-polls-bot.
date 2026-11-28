import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env.js';
import { webhooksRouter } from './routes/webhooks.js';
import { jobsRouter } from './routes/jobs.js';
import { rankingRouter } from './routes/ranking.js';
import { messagesRouter } from './routes/messages.js';
import { pollsRouter } from './routes/polls.js';
import { startScheduler } from './jobs/scheduler.js';

const app = express();

app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(morgan('dev'));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'whatsapp-polls-bot' });
});

app.use('/webhooks', webhooksRouter);
app.use('/jobs', jobsRouter);
app.use('/ranking', rankingRouter);
app.use('/messages', messagesRouter);
app.use('/polls', pollsRouter);

app.use((req, res) => {
  res.status(404).json({ ok: false, message: 'Rota não encontrada' });
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(error.response?.status || 500).json({
    ok: false,
    message: error.message || 'Erro interno',
    details: error.response?.data || undefined
  });
});

app.listen(env.port, () => {
  console.log(`Servidor rodando na porta ${env.port}`);
  startScheduler();
});
