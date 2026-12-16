-- Bloqueio por loja.
--
-- block_streak: tentativas seguidas em que a loja bloqueou o robô (página
-- anti-robô, ou 401, 403 ou 429 sem redirecionamento), em qualquer fonte dela.
-- Zera na primeira resposta da loja que não seja bloqueio.
--
-- blocked_until: até quando nenhuma fonte da loja é checada. Nulo sem bloqueio.
ALTER TABLE stores ADD COLUMN block_streak INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stores ADD COLUMN blocked_until INTEGER;
