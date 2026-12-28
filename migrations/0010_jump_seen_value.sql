-- O que a leitura com salto mostrou.
--
-- jump_seen_value: o tipo do salto e, na mudança de preço, o preço visto
-- ("price_drop:pix:9990", "sold_out"). A segunda leitura só confirma o salto
-- se mostrar o mesmo. Nulo sem salto esperando.
ALTER TABLE sources ADD COLUMN jump_seen_value TEXT;
