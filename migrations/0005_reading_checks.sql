-- Checagem suspeita.
--
-- suspect_count: leituras seguidas que não batem com a anterior (nenhum tamanho
-- em comum, ou os mesmos tamanhos com outros ids). Na 3ª, a leitura nova vira a
-- base da fonte, com um aviso.
--
-- jump_seen_at: quando uma leitura com salto de preço ou de estoque ficou
-- esperando a confirmação de uma segunda, 2 a 3 min depois. Nulo sem nenhuma.
ALTER TABLE sources ADD COLUMN suspect_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN jump_seen_at INTEGER;
