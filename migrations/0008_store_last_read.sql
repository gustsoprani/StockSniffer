-- Última leitura da loja.
--
-- last_read_at: quando a loja respondeu ao robô pela última vez sem bloquear
-- (qualquer resposta que não seja bloqueio nem erro de rede, a mesma regra que
-- tira a loja da espera). Nulo até a primeira leitura depois desta migração.
ALTER TABLE stores ADD COLUMN last_read_at INTEGER;
