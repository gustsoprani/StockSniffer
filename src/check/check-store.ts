import { type AlertReport, sendSourceFailingAlert, sendStoreClosedAlert, sendStoreReopenedAlert } from '../alerts/send';
import { listWatchedSources, markSuspectsUnknown } from '../db/sources';
import { clearStoreErrors, closeStore, confirmStoreOpen, getStore, rescheduleStoreCheck, reopenStore } from '../db/stores';
import type { HomeReference, Outcome, Source, Store } from '../db/types';
import { nextCheckAt, nextStoreCheckAt, retryAfterMs, storeBlockedUntil } from '../scheduler/next-check';
import { getAdapter } from '../stores/registry';
import { showsStoreOpen } from './classify';
import { type CheckDeps, fetchResult, resolveDeps } from './deps';
import { type HomeVerdict, decideHome, homeUrl } from './home';
import { readProduct } from './read-product';
import { recordStoreError } from './robot-error';
import { type StoreBlock, holdStore, recordStoreRead } from './store-block';

/**
 * O que a visita mudou na loja:
 * - `closed`: estava aberta e fechou;
 * - `reopened`: estava fechada e reabriu;
 * - `suspicion_cleared`: estava aberta com fontes em `store_closed`, e elas viraram `unknown_page`;
 * - `none`: nada mudou.
 */
export type StoreChange = 'closed' | 'reopened' | 'suspicion_cleared' | 'none';

export interface StoreCheckReport {
	storeId: number;
	/** O que a home mostrou. */
	verdict: HomeVerdict['verdict'];
	/** Por que a home foi dada como fechada, ou por que não deu para avaliar. */
	reason?: string;
	/** Links internos da home, quando ela pareceu aberta. */
	linkCount?: number;
	/** A peça lida porque a home não mostrou a loja aberta, e o que veio dela. */
	probe?: { sourceId: number; outcome: Outcome };
	change: StoreChange;
	/** Próxima checagem da home; null com a loja aberta e sem suspeita. */
	nextCheckAt: number | null;
	/** Alerta de loja fechada ou reaberta mandado, ou que tentou sair. */
	alerts?: AlertReport;
	/** Links que redirecionam e chegaram às falhas seguidas do alerta: o que saiu, ou tentou sair, de cada um. */
	failingAlerts?: Array<{ sourceId: number; alerts: AlertReport }>;
	/** A home da loja fechada bloqueou o robô: a loja fica em espera. */
	storeBlock?: StoreBlock;
	/** A loja respondeu sem bloquear e saiu da espera. */
	storeReleased?: boolean;
}

/** A parte do relatório que vem das buscas, antes de mexer na loja. */
type Reading = Pick<StoreCheckReport, 'storeId' | 'verdict' | 'reason' | 'linkCount' | 'probe' | 'storeReleased'>;

interface StoreVisit {
	store: Store;
	/** Fontes que levantaram a suspeita, com a loja aberta. */
	suspects: Source[];
	deps: CheckDeps;
	now: number;
}

/**
 * Visita a loja e aplica o resultado: fecha, reabre, confirma aberta ou só
 * reagenda. Quando a home não mostra a loja aberta, lê também uma
 * peça, e a peça lida vale mais que a home. Na loja fechada, home que bloqueia
 * o robô segue a regra de bloqueio da loja (`store-block.ts`); na aberta, só a home
 * é adiada. Com `deps.notify`, avisa quando a loja fecha, quando reabre e quando
 * um link que redireciona junta falhas. Um erro do próprio robô é contado na loja
 * (`robot-error.ts`) e sobe.
 */
export async function checkStore(db: D1Database, storeId: number, now: number, deps: Partial<CheckDeps> = {}): Promise<StoreCheckReport> {
	const resolved = resolveDeps(deps);
	const store = await getStore(db, storeId);
	if (!store) throw new Error(`loja ${storeId} não existe`);
	try {
		const report = await visitStore(db, store, resolved, now);
		if (store.errorStreak > 0) await clearStoreErrors(db, storeId);
		return report;
	} catch (e) {
		await recordStoreError(db, store, e, resolved.random, now);
		throw e;
	}
}

async function visitStore(db: D1Database, store: Store, deps: CheckDeps, now: number): Promise<StoreCheckReport> {
	const storeId = store.id;
	const { fetcher, random } = deps;
	const adapter = getAdapter(store.adapterId);
	if (!adapter) throw new Error(`módulo de loja "${store.adapterId}" não registrado`);

	const sources = await listWatchedSources(db, storeId);
	const suspects = store.status === 'open' ? sources.filter((source) => isSuspect(source, store)) : [];
	const visit: StoreVisit = { store, suspects, deps, now };
	const home = decideHome(await fetchResult(fetcher, homeUrl(store.domain, sources[0]?.url)), store, adapter);

	if (home.verdict === 'open') {
		const released = await recordStoreRead(db, store, now);
		const reading: Reading = { storeId, verdict: 'open', linkCount: home.home.linkCount, ...(released && { storeReleased: true }) };
		return saveOpen(db, visit, reading, home.home);
	}

	const candidate = probeCandidate(home, visit, sources);
	const probe = candidate && { sourceId: candidate.id, outcome: (await readProduct(candidate.url, adapter, fetcher)).outcome };
	const proven = probe !== undefined && showsStoreOpen(probe.outcome);
	const released = (home.verdict === 'closed' || proven) && (await recordStoreRead(db, store, now));
	const reading: Reading = {
		storeId,
		verdict: home.verdict,
		reason: home.reason,
		...(probe && { probe }),
		...(released && { storeReleased: true }),
	};
	// A home que enganou o robô vira a referência, para não enganar de novo.
	if (proven) return saveOpen(db, visit, reading, (home.verdict === 'closed' && home.home) || null);

	if (home.verdict === 'closed' && (store.status === 'closed' || suspects.length > 0 || home.confirmed)) {
		return saveClosed(db, visit, reading, home.finalUrl);
	}
	if (store.status === 'open' && suspects.length === 0) {
		// Visita só para guardar a referência, ou a suspeita já passou: a home sozinha não fecha a loja.
		await confirmStoreOpen(db, storeId, null, now);
		return { ...reading, change: 'none', nextCheckAt: null };
	}

	if (home.verdict === 'blocked' && store.status === 'closed') {
		const block = await holdStore(db, store, adapter, home.retryAfter, random, now);
		await rescheduleStoreCheck(db, storeId, block.until, now);
		return { ...reading, change: 'none', nextCheckAt: block.until, storeBlock: block };
	}
	// Na loja aberta, as páginas das peças podem estar respondendo, e são elas que dizem se a loja bloqueia o robô.
	// Pôr a loja em espera aqui faria a home, que vai antes, gastar a visita no fim de cada espera, e as peças nunca seriam
	// checadas.
	const next =
		home.verdict === 'blocked'
			? storeBlockedUntil(1, now, random, adapter.blockWaitMs, retryAfterMs(home.retryAfter, now))
			: nextStoreCheckAt(now, random);
	await rescheduleStoreCheck(db, storeId, next, now);
	return { ...reading, change: 'none', nextCheckAt: next };
}

/** A suspeita de antes da reabertura não conta: a fonte ainda não foi checada com a loja aberta. */
function isSuspect(source: Source, store: Store): boolean {
	return source.lastOutcome === 'store_closed' && (source.lastCheckedAt === null || source.lastCheckedAt >= store.statusSince);
}

/**
 * A peça que pode mostrar a loja aberta quando a home não mostra. Com a loja
 * fechada, uma sorteada: ela muda a cada visita, então uma peça removida não
 * segura a loja. Com a loja aberta, só antes de fechar, e a que foi lida por
 * último; as suspeitas ficam de fora, porque acabaram de redirecionar.
 */
function probeCandidate(home: HomeVerdict, { store, suspects, deps: { random } }: StoreVisit, sources: Source[]): Source | undefined {
	if (home.verdict === 'closed' && home.confirmed) return undefined;
	if (store.status === 'closed') return sources[Math.floor(random() * sources.length)];
	if (home.verdict !== 'closed' || suspects.length === 0) return undefined;
	const lastRead = (source: Source) => (showsStoreOpen(source.lastOutcome) ? (source.lastCheckedAt ?? 0) : -1);
	return sources.filter((source) => !suspects.includes(source)).sort((a, b) => lastRead(b) - lastRead(a))[0];
}

/** A loja está aberta, pela home ou por uma peça: reabre, ou confirma e resolve as suspeitas. */
async function saveOpen(
	db: D1Database,
	{ store, suspects, deps: { random, notify }, now }: StoreVisit,
	reading: Reading,
	home: HomeReference | null,
): Promise<StoreCheckReport> {
	const opened = { ...reading, nextCheckAt: null };
	if (store.status === 'closed') {
		const reopened = await reopenStore(db, store.id, home, now);
		if (!reopened) return { ...opened, change: 'none' };
		const alerts = notify && (await sendStoreReopenedAlert(db, store, store.statusSince, notify, now));
		return { ...opened, change: 'reopened', ...(alerts && { alerts }) };
	}

	await confirmStoreOpen(db, store.id, home, now);
	const failures = suspects.map((source) => ({ source, failCount: source.failCount + 1 }));
	await markSuspectsUnknown(
		db,
		failures.map(({ source, failCount }) => ({
			id: source.id,
			failCount,
			nextCheckAt: nextCheckAt({ outcome: 'unknown_page', failCount }, now, random),
		})),
	);
	// A falha de um link que redireciona só é contada aqui, então o alerta dela também sai daqui.
	const failingAlerts = [];
	for (const { source, failCount } of notify ? failures : []) {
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

/** A loja está fechada: fecha, ou marca a próxima visita da que já estava, e avisa. */
async function saveClosed(
	db: D1Database,
	{ store, deps: { random, notify }, now }: StoreVisit,
	reading: Reading,
	closedUrl: string,
): Promise<StoreCheckReport> {
	const next = nextStoreCheckAt(now, random);
	const closed = store.status === 'open' && (await closeStore(db, store.id, { closedUrl, nextCheckAt: next }, now));
	if (!closed) await rescheduleStoreCheck(db, store.id, next, now);
	const report: StoreCheckReport = { ...reading, change: closed ? 'closed' : 'none', nextCheckAt: next };
	if (!notify || (!closed && store.status !== 'closed')) return report;
	// Com a loja já fechada, só manda se o alerta ainda não saiu (o envio anterior falhou).
	const closure = closed ? { closedUrl, since: now } : { closedUrl: store.closedUrl ?? closedUrl, since: store.statusSince };
	const alerts = await sendStoreClosedAlert(db, store, closure, notify, now);
	return alerts ? { ...report, alerts } : report;
}
