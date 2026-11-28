CREATE TABLE IF NOT EXISTS users_whatsapp (
  id BIGSERIAL PRIMARY KEY,
  whatsapp_id TEXT NOT NULL UNIQUE,
  name TEXT,
  points INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id BIGSERIAL PRIMARY KEY,
  external_match_id TEXT NOT NULL UNIQUE,
  competition_code TEXT,
  competition_name TEXT,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  utc_date TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL,
  home_score INTEGER,
  away_score INTEGER,
  result TEXT CHECK (result IN ('HOME', 'DRAW', 'AWAY')),
  raw JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS polls (
  id BIGSERIAL PRIMARY KEY,
  whatsapp_poll_id TEXT NOT NULL UNIQUE,
  match_id BIGINT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'SCORED', 'CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scored_at TIMESTAMPTZ,
  poll_open_at TIMESTAMPTZ,
  result_check_after TIMESTAMPTZ,
  last_result_check_at TIMESTAMPTZ,
  result_check_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS poll_options (
  id BIGSERIAL PRIMARY KEY,
  poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  option_text TEXT NOT NULL,
  result_value TEXT NOT NULL CHECK (result_value IN ('HOME', 'DRAW', 'AWAY')),
  UNIQUE (poll_id, option_text)
);

CREATE TABLE IF NOT EXISTS votes (
  id BIGSERIAL PRIMARY KEY,
  poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users_whatsapp(id) ON DELETE CASCADE,
  selected_option TEXT NOT NULL,
  selected_result TEXT NOT NULL CHECK (selected_result IN ('HOME', 'DRAW', 'AWAY')),
  waha_vote_id TEXT,
  vote_timestamp BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (poll_id, user_id)
);

CREATE TABLE IF NOT EXISTS scores (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users_whatsapp(id) ON DELETE CASCADE,
  match_id BIGINT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  points INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, match_id, poll_id)
);

CREATE INDEX IF NOT EXISTS idx_polls_status ON polls(status);
CREATE INDEX IF NOT EXISTS idx_matches_status ON matches(status);
CREATE INDEX IF NOT EXISTS idx_votes_poll_id ON votes(poll_id);


ALTER TABLE polls ADD COLUMN IF NOT EXISTS poll_open_at TIMESTAMPTZ;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS result_check_after TIMESTAMPTZ;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS last_result_check_at TIMESTAMPTZ;
ALTER TABLE polls ADD COLUMN IF NOT EXISTS result_check_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_matches_utc_date ON matches(utc_date);
CREATE INDEX IF NOT EXISTS idx_polls_result_check_after ON polls(result_check_after);


-- Ajuste de regra: enquetes reais abertas só devem ser apuradas a partir de 2 horas após o início do jogo.
UPDATE polls p
SET result_check_after = m.utc_date + interval '120 minutes'
FROM matches m
WHERE p.match_id = m.id
  AND p.status = 'OPEN'
  AND COALESCE(m.competition_code, '') <> 'TEST'
  AND p.result_check_after IS NOT NULL
  AND p.result_check_after < m.utc_date + interval '120 minutes';


-- Palpites de placar exato enviados por comando !palpite.
CREATE TABLE IF NOT EXISTS score_predictions (
  id BIGSERIAL PRIMARY KEY,
  poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  match_id BIGINT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users_whatsapp(id) ON DELETE CASCADE,
  home_score INTEGER NOT NULL CHECK (home_score >= 0),
  away_score INTEGER NOT NULL CHECK (away_score >= 0),
  prediction_timestamp BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (poll_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_score_predictions_poll_id ON score_predictions(poll_id);
CREATE INDEX IF NOT EXISTS idx_score_predictions_match_id ON score_predictions(match_id);

-- Permite registrar pontos separados para resultado simples e placar exato.
ALTER TABLE scores ADD COLUMN IF NOT EXISTS score_type TEXT NOT NULL DEFAULT 'RESULT';
ALTER TABLE scores DROP CONSTRAINT IF EXISTS scores_user_id_match_id_poll_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_scores_user_match_poll_type
  ON scores(user_id, match_id, poll_id, score_type);


-- Bola de cristal: palpite do campeão da Copa.
CREATE TABLE IF NOT EXISTS crystal_ball_predictions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users_whatsapp(id) ON DELETE CASCADE,
  team TEXT NOT NULL,
  normalized_team TEXT NOT NULL,
  prediction_timestamp BIGINT NOT NULL,
  awarded_at TIMESTAMPTZ,
  awarded_points INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS idx_crystal_ball_predictions_normalized_team
  ON crystal_ball_predictions(normalized_team);



-- Resumo diário: enviado uma vez após a última apuração do dia.
CREATE TABLE IF NOT EXISTS daily_reports (
  id BIGSERIAL PRIMARY KEY,
  report_date DATE NOT NULL,
  chat_id TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  summary JSONB,
  UNIQUE (report_date, chat_id)
);

-- Compatibilidade para versões antigas do resumo diário.
-- A trava correta é um resumo por data e por grupo/chat.
ALTER TABLE daily_reports ADD COLUMN IF NOT EXISTS chat_id TEXT;
UPDATE daily_reports
SET chat_id = 'legacy'
WHERE chat_id IS NULL;
ALTER TABLE daily_reports ALTER COLUMN chat_id SET NOT NULL;
ALTER TABLE daily_reports DROP CONSTRAINT IF EXISTS daily_reports_report_date_key;
DROP INDEX IF EXISTS daily_reports_report_date_unique;
CREATE UNIQUE INDEX IF NOT EXISTS daily_reports_report_date_chat_id_unique
ON daily_reports (report_date, chat_id);


-- Resumo semanal: enviado uma vez por semana após o último jogo de domingo
-- ou após jogo da madrugada de segunda que ainda conta para a semana anterior.
CREATE TABLE IF NOT EXISTS weekly_reports (
  id BIGSERIAL PRIMARY KEY,
  week_start_date DATE NOT NULL UNIQUE,
  week_end_date DATE NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  summary JSONB
);

-- Ajustes manuais de pontos para relatórios por período.
-- Útil quando o ranking geral foi corrigido manualmente, mas a tabela scores não tem o lançamento.
CREATE TABLE IF NOT EXISTS manual_point_adjustments (
  id BIGSERIAL PRIMARY KEY,
  normalized_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  points INTEGER NOT NULL,
  reason TEXT NOT NULL,
  adjusted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (normalized_name, reason)
);

-- Correção informada pelo administrador: a API retornou resultado incorreto e o ranking geral
-- já foi ajustado manualmente. Este lançamento serve para o resumo semanal contabilizar o +1.
INSERT INTO manual_point_adjustments (normalized_name, display_name, points, reason)
VALUES (
  'liizicabet',
  'LiiZicaBet',
  1,
  'Correção manual: API enviou resultado incorreto; ponto já ajustado no ranking geral.'
)
ON CONFLICT (normalized_name, reason) DO NOTHING;

-- Bola de cristal expandida: campeão, vice e artilheiro.
ALTER TABLE crystal_ball_predictions ADD COLUMN IF NOT EXISTS vice_team TEXT;
ALTER TABLE crystal_ball_predictions ADD COLUMN IF NOT EXISTS normalized_vice_team TEXT;
ALTER TABLE crystal_ball_predictions ADD COLUMN IF NOT EXISTS vice_awarded_at TIMESTAMPTZ;
ALTER TABLE crystal_ball_predictions ADD COLUMN IF NOT EXISTS vice_awarded_points INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crystal_ball_predictions ADD COLUMN IF NOT EXISTS top_scorer TEXT;
ALTER TABLE crystal_ball_predictions ADD COLUMN IF NOT EXISTS normalized_top_scorer TEXT;
ALTER TABLE crystal_ball_predictions ADD COLUMN IF NOT EXISTS top_scorer_awarded_at TIMESTAMPTZ;
ALTER TABLE crystal_ball_predictions ADD COLUMN IF NOT EXISTS top_scorer_awarded_points INTEGER NOT NULL DEFAULT 0;
ALTER TABLE matches ADD COLUMN IF NOT EXISTS started_notification_sent_at TIMESTAMPTZ;

-- Mata-mata: palpite de quem se classifica.
CREATE TABLE IF NOT EXISTS qualification_predictions (
  id BIGSERIAL PRIMARY KEY,
  poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  match_id BIGINT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users_whatsapp(id) ON DELETE CASCADE,
  qualified_result TEXT NOT NULL CHECK (qualified_result IN ('HOME', 'AWAY')),
  prediction_timestamp BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (poll_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_qualification_predictions_poll_id ON qualification_predictions(poll_id);
CREATE INDEX IF NOT EXISTS idx_qualification_predictions_match_id ON qualification_predictions(match_id);
