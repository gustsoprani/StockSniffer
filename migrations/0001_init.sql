-- Esquema inicial do StockSniffer.
--
-- Convenções:
-- - Datas em INTEGER: milissegundos desde a época Unix (UTC), como Date.now().
-- - Dinheiro em INTEGER: centavos.
-- - Booleanos em INTEGER 0/1.
-- - Listas que podem crescer (resultados de checagem, tipos de alerta) são
--   validadas no TypeScript, não com CHECK, porque mudar um CHECK no SQLite
--   exige recriar a tabela.

-- Produto que eu quero comprar. Pode ter várias fontes (lojas).
CREATE TABLE products (
	id                 INTEGER PRIMARY KEY,
	name               TEXT    NOT NULL,
	desired_size       TEXT    NOT NULL,
	target_price_cents INTEGER CHECK (target_price_cents IS NULL OR target_price_cents > 0),
	active             INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
	created_at         INTEGER NOT NULL
);

-- Loja, uma por domínio (sem "www."). O estado aberto/fechado é da loja.
CREATE TABLE stores (
	id              INTEGER PRIMARY KEY,
	domain          TEXT    NOT NULL UNIQUE,
	adapter_id      TEXT    NOT NULL,
	name            TEXT    NOT NULL,
	status          TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
	status_since    INTEGER NOT NULL,
	-- URL final da página de bloqueio, quando fechada.
	closed_url      TEXT,
	-- Referência da home com a loja aberta, para detectar bloqueio sem redirecionamento.
	home_final_url  TEXT,
	home_title      TEXT,
	home_link_count INTEGER,
	home_checked_at INTEGER,
	-- Aberta: nulo, ou "agora" quando há confirmação de fechamento pendente.
	-- Fechada: próxima checagem da home.
	next_check_at   INTEGER,
	last_checked_at INTEGER,
	created_at      INTEGER NOT NULL
);

CREATE INDEX stores_due ON stores (next_check_at) WHERE next_check_at IS NOT NULL;

-- Uma URL de produto numa loja.
CREATE TABLE sources (
	id               INTEGER PRIMARY KEY,
	product_id       INTEGER NOT NULL REFERENCES products (id) ON DELETE CASCADE,
	store_id         INTEGER NOT NULL REFERENCES stores (id),
	url              TEXT    NOT NULL UNIQUE,
	-- Rótulo do meu tamanho nesta loja ("42", "M").
	size_label       TEXT    NOT NULL,
	active           INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
	-- Agendamento.
	next_check_at    INTEGER NOT NULL,
	last_checked_at  INTEGER,
	fail_count       INTEGER NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
	last_outcome     TEXT,
	-- JSON: status HTTP, URL final, título da página e mensagem.
	last_error       TEXT,
	-- Último estado conhecido (do meu tamanho, no caso de available e stock).
	price_cents      INTEGER,
	pix_price_cents  INTEGER,
	list_price_cents INTEGER,
	available        INTEGER CHECK (available IN (0, 1)),
	stock            INTEGER,
	created_at       INTEGER NOT NULL
);

CREATE INDEX sources_due ON sources (next_check_at) WHERE active = 1;
CREATE INDEX sources_store ON sources (store_id);
CREATE INDEX sources_product ON sources (product_id);

-- Histórico. Gravado só quando algo muda, mais um registro por dia.
CREATE TABLE snapshots (
	id               INTEGER PRIMARY KEY,
	source_id        INTEGER NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
	checked_at       INTEGER NOT NULL,
	price_cents      INTEGER NOT NULL,
	pix_price_cents  INTEGER,
	list_price_cents INTEGER,
	available        INTEGER NOT NULL CHECK (available IN (0, 1)),
	stock            INTEGER,
	sizes_json       TEXT    NOT NULL
);

CREATE INDEX snapshots_source_time ON snapshots (source_id, checked_at);

-- Alertas enviados. Com cleared_at nulo, o alerta está ativo e não dispara de novo.
-- subject_id aponta para sources, products ou stores, conforme subject_type.
CREATE TABLE alerts (
	id           INTEGER PRIMARY KEY,
	subject_type TEXT    NOT NULL CHECK (subject_type IN ('source', 'product', 'store')),
	subject_id   INTEGER NOT NULL,
	type         TEXT    NOT NULL,
	value        TEXT,
	sent_at      INTEGER NOT NULL,
	cleared_at   INTEGER
);

CREATE UNIQUE INDEX alerts_active ON alerts (subject_type, subject_id, type) WHERE cleared_at IS NULL;

-- Conversa de várias etapas no bot (ex.: escolha de tamanho depois do /add).
-- Uma por chat, porque só existe um usuário.
CREATE TABLE pending_actions (
	chat_id      TEXT    PRIMARY KEY,
	kind         TEXT    NOT NULL,
	payload_json TEXT    NOT NULL,
	expires_at   INTEGER NOT NULL,
	created_at   INTEGER NOT NULL
);
