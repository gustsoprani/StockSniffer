-- O que o cartão e os alertas mostram da página.
--
-- sources.page_at: a hora da cópia que a loja entregou, quando ela já tinha mais de
-- 1 h. Nulo na página nova.
-- sources.image_page_url: a foto que a página citou, quando a guardada em image_url
-- é a mesma em outro formato. Enquanto a página citar a mesma, o robô não procura de novo.
ALTER TABLE sources ADD COLUMN page_at INTEGER;
ALTER TABLE sources ADD COLUMN image_page_url TEXT;
