import { lostAlertAfter, pendingAfterFailure } from '../alerts/rules';
import {
	type AlertReport,
	previousState,
	resendStoreReopenedAlert,
	sendSourceAlerts,
	sendSourceFailingAlert,
	sendStoreClosedAlert,
} from '../alerts/send';
import { applyAlertChanges } from '../db/alerts';
import { insertSnapshot, getLatestSnapshot } from '../db/snapshots';
import { getSource, saveCheckFailure, saveCheckOkKeepingState, saveCheckSuccess } from '../db/sources';
import { closeStore, getStore, requestClosureCheck } from '../db/stores';
import type { HeldAlert, LastError, Outcome, Snapshot, Source, SourceState, Store } from '../db/types';
import { JUMP_CONFIRM_MAX_MS, SUSPECT_ACCEPT_AT } from '../config';
import { sameSizeLabel, splitSizeLabel } from '../lib/size-label';
import { jumpRecheckAt, nextCheckAt, nextStoreCheckAt, notifyRetryAt } from '../scheduler/next-check';
import { getAdapter } from '../stores/registry';
import type { ProductSnapshot, StoreAdapter } from '../stores/types';
import { type ClassifiedFailure, type PageFailureOutcome, showsStoreOpen } from './classify';
import { checkCurrency, currencyFailure } from './currency';
import { type CheckDeps, loggedHeaders, resolveDeps, stalePageAt } from './deps';
import { findPhoto } from './photo';
import { readProduct } from './read-product';
import { type SuspectReading, type ValueJump, jumpValue, suspectReading, valueJump } from './reading-checks';
import { recordSourceError } from './robot-error';
import { availableSizeLabels, missingSizeLabels, mySizeReadings, shouldRecordSnapshot, toSourceState } from './source-state';
import { type StoreBlock, holdStore, recordStoreRead } from './store-block';

export type { CheckDeps };

export interface CheckReport {
	sourceId: number;
	outcome: Outcome;
	/** Só quando o resultado é ok. */
	title?: string;
	state?: SourceState;
	/** Quando o resultado não é ok. */
	error?: LastError;
	snapshotRecorded: boolean;
	nextCheckAt: number;
	/** Esta checagem fechou a loja (o `detectClosed` do módulo reconheceu a página de bloqueio). */
	storeClosed?: boolean;
	/** Alertas mandados, ou que tentaram sair, nesta checagem. */
	alerts?: AlertReport;
	/** Só quando o alerta não saiu: tentativas seguidas, já contando esta. */
	notifyAttempts?: number;
	/** Um aviso que não saiu perdeu o motivo nesta checagem. Fica guardado até a conferência diária contar. */
	lostAlert?: HeldAlert;
	/** O aviso de que a loja reabriu, quando ele não saiu na hora e foi tentado de novo aqui. */
	storeAlerts?: { storeId: number; alerts: AlertReport };
	/** Meus tamanhos que não aparecem na página, quando falta algum. */
	missingSizes?: string[];
	/** Headers de cache e de CDN da resposta da loja (`LOGGED_HEADERS`), para o log. */
	headers?: Record<string, string>;
	/** Salto de valor na leitura. Sem confirmação, ela não valeu e a segunda vem em 2 a 3 min. */
	jump?: { type: ValueJump; confirmed: boolean };
	/** A leitura não batia com a anterior, se repetiu e virou a base. */
	newBaseline?: boolean;
	/** A loja bloqueou o robô: a loja inteira fica em espera. */
	storeBlock?: StoreBlock;
	/** A loja respondeu sem bloquear e saiu da espera. */
	storeReleased?: boolean;
}

/**
 * Checa uma fonte: busca a página, classifica e grava o resultado e a próxima
 * checagem na fonte e no histórico. Com `store_closed`, mexe também na loja:
 * fecha direto quando o módulo reconheceu a página de bloqueio; senão, marca a
 * confirmação pela home. Com `deps.notify`, manda os alertas (`alerts/rules.ts`).
 * Uma leitura ok ainda passa pelas conferências do `reading-checks.ts`. Um erro
 * do próprio robô conta como falha da fonte (`robot-error.ts`) e sobe.
 */
export async function checkSource(db: D1Database, sourceId: number, now: number, deps: Partial<CheckDeps> = {}): Promise<CheckReport> {
	const resolved = resolveDeps(deps);
	const source = await getSource(db, sourceId);
	if (!source) throw new Error(`fonte ${sourceId} não existe`);
	const store = await getStore(db, source.storeId);
	if (!store) throw new Error(`loja ${source.storeId} da fonte ${sourceId} não existe`);
	try {
		return await runCheck(db, { source, store, deps: resolved, now });
	} catch (e) {
		await recordSourceError(db, { source, store }, e, resolved, now);
		throw e;
	}
}

interface CheckContext {
	source: Source;
	store: Store;
	adapter: StoreAdapter;
	deps: CheckDeps;
	/** A hora da página, se a loja entregou uma cópia antiga. */
	pageAt: number | null;
	now: number;
}

async function runCheck(db: D1Database, visit: Omit<CheckContext, 'adapter' | 'pageAt'>): Promise<CheckReport> {
	const { source, store, deps, now } = visit;
	const adapter = getAdapter(store.adapterId);
	if (!adapter) throw new Error(`módulo de loja "${store.adapterId}" não registrado`);
	// Os headers da resposta da loja, guardados no caminho: vão para o log e dizem a idade da página.
	const seen: { headers?: Headers } = {};
	const result = await readProduct(source.url, adapter, async (url) => {
		const page = await deps.fetcher(url);
		seen.headers = page.headers;
		return page;
	});
	const headers = seen.headers && loggedHeaders(seen.headers);
	const ctx: CheckContext = { ...visit, adapter, pageAt: seen.headers ? stalePageAt(seen.headers, now) : null };

	if (result.outcome === 'blocked') return { ...(await saveBlocked(db, ctx, result)), ...(headers && { headers }) };
	// Qualquer outra resposta mostra que a loja atende o robô. O erro de rede não diz nada sobre isso.
	const released = result.outcome !== 'network_error' && (await recordStoreRead(db, store, now));
	const report =
		result.outcome === 'ok'
			? await checkReading(db, ctx, result.snapshot)
			: await saveFailure(db, ctx, { ...result, outcome: result.outcome });
	const reopened = deps.notify && showsStoreOpen(result.outcome) ? await resendStoreReopenedAlert(db, store, deps.notify, now) : undefined;
	return {
		...report,
		...(released && { storeReleased: true }),
		...(reopened && { storeAlerts: { storeId: store.id, alerts: reopened } }),
		...(headers && { headers }),
	};
}

/** Leitura ok: passa pelas conferências do `reading-checks.ts` antes de valer. */
async function checkReading(db: D1Database, ctx: CheckContext, snapshot: ProductSnapshot): Promise<CheckReport> {
	const { source } = ctx;
	const latest = await getLatestSnapshot(db, source.id);
	const suspect = latest ? suspectReading(latest.sizes, snapshot.sizes) : null;
	if (suspect === null) return saveReading(db, ctx, snapshot, latest);
	// Leitura que não bate com a anterior: sem alerta e sem estado novo, até ela se repetir. Com ids novos, basta a segunda
	// mostrar os mesmos, mesmo que uma falha de rede ou um bloqueio tenha ficado entre as duas.
	const suspectCount = source.suspectCount + 1;
	const repeated = suspect.variantIds !== undefined && source.suspectVariantIds === suspect.variantIds;
	if (!repeated && suspectCount < SUSPECT_ACCEPT_AT) return saveSuspect(db, ctx, snapshot.title, suspect, suspectCount);
	return saveReading(db, ctx, snapshot, latest, { suspect, suspectCount });
}

/**
 * Guarda a leitura suspeita. Ela não conta como falha e zera as que havia,
 * porque a página abriu. Com ids novos, a segunda leitura vem em 2 a 3 min: pode
 * ser uma reposição curta. Página que troca de id a cada leitura não ganha visita
 * a mais e, como a grade sem tamanho em comum, espera SUSPECT_ACCEPT_AT.
 */
async function saveSuspect(
	db: D1Database,
	{ source, deps: { random }, now }: CheckContext,
	title: string,
	{ reason, variantIds }: SuspectReading,
	count: number,
): Promise<CheckReport> {
	const outcome = 'suspect';
	const error = { message: reason, title };
	const next =
		variantIds !== undefined && count === 1 ? jumpRecheckAt(now, random) : nextCheckAt({ outcome, failCount: count }, now, random);
	const suspect = { count, variantIds: variantIds ?? null };
	await saveCheckFailure(db, source.id, { outcome, error, failCount: 0, nextCheckAt: next, suspect }, now);
	return { sourceId: source.id, outcome, error, snapshotRecorded: false, nextCheckAt: next };
}

/**
 * O salto vale quando uma leitura mostra o mesmo que a anterior. Depois de
 * JUMP_CONFIRM_MAX_MS sem duas iguais, vale a de agora, para a fonte não ficar
 * presa ao estado antigo.
 */
function jumpConfirmed(source: Source, seen: string | null, now: number): boolean {
	if (source.jumpSeenAt === null) return false;
	return source.jumpSeenValue === seen || jumpExpired(source, now);
}

function jumpExpired({ jumpSeenAt }: Pick<Source, 'jumpSeenAt'>, now: number): boolean {
	return jumpSeenAt !== null && now - jumpSeenAt >= JUMP_CONFIRM_MAX_MS;
}

/** A leitura que virou a base depois de leituras suspeitas seguidas: o que não batia e quantas foram. */
interface AcceptedReading {
	suspect: SuspectReading;
	suspectCount: number;
}

async function saveReading(
	db: D1Database,
	ctx: CheckContext,
	snapshot: ProductSnapshot,
	latest: Snapshot | null,
	baseline?: AcceptedReading,
): Promise<CheckReport> {
	const { source, store, adapter, deps, pageAt, now } = ctx;
	const { random, notify } = deps;
	const sourceId = source.id;
	const state = toSourceState(snapshot, source.sizeLabel);
	const next = nextCheckAt({ outcome: 'ok', state }, now, random, adapter.soldOutIntervalMs, adapter.checkIntervalMs);
	const missing = missingSizeLabels(snapshot.sizes, source.sizeLabel);
	const report: Omit<CheckReport, 'snapshotRecorded'> = {
		sourceId,
		outcome: 'ok',
		title: snapshot.title,
		state,
		nextCheckAt: next,
		...(missing.length > 0 && { missingSizes: missing }),
		...(baseline && { newBaseline: true }),
	};

	// A leitura que virou a base já se repetiu, e o preço dela não se compara com o anterior.
	const jumpType = baseline ? null : valueJump(previousState(source), state, snapshot.sizes);
	const jumpSeen = jumpType && jumpValue(jumpType, state);
	const holdJump = async (type: ValueJump): Promise<CheckReport> => {
		// Salto de valor: só vale se a segunda leitura, daqui a 2 ou 3 min, mostrar o mesmo. A que mostra outro salto
		// passa a ser a que espera, no intervalo normal: página que muda a cada leitura não ganha visita a mais.
		const recheckAt = source.jumpSeenAt === null ? jumpRecheckAt(now, random) : next;
		const { notifyAttempts, pendingAlert, sizeMissingSince } = source;
		const keep = { notifyAttempts, pendingAlert, sizeMissingSince, suspectCount: 0, pageAt };
		const waiting = { jumpSeenAt: source.jumpSeenAt ?? now, jumpSeenValue: jumpSeen };
		await saveCheckOkKeepingState(db, sourceId, { ...keep, ...waiting, nextCheckAt: recheckAt }, now);
		return { ...report, nextCheckAt: recheckAt, snapshotRecorded: false, jump: { type, confirmed: false } };
	};
	if (jumpType && !jumpConfirmed(source, jumpSeen, now)) return holdJump(jumpType);
	let currencyUnverified = false;
	if (jumpType === 'price_drop' || jumpType === 'price_rise') {
		// O salto se repetiu: antes de valer, confere se não foi a loja que trocou a moeda.
		const { foreign, verified } = await checkCurrency(source.url, adapter, deps.fetcher);
		if (foreign !== null) return saveFailure(db, ctx, { outcome: 'module_broken', error: currencyFailure(foreign).error });
		// Sem a página, o salto espera como se não tivesse se repetido, até o mesmo prazo.
		if (!verified && !jumpExpired(source, now)) return holdJump(jumpType);
		currencyUnverified = !verified;
	}
	const jump = jumpType ? { jump: { type: jumpType, confirmed: true } } : {};

	const previousAvailable = latest && state.availableSizes ? availableSizeLabels(latest.sizes, source.sizeLabel) : null;
	const sizeMissingSince = missing.length > 0 ? (source.sizeMissingSince ?? now) : null;
	const watched = splitSizeLabel(source.sizeLabel);
	const sizes = {
		missing,
		since: sizeMissingSince ?? now,
		// Os botões do aviso: os tamanhos da página que a fonte ainda não vigia.
		onPage: snapshot.sizes.filter((s) => !watched.some((label) => sameSizeLabel(s.label, label))).map((s) => s.label),
	};
	const photo = snapshot.imageUrl === undefined ? undefined : await findPhoto(snapshot.imageUrl, adapter, deps.photoExists, source);
	const page = {
		imageUrl: photo?.url,
		pageAt,
		previousAvailableSizes: previousAvailable,
		sizes,
		currencyUnverified,
		...(baseline && { newBaseline: { kind: baseline.suspect.kind, reason: baseline.suspect.reason } }),
	};
	const alerts = notify && (await sendSourceAlerts(db, source, store, state, notify, page, now));
	const alertTypes = alerts?.report?.types ?? [];
	const lostAlert = lostAlertAfter(source, alertTypes);
	const lost = lostAlert ? { lostAlert } : {};
	if (alerts && alerts.report?.error) {
		// O alerta não saiu: sem snapshot e sem estado novo, a próxima checagem enxerga a mesma mudança e tenta de
		// novo, e vem logo, para o aviso não chegar horas depois (ou nunca, se a peça esgotar de novo antes). A leitura
		// nova e o salto já confirmados continuam valendo nela, sem esperar outra vez.
		const notifyAttempts = source.notifyAttempts + 1;
		const retryAt = notifyRetryAt(notifyAttempts, next, now, random, alerts.report.retryAfterMs);
		await saveCheckOkKeepingState(
			db,
			sourceId,
			{
				nextCheckAt: retryAt,
				notifyAttempts,
				pendingAlert: pendingAfterFailure(source.pendingAlert, alertTypes, now),
				...lost,
				sizeMissingSince,
				suspectCount: baseline?.suspectCount ?? 0,
				jumpSeenAt: jumpType ? source.jumpSeenAt : null,
				jumpSeenValue: jumpSeen,
				pageAt,
			},
			now,
		);
		return { ...report, ...jump, ...lost, nextCheckAt: retryAt, snapshotRecorded: false, alerts: alerts.report, notifyAttempts };
	}
	// A leitura nova sempre vira snapshot: é com a grade dele que as próximas leituras se comparam.
	const previousSizes = !baseline && latest && state.sizes ? mySizeReadings(latest.sizes, source.sizeLabel) : null;
	const record = baseline !== undefined || shouldRecordSnapshot(latest, state, now, previousSizes);
	if (record) await insertSnapshot(db, { sourceId, checkedAt: now, ...state, sizes: snapshot.sizes });
	// Sem quem avisar (rota /dev), a âncora fica como estava.
	await saveCheckSuccess(db, sourceId, { state, nextCheckAt: next, photo, pageAt, sizeMissingSince, anchor: alerts?.anchor, ...lost }, now);
	if (alerts) await applyAlertChanges(db, { subjectType: 'source', subjectId: sourceId }, alerts.changes, now);
	return { ...report, ...jump, ...lost, snapshotRecorded: record, ...(alerts?.report && { alerts: alerts.report }) };
}

/**
 * A loja bloqueou o robô. O bloqueio é da loja, não da página: ela inteira fica
 * em espera, e a fonte grava o resultado sem somar falha e volta quando a espera
 * acabar. Não sai aviso daqui: o bloqueio vai e volta ao longo do dia. Quem avisa
 * é o `sendLongBlockedAlerts`, quando a loja passa horas sem nenhuma leitura.
 */
async function saveBlocked(
	db: D1Database,
	{ source, store, adapter, deps, now }: CheckContext,
	failure: ClassifiedFailure,
): Promise<CheckReport> {
	const block = await holdStore(db, store, adapter, failure.retryAfter, deps.random, now);
	await saveCheckFailure(
		db,
		source.id,
		{ outcome: 'blocked', error: failure.error, failCount: source.failCount, nextCheckAt: block.until },
		now,
	);
	return {
		sourceId: source.id,
		outcome: 'blocked',
		error: failure.error,
		snapshotRecorded: false,
		nextCheckAt: block.until,
		storeBlock: block,
	};
}

/** Uma falha da página. O bloqueio tem caminho próprio. */
type Failure = Omit<ClassifiedFailure, 'outcome'> & { outcome: Exclude<PageFailureOutcome, 'blocked'> };

/** A última checagem pediu uma segunda leitura para 2 a 3 min depois: ela viu ids novos ou um salto pela primeira vez. */
function awaitsSecondReading({ lastOutcome, lastCheckedAt, suspectCount, suspectVariantIds, jumpSeenAt }: Source): boolean {
	if (lastOutcome === 'suspect') return suspectCount === 1 && suspectVariantIds !== null;
	return lastOutcome === 'ok' && jumpSeenAt !== null && jumpSeenAt === lastCheckedAt;
}

async function saveFailure(db: D1Database, { source, store, deps, now }: CheckContext, failure: Failure): Promise<CheckReport> {
	const { random, notify } = deps;
	const sourceId = source.id;
	const storeClosed = failure.outcome === 'store_closed';
	const failCount = storeClosed ? source.failCount : source.failCount + 1;
	// A rede falhou bem na segunda leitura: ela volta no mesmo prazo, uma vez, porque a reposição que pediu a leitura pode ser curta.
	const next =
		failure.outcome === 'network_error' && awaitsSecondReading(source)
			? jumpRecheckAt(now, random)
			: nextCheckAt({ outcome: failure.outcome, failCount }, now, random);
	await saveCheckFailure(db, sourceId, { outcome: failure.outcome, error: failure.error, failCount, nextCheckAt: next }, now);
	const report: CheckReport = { sourceId, outcome: failure.outcome, error: failure.error, snapshotRecorded: false, nextCheckAt: next };
	if (failure.outcome !== 'store_closed') {
		const failing = { outcome: failure.outcome, error: failure.error, failCount };
		const alerts = notify && (await sendSourceFailingAlert(db, source, store, failing, notify, now));
		return alerts ? { ...report, alerts } : report;
	}

	if (!failure.storeClosedConfirmed) {
		await requestClosureCheck(db, store.id, now);
		return report;
	}
	const closure = { closedUrl: failure.error.finalUrl ?? source.url, nextCheckAt: nextStoreCheckAt(now, random) };
	const closed = await closeStore(db, store.id, closure, now);
	const alerts =
		closed && notify ? await sendStoreClosedAlert(db, store, { closedUrl: closure.closedUrl, since: now }, notify, now) : undefined;
	return { ...report, storeClosed: closed, ...(alerts && { alerts }) };
}
