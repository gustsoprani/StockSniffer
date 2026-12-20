-- Situação de cada tamanho na fonte com mais de um tamanho.
--
-- my_sizes_json: JSON com rótulo, disponível e estoque de cada tamanho
-- escolhido, na ordem do size_label, da última checagem ok. As colunas
-- available e stock continuam com o agregado (algum disponível, estoque
-- somado). Nulo na fonte de um tamanho só e antes da primeira checagem
-- depois desta migração.
ALTER TABLE sources ADD COLUMN my_sizes_json TEXT;
