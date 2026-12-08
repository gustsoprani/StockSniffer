import { type AlertReport, sendStoreClosedAlert, sendStoreReopenedAlert } from '../alerts/send';
import { listClosedSuspects, markSuspectsUnknown } from '../db/sources';
import { closeStore, confirmStoreOpen, getStore, rescheduleStoreCheck, reopenStore } from '../db/stores';
import { nextCheckAt, nextStoreCheckAt } from '../scheduler/next-check';
import { getAdapter } from '../stores/registry';
import { type CheckDeps, fetchResult, resolveDeps } from './deps';
import { decideHome, homeUrl } from './home';

/**
 * O que a checagem da home mudou na loja:
 * - `closed`: estava aberta e fechou;
 * - `reopened`: estava fechada e reabriu;
 * - `suspicion_cleared`: estava aberta com fontes em `store_closed`, e elas viraram `unknown_page`;
 * - `none`: nada mudou.
 */
export type StoreChange = 'closed' | 'reopened' | 'suspicion_cleared' | 'none';

export interface StoreCheckReport {
	storeId: number;
	verdict: 'open' | 'closed' | 'unknown';
	/** Por que a home foi dada como fechada, ou por que não deu para avaliar. */
	reason?: string;
	/** Links internos da home, quando ela pareceu aberta. */
	linkCount?: number;
	change: StoreChange;
	/** Próxima checagem da home; null com a loja aberta e sem suspeita. */
	nextCheckAt: number | null;
	/** Alerta de loja fechada ou reaberta mandado, ou que tentou sair. */
	alerts?: AlertReport;
}

/**
 * Checa a home de uma loja e aplica o resultado (seção 7.4): fecha, reabre,
 * confirma aberta ou só reagenda. Com `deps.notify`, avisa quando a loja fecha
 * e quando reabre.
 */
export async function checkStore(db: D1Database, storeId: number, now: number, deps: Partial<CheckDeps> = {}): Promise<StoreCheckReport> {
	const { fetcher, random, notify } = resolveDeps(deps);
	const store = await getStore(db, storeId);
	if (!store) throw new Error(`loja ${storeId} não existe`);
	const adapter = getAdapter(store.adapterId);
	if (!adapter) throw new Error(`módulo de loja "${store.adapterId}" não registrado`);

	const home = decideHome(await fetchResult(fetcher, homeUrl(store.domain)), store, adapter);

	if (home.verdict === 'unknown') {
		const next = nextStoreCheckAt(now, random);
		await rescheduleStoreCheck(db, storeId, next, now);
		return { storeId, verdict: 'unknown', reason: home.reason, change: 'none', nextCheckAt: next };
	}

	if (home.verdict === 'closed') {
		const next = nextStoreCheckAt(now, random);
		const closed = store.status === 'open' && (await closeStore(db, storeId, { closedUrl: home.finalUrl, nextCheckAt: next }, now));
		if (!closed) await rescheduleStoreCheck(db, storeId, next, now);
		const report = { storeId, verdict: 'closed', reason: home.reason, change: closed ? 'closed' : 'none', nextCheckAt: next } as const;
		if (!notify || (!closed && store.status !== 'closed')) return report;
		// Com a loja já fechada, só manda se o alerta ainda não saiu (o envio anterior falhou).
		const closure = closed
			? { closedUrl: home.finalUrl, since: now }
			: { closedUrl: store.closedUrl ?? home.finalUrl, since: store.statusSince };
		const alerts = await sendStoreClosedAlert(db, store, closure, notify, now);
		return alerts ? { ...report, alerts } : report;
	}

	const opened = { storeId, verdict: 'open', linkCount: home.home.linkCount, nextCheckAt: null } as const;
	if (store.status === 'closed') {
		const reopened = await reopenStore(db, storeId, home.home, now);
		if (!reopened) return { ...opened, change: 'none' };
		const alerts = notify && (await sendStoreReopenedAlert(db, store, store.statusSince, notify, now));
		return { ...opened, change: 'reopened', ...(alerts && { alerts }) };
	}

	await confirmStoreOpen(db, storeId, home.home, now);
	const suspects = await listClosedSuspects(db, storeId);
	await markSuspectsUnknown(
		db,
		suspects.map(({ id, failCount }) => {
			const fails = failCount + 1;
			return { id, failCount: fails, nextCheckAt: nextCheckAt({ outcome: 'unknown_page', failCount: fails }, now, random) };
		}),
	);
	return { ...opened, change: suspects.length > 0 ? 'suspicion_cleared' : 'none' };
}
