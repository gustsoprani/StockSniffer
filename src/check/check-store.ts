import {
	type AlertReport,
	sendSourceFailingAlert,
	sendStoreBlockedAlert,
	sendStoreClosedAlert,
	sendStoreReopenedAlert,
} from '../alerts/send';
import { listClosedSuspects, markSuspectsUnknown } from '../db/sources';
import { closeStore, confirmStoreOpen, getStore, rescheduleStoreCheck, reopenStore } from '../db/stores';
import { nextCheckAt, nextStoreCheckAt, retryAfterMs, storeBlockedUntil } from '../scheduler/next-check';
import { getAdapter } from '../stores/registry';
import { type CheckDeps, fetchResult, resolveDeps } from './deps';
import { decideHome, homeUrl } from './home';
import { type StoreBlock, holdStore, recordStoreRead } from './store-block';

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
	verdict: 'open' | 'closed' | 'unknown' | 'blocked';
	/** Por que a home foi dada como fechada, ou por que não deu para avaliar. */
	reason?: string;
	/** Links internos da home, quando ela pareceu aberta. */
	linkCount?: number;
	change: StoreChange;
	/** Próxima checagem da home; null com a loja aberta e sem suspeita. */
	nextCheckAt: number | null;
	/** Alerta de loja fechada, reaberta ou bloqueando o robô mandado, ou que tentou sair. */
	alerts?: AlertReport;
	/** Links que redirecionam e chegaram às falhas seguidas do alerta: o que saiu, ou tentou sair, de cada um. */
	failingAlerts?: Array<{ sourceId: number; alerts: AlertReport }>;
	/** A home da loja fechada bloqueou o robô: a loja fica em espera. */
	storeBlock?: StoreBlock;
	/** A home respondeu sem bloquear, e a loja saiu da espera. */
	storeReleased?: boolean;
}

/**
 * Checa a home de uma loja e aplica o resultado (seção 7.4): fecha, reabre,
 * confirma aberta ou só reagenda. Na loja fechada, home que bloqueia o robô
 * segue a regra de bloqueio da loja (v2.7); na aberta, só a home é adiada. Com
 * `deps.notify`, avisa quando a loja fecha, quando reabre, quando a home da
 * loja fechada segue bloqueando e quando um link que redireciona junta falhas.
 */
export async function checkStore(db: D1Database, storeId: number, now: number, deps: Partial<CheckDeps> = {}): Promise<StoreCheckReport> {
	const { fetcher, random, notify } = resolveDeps(deps);
	const store = await getStore(db, storeId);
	if (!store) throw new Error(`loja ${storeId} não existe`);
	const adapter = getAdapter(store.adapterId);
	if (!adapter) throw new Error(`módulo de loja "${store.adapterId}" não registrado`);

	const home = decideHome(await fetchResult(fetcher, homeUrl(store.domain)), store, adapter);

	if (home.verdict === 'blocked' && store.status === 'open') {
		// As páginas das peças podem estar respondendo, e são elas que dizem se a loja bloqueia o robô (v2.16). Pôr a loja
		// em espera aqui faria a home, que vai antes, gastar a visita no fim de cada espera, e as peças nunca seriam checadas.
		const next = storeBlockedUntil(1, now, random, adapter.checkIntervalMs, retryAfterMs(home.retryAfter, now));
		await rescheduleStoreCheck(db, storeId, next, now);
		return { storeId, verdict: 'blocked', reason: home.reason, change: 'none', nextCheckAt: next };
	}

	if (home.verdict === 'blocked') {
		const block = await holdStore(db, store, adapter, home.retryAfter, random, now);
		await rescheduleStoreCheck(db, storeId, block.until, now);
		const alerts = notify && (await sendStoreBlockedAlert(db, store, { ...block, error: { message: home.reason } }, notify, now));
		const report = {
			storeId,
			verdict: 'blocked',
			reason: home.reason,
			change: 'none',
			nextCheckAt: block.until,
			storeBlock: block,
		} as const;
		return alerts ? { ...report, alerts } : report;
	}

	if (home.verdict === 'unknown') {
		const next = nextStoreCheckAt(now, random);
		await rescheduleStoreCheck(db, storeId, next, now);
		return { storeId, verdict: 'unknown', reason: home.reason, change: 'none', nextCheckAt: next };
	}

	const released = (await recordStoreRead(db, store, now)) ? { storeReleased: true } : {};
	if (home.verdict === 'closed') {
		const next = nextStoreCheckAt(now, random);
		const closed = store.status === 'open' && (await closeStore(db, storeId, { closedUrl: home.finalUrl, nextCheckAt: next }, now));
		if (!closed) await rescheduleStoreCheck(db, storeId, next, now);
		const report = {
			storeId,
			verdict: 'closed',
			reason: home.reason,
			change: closed ? 'closed' : 'none',
			nextCheckAt: next,
			...released,
		} as const;
		if (!notify || (!closed && store.status !== 'closed')) return report;
		// Com a loja já fechada, só manda se o alerta ainda não saiu (o envio anterior falhou).
		const closure = closed
			? { closedUrl: home.finalUrl, since: now }
			: { closedUrl: store.closedUrl ?? home.finalUrl, since: store.statusSince };
		const alerts = await sendStoreClosedAlert(db, store, closure, notify, now);
		return alerts ? { ...report, alerts } : report;
	}

	const opened = { storeId, verdict: 'open', linkCount: home.home.linkCount, nextCheckAt: null, ...released } as const;
	if (store.status === 'closed') {
		const reopened = await reopenStore(db, storeId, home.home, now);
		if (!reopened) return { ...opened, change: 'none' };
		const alerts = notify && (await sendStoreReopenedAlert(db, store, store.statusSince, notify, now));
		return { ...opened, change: 'reopened', ...(alerts && { alerts }) };
	}

	await confirmStoreOpen(db, storeId, home.home, now);
	const suspects = (await listClosedSuspects(db, storeId)).map((source) => ({ source, failCount: source.failCount + 1 }));
	await markSuspectsUnknown(
		db,
		suspects.map(({ source, failCount }) => ({
			id: source.id,
			failCount,
			nextCheckAt: nextCheckAt({ outcome: 'unknown_page', failCount }, now, random),
		})),
	);
	// A falha de um link que redireciona só é contada aqui, então o alerta dela também sai daqui.
	const failingAlerts = [];
	for (const { source, failCount } of notify ? suspects : []) {
		const failure = { outcome: 'unknown_page', error: source.lastError ?? { message: 'o link redirecionou' }, failCount } as const;
		const alerts = await sendSourceFailingAlert(db, source, store, failure, notify!, now);
		if (alerts) failingAlerts.push({ sourceId: source.id, alerts });
	}
	return {
		...opened,
		change: suspects.length > 0 ? 'suspicion_cleared' : 'none',
		...(failingAlerts.length > 0 && { failingAlerts }),
	};
}
