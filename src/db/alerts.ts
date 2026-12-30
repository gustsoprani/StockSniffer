import { type Alert, type AlertSubjectType, type AlertType, parseAlertType } from './types';

interface AlertRow {
	id: number;
	subject_type: AlertSubjectType;
	subject_id: number;
	value: string | null;
	sent_at: number;
	cleared_at: number | null;
}

function toAlert(row: AlertRow, type: AlertType): Alert {
	return {
		id: row.id,
		subjectType: row.subject_type,
		subjectId: row.subject_id,
		type,
		value: row.value,
		sentAt: row.sent_at,
		clearedAt: row.cleared_at,
	};
}

export interface AlertKey {
	subjectType: AlertSubjectType;
	subjectId: number;
	type: AlertType;
}

/**
 * Registra um alerta como ativo. Devolve false se já existe um alerta ativo
 * com a mesma chave; nesse caso nada é gravado e a mensagem não deve sair.
 */
export async function openAlert(db: D1Database, key: AlertKey, value: string | null, now: number): Promise<boolean> {
	const result = await db
		.prepare(
			`INSERT INTO alerts (subject_type, subject_id, type, value, sent_at)
			 VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT (subject_type, subject_id, type) WHERE cleared_at IS NULL DO NOTHING`,
		)
		.bind(key.subjectType, key.subjectId, key.type, value, now)
		.run();
	return result.meta.changes === 1;
}

/** Encerra o alerta ativo, se houver. Devolve true se encerrou algum. */
export async function clearAlert(db: D1Database, key: AlertKey, now: number): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE alerts SET cleared_at = ?
			 WHERE subject_type = ? AND subject_id = ? AND type = ? AND cleared_at IS NULL`,
		)
		.bind(now, key.subjectType, key.subjectId, key.type)
		.run();
	return result.meta.changes > 0;
}

/** Tipos com alerta ativo para o assunto: os que não podem sair de novo. */
export async function listActiveAlertTypes(db: D1Database, subjectType: AlertSubjectType, subjectId: number): Promise<Set<AlertType>> {
	const { results } = await db
		.prepare('SELECT type FROM alerts WHERE subject_type = ? AND subject_id = ? AND cleared_at IS NULL')
		.bind(subjectType, subjectId)
		.all<{ type: string }>();
	return new Set(results.map((row) => parseAlertType(row.type)).filter((type) => type !== null));
}

/** Desde quando cada fonte tem um alerta deste tipo ativo. */
export async function listActiveSourceAlerts(db: D1Database, type: AlertType): Promise<Map<number, number>> {
	const { results } = await db
		.prepare(`SELECT subject_id, sent_at FROM alerts WHERE subject_type = 'source' AND type = ? AND cleared_at IS NULL`)
		.bind(type)
		.all<{ subject_id: number; sent_at: number }>();
	return new Map(results.map((row) => [row.subject_id, row.sent_at]));
}

/** Alertas a abrir (já enviados, ou registrados em silêncio na primeira checagem) e a encerrar. */
export interface AlertChanges {
	open: Array<{ type: AlertType; value: string | null }>;
	clear: AlertType[];
}

/** Aplica as mudanças de uma vez. Abrir um alerta que já está ativo não faz nada. */
export async function applyAlertChanges(
	db: D1Database,
	subject: { subjectType: AlertSubjectType; subjectId: number },
	changes: AlertChanges,
	now: number,
): Promise<void> {
	const { subjectType, subjectId } = subject;
	const statements = [
		...changes.clear.map((type) =>
			db
				.prepare('UPDATE alerts SET cleared_at = ? WHERE subject_type = ? AND subject_id = ? AND type = ? AND cleared_at IS NULL')
				.bind(now, subjectType, subjectId, type),
		),
		...changes.open.map(({ type, value }) =>
			db
				.prepare(
					`INSERT INTO alerts (subject_type, subject_id, type, value, sent_at)
					 VALUES (?, ?, ?, ?, ?)
					 ON CONFLICT (subject_type, subject_id, type) WHERE cleared_at IS NULL DO NOTHING`,
				)
				.bind(subjectType, subjectId, type, value, now),
		),
	];
	if (statements.length > 0) await db.batch(statements);
}

export async function getActiveAlert(db: D1Database, key: AlertKey): Promise<Alert | null> {
	const row = await db
		.prepare(
			`SELECT * FROM alerts
			 WHERE subject_type = ? AND subject_id = ? AND type = ? AND cleared_at IS NULL`,
		)
		.bind(key.subjectType, key.subjectId, key.type)
		.first<AlertRow>();
	return row ? toAlert(row, key.type) : null;
}
