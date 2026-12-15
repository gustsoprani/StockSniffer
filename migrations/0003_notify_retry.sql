-- Entrega confiável dos alertas.
--
-- Tentativas seguidas de mandar o alerta de uma fonte sem sucesso. Com o
-- Telegram fora, a fonte volta em 2, 4, 8, 16 e 32 min, em vez de esperar o
-- intervalo normal. Um envio que dá certo zera o contador.
ALTER TABLE sources ADD COLUMN notify_attempts INTEGER NOT NULL DEFAULT 0 CHECK (notify_attempts >= 0);

-- Updates do Telegram que o webhook já recebeu. O Telegram manda o mesmo update
-- de novo quando a resposta demora, e o comando rodaria duas vezes. A tarefa
-- diária apaga os antigos.
CREATE TABLE telegram_updates (
	update_id   INTEGER PRIMARY KEY,
	received_at INTEGER NOT NULL
);
