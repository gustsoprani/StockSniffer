-- Tamanho sumido da página.
--
-- Desde quando algum dos tamanhos da fonte não aparece na página, contado da
-- primeira checagem ok sem ele. Nulo quando todos aparecem. Com 2 dias, sai um
-- aviso com os tamanhos que a página mostra agora, para trocar ou manter.
ALTER TABLE sources ADD COLUMN size_missing_since INTEGER;
