import { type CheckDeps, type CheckReport, checkSource } from '../check/check-source';
import { DUE_CANDIDATES_LIMIT, RESERVATION_MS, SOURCES_PER_RUN } from '../config';
import { listDueSources, reserveSources } from '../db/sources';
import { pickSources } from './select';

export interface RunReport {
	checked: CheckReport[];
	/** Checagens que lançaram erro (bug). A fonte continua reservada e volta à fila depois de RESERVATION_MS. */
	errors: Array<{ sourceId: number; message: string }>;
}

/**
 * Uma execução do agendador: escolhe as fontes vencidas, uma por loja, reserva
 * e checa uma de cada vez. O erro de uma fonte não impede as outras.
 */
export async function runDueChecks(db: D1Database, now: number, deps: Partial<CheckDeps> = {}): Promise<RunReport> {
	const picked = pickSources(await listDueSources(db, now, DUE_CANDIDATES_LIMIT), SOURCES_PER_RUN);
	const reserved = new Set(
		await reserveSources(
			db,
			picked.map((s) => s.id),
			now,
			now + RESERVATION_MS,
		),
	);

	const report: RunReport = { checked: [], errors: [] };
	for (const { id } of picked) {
		if (!reserved.has(id)) continue;
		try {
			report.checked.push(await checkSource(db, id, now, deps));
		} catch (e) {
			report.errors.push({ sourceId: id, message: e instanceof Error ? e.message : String(e) });
		}
	}
	return report;
}
