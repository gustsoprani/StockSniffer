import type { CheckReport } from '../check/check-source';
import type { StoreCheckReport } from '../check/check-store';
import { DUE_CANDIDATES_LIMIT, RESERVATION_MS, SOURCES_PER_RUN } from '../config';
import { listDueSources, reserveSources } from '../db/sources';
import { listDueStores, reserveStores } from '../db/stores';
import { errorMessage } from '../lib/error';
import { pickSources } from './select';

export interface RunReport {
	/** Checagens da home. */
	stores: StoreCheckReport[];
	checked: CheckReport[];
	/** Checagens que pararam num erro do robô. Quem conta e marca a próxima é o `check/robot-error.ts`. */
	errors: Array<{ subject: 'source' | 'store'; id: number; message: string }>;
}

/** Como visitar uma fonte ou a home de uma loja. O Checker junta a visita com outra igual que já esteja em andamento. */
export interface Visits {
	source: (sourceId: number) => Promise<CheckReport>;
	store: (storeId: number) => Promise<StoreCheckReport>;
}

/**
 * Uma execução do agendador. Cada loja recebe uma visita: a checagem da home,
 * quando ela está vencida (confirmação pendente ou loja fechada), ou uma fonte.
 * A rodada de reabertura é a exceção. No total são até SOURCES_PER_RUN visitas,
 * as da home primeiro, uma de cada vez. O erro de uma checagem não impede as outras.
 */
export async function runDueChecks(db: D1Database, now: number, visits: Visits): Promise<RunReport> {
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
	const fail = (subject: 'source' | 'store', id: number, e: unknown) => report.errors.push({ subject, id, message: errorMessage(e) });

	for (const id of storeIds) {
		try {
			report.stores.push(await visits.store(id));
		} catch (e) {
			fail('store', id, e);
		}
	}
	for (const { id } of picked) {
		if (!reserved.has(id)) continue;
		try {
			report.checked.push(await visits.source(id));
		} catch (e) {
			fail('source', id, e);
		}
	}
	return report;
}
