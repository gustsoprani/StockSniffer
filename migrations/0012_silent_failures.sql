-- Duas falhas que ficavam mudas.
--
-- sources.suspect_variant_ids: os ids que a última leitura suspeita mostrou, quando
-- eram ids novos. A segunda leitura vale logo se mostrar os mesmos, também com uma
-- falha de rede ou um bloqueio no meio das duas. Nulo sem leitura suspeita esperando.
-- stores.error_streak: visitas seguidas à loja que pararam num erro do robô. Zera na
-- primeira que termina.
ALTER TABLE sources ADD COLUMN suspect_variant_ids TEXT;
ALTER TABLE stores ADD COLUMN error_streak INTEGER NOT NULL DEFAULT 0;
