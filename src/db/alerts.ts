import { type Alert, type AlertSubjectType, type AlertType, parseAlertType } from './types';

interface AlertRow {
	id: number;
	subject_type: AlertSubjectType;
	subject_id: number;
	type: string;
	value: string | null;
	sent_at: number;
	cleared_at: number | null;
}

function toAlert(row: AlertRow): Alert {
	return {
		id: row.id,
		subjectType: row.subject_type,
		subjectId: row.subject_id,
		type: parseAlertType(row.type),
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

export async function getActiveAlert(db: D1Database, key: AlertKey): Promise<Alert | null> {
	const row = await db
		.prepare(
			`SELECT * FROM alerts
			 WHERE subject_type = ? AND subject_id = ? AND type = ? AND cleared_at IS NULL`,
		)
		.bind(key.subjectType, key.subjectId, key.type)
		.first<AlertRow>();
	return row ? toAlert(row) : null;
}
