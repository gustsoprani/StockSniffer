/**
 * Updates do Telegram que o webhook já recebeu. O Telegram reenvia um update
 * quando a resposta do webhook demora ou falha, e a prévia do /add pode levar
 * até 15 s; sem esse registro, o mesmo comando rodaria duas vezes.
 *
 * A tabela guarda os ids, e não só o último: depois de uma semana sem updates,
 * o Telegram sorteia o próximo id, que pode vir menor que o anterior
 * (documentação do tipo Update no Bot API).
 */

/** Registra o update. Devolve false se ele já tinha chegado antes. */
export async function claimUpdate(db: D1Database, updateId: number, now: number): Promise<boolean> {
	const { meta } = await db
		.prepare('INSERT OR IGNORE INTO telegram_updates (update_id, received_at) VALUES (?, ?)')
		.bind(updateId, now)
		.run();
	return meta.changes > 0;
}

/** Apaga os registros recebidos antes de `before`. Devolve quantos saíram. */
export async function pruneUpdates(db: D1Database, before: number): Promise<number> {
	const { meta } = await db.prepare('DELETE FROM telegram_updates WHERE received_at < ?').bind(before).run();
	return meta.changes;
}
