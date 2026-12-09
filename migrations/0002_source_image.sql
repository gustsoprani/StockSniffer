-- Foto da peça (og:image da página), lida a cada checagem ok. Os comandos do
-- bot mostram a peça com ela. Sobrescrita a cada checagem, sem histórico.
ALTER TABLE sources ADD COLUMN image_url TEXT;
