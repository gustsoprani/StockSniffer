-- Âncora da queda de preço.
--
-- anchor_pix_cents e anchor_card_cents: os preços (Pix e cartão) da última
-- mensagem de preço e estoque que saiu para a fonte. A queda de preço compara
-- com eles, e não com a checagem anterior, para pegar a queda que vem aos
-- poucos. Nulos até a primeira checagem depois desta migração, que usa o preço
-- da checagem anterior no lugar.
ALTER TABLE sources ADD COLUMN anchor_pix_cents INTEGER;
ALTER TABLE sources ADD COLUMN anchor_card_cents INTEGER;
