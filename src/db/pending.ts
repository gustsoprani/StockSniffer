/**
 * Conversa de várias etapas no bot: o que ele está esperando na próxima
 * mensagem de texto. Uma linha por chat, que expira sozinha.
 */

/** O que o bot espera. Novos tipos entram aqui (o `/add` da Etapa 6b, por exemplo). */
export type PendingAction = { kind: 'target_price'; productId: number };

interface PendingRow {
	kind: string;
	payload_json: string;
	expires_at: number;
}

/** Grava o que o bot espera, no lugar do que houver. */
export async function setPendingAction(
	db: D1Database,
	chatId: string,
	action: PendingAction,
	expiresAt: number,
	now: number,
): Promise<void> {
	const { kind, ...payload } = action;
	await db
		.prepare(
			`INSERT INTO pending_actions (chat_id, kind, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT (chat_id) DO UPDATE SET
			   kind = excluded.kind, payload_json = excluded.payload_json, expires_at = excluded.expires_at, created_at = excluded.created_at`,
		)
		.bind(chatId, kind, JSON.stringify(payload), expiresAt, now)
		.run();
}

/** O que o bot espera agora; null se nada, se expirou ou se é de um tipo que esta versão não conhece. */
export async function getPendingAction(db: D1Database, chatId: string, now: number): Promise<PendingAction | null> {
	const row = await db
		.prepare('SELECT kind, payload_json, expires_at FROM pending_actions WHERE chat_id = ?')
		.bind(chatId)
		.first<PendingRow>();
	if (!row || row.expires_at <= now) return null;
	const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
	if (row.kind === 'target_price' && typeof payload.productId === 'number') return { kind: 'target_price', productId: payload.productId };
	return null;
}

/** Esquece o que o bot esperava. Devolve true se havia algo ainda válido. */
export async function clearPendingAction(db: D1Database, chatId: string, now: number): Promise<boolean> {
	const result = await db
		.prepare('DELETE FROM pending_actions WHERE chat_id = ? RETURNING expires_at')
		.bind(chatId)
		.all<{ expires_at: number }>();
	return result.results.some((row) => row.expires_at > now);
}
