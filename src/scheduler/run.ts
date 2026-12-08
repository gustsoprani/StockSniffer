import { type CheckDeps, type CheckReport, checkSource } from '../check/check-source';
import { type StoreCheckReport, checkStore } from '../check/check-store';
import { DUE_CANDIDATES_LIMIT, RESERVATION_MS, SOURCES_PER_RUN } from '../config';
import { listDueSources, reserveSources } from '../db/sources';
import { listDueStores, reserveStores } from '../db/stores';
import { pickSources } from './select';

export interface RunReport {
	/** Checagens da home. */
	stores: StoreCheckReport[];
	checked: CheckReport[];
	/** Checagens que lançaram erro (bug). A fonte ou loja continua reservada e volta à fila depois de RESERVATION_MS. */
	errors: Array<{ subject: 'source' | 'store'; id: number; message: string }>;
}

/**
 * Uma execução do agendador. Cada loja recebe uma visita: a checagem da home,
 * quando ela está vencida (confirmação pendente ou loja fechada), ou uma fonte.
 * A rodada de reabertura é a exceção. No total são até SOURCES_PER_RUN visitas,
 * as da home primeiro, uma de cada vez. O erro de uma checagem não impede as outras.
 */
export async function runDueChecks(db: D1Database, now: number, deps: Partial<CheckDeps> = {}): Promise<RunReport> {
	const until = now + RESERVATION_MS;
	const dueStores = await listDueStores(db, now, SOURCES_PER_RUN);
	const reservedStores = new Set(await reserveStores(db, dueStores, now, until));
	const storeIds = dueStores.filter((id) => reservedStores.has(id));

	// Loja com home vencida fica de fora mesmo se outra execução a reservou.
	const picked = pickSources(await listDueSources(db, now, DUE_CANDIDATES_LIMIT), SOURCES_PER_RUN - storeIds.length, new Set(dueStores));
	const reserved = new Set(
		await reserveSources(
			db,
			picked.map((s) => s.id),
			now,
			until,
		),
	);

	const report: RunReport = { stores: [], checked: [], errors: [] };
	const fail = (subject: 'source' | 'store', id: number, e: unknown) =>
		report.errors.push({ subject, id, message: e instanceof Error ? e.message : String(e) });

	for (const id of storeIds) {
		try {
			report.stores.push(await checkStore(db, id, now, deps));
		} catch (e) {
			fail('store', id, e);
		}
	}
	for (const { id } of picked) {
		if (!reserved.has(id)) continue;
		try {
			report.checked.push(await checkSource(db, id, now, deps));
		} catch (e) {
			fail('source', id, e);
		}
	}
	return report;
}
