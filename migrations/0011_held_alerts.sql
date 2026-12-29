-- Avisos que o Telegram não aceitou, em JSON: {"types":["restock"],"since":1800000000000}.
--
-- pending_alert_json: o aviso que ainda espera uma tentativa nova. `since` é a
-- hora da primeira falha. Nulo quando o último envio deu certo.
-- lost_alert_json: o aviso cujo motivo acabou antes de ele sair (a peça voltou
-- e esgotou de novo, por exemplo). A conferência diária conta e apaga.
ALTER TABLE sources ADD COLUMN pending_alert_json TEXT;
ALTER TABLE sources ADD COLUMN lost_alert_json TEXT;
