/**
 * Decide e manda os alertas de uma checagem. A mensagem sai antes de qualquer
 * gravação: se o Telegram falhar, nada é dado como avisado e a próxima
 * checagem tenta de novo.
 */
import { SOURCE_FAILING_ALERT_AT, STORE_UNREAD_ALERT_MS } from '../config';
import { getPriceHistory } from '../check/price-history';
import { type AlertChanges, clearAlert, getActiveAlert, listActiveAlertTypes, openAlert } from '../db/alerts';
import { getProduct } from '../db/products';
import { listLongBlockedStores } from '../db/stores';
import type { AlertType, LastError, PriceAnchor, Product, Source, SourceState, Store } from '../db/types';
import { errorMessage } from '../lib/error';
import { type Notifier, TelegramError, type TelegramMessage } from '../telegram/client';
import {
	type SourceFailureOutcome,
	sourceAlertMessage,
	sourceFailingMessage,
	storeBlockedMessage,
	storeClosedMessage,
	storeReopenedMessage,
} from './messages';
import { type MissingSizes, type NewBaseline, planSourceAlerts } from './rules';

/** O que uma checagem mandou, ou tentou mandar, para o Telegram. */
export interface AlertReport {
	types: AlertType[];
	/** Só quando a mensagem não saiu. */
	error?: string;
	/** Quanto o Telegram pediu para esperar antes de outro envio, quando ele recusou por limite. */
	retryAfterMs?: number;
}

async function deliver(notify: Notifier, message: TelegramMessage, types: AlertType[]): Promise<AlertReport> {
	try {
		await notify(message);
		return { types };
	} catch (e) {
		const report: AlertReport = { types, error: errorMessage(e) };
		if (e instanceof TelegramError && e.retryAfterMs !== undefined) report.retryAfterMs = e.retryAfterMs;
		return report;
	}
}

async function requireProduct(db: D1Database, source: Source): Promise<Product> {
	const product = await getProduct(db, source.productId);
	if (!product) throw new Error(`produto ${source.productId} da fonte ${source.id} não existe`);
	return product;
}

/** O estado gravado na fonte; null se ela nunca deu ok. */
export function previousState(source: Source): SourceState | null {
	if (source.priceCents === null) return null;
	const { priceCents, pixPriceCents, listPriceCents, stock } = source;
	return { priceCents, pixPriceCents, listPriceCents, available: source.available ?? false, stock };
}

export interface SourceAlertResult {
	/** Mudanças na tabela `alerts`. Quem chama grava junto com a checagem, e só se a mensagem saiu. */
	changes: AlertChanges;
	/** Âncora da queda de preço a gravar com a checagem, também só se a mensagem saiu. */
	anchor: PriceAnchor;
	/** Ausente quando não havia nada a mandar. */
	report?: AlertReport;
}

/** O que a checagem leu da página além do estado da fonte. */
export interface PageReading {
	/** A foto da peça, se a página trouxe. */
	imageUrl?: string;
	/** A hora da página, se a loja entregou uma cópia antiga. */
	pageAt?: number | null;
	/** Fonte com vários tamanhos: os que estavam disponíveis no último snapshot. */
	previousAvailableSizes?: readonly string[] | null;
	/** Meus tamanhos fora da página. */
	sizes?: MissingSizes;
	/** A leitura virou a base depois de leituras suspeitas seguidas. */
	newBaseline?: NewBaseline;
	/** O salto de preço valeu no fim do prazo, sem a página dizer em que moeda está o preço. */
	currencyUnverified?: boolean;
}

/**
 * Alertas de preço, estoque e tamanho sumido de uma checagem ok. `source` é a
 * fonte antes de gravar a checagem.
 */
export async function sendSourceAlerts(
	db: D1Database,
	source: Source,
	store: Store,
	state: SourceState,
	notify: Notifier,
	page: PageReading,
	now: number,
): Promise<SourceAlertResult> {
	const [product, history, active] = await Promise.all([
		requireProduct(db, source),
		getPriceHistory(db, source, now),
		listActiveAlertTypes(db, 'source', source.id),
	]);
	const plan = planSourceAlerts({
		previous: previousState(source),
		current: state,
		targetPriceCents: product.targetPriceCents,
		history,
		anchor: { pixCents: source.anchorPixCents, cardCents: source.anchorCardCents },
		active,
		previousAvailableSizes: page.previousAvailableSizes,
		sizes: page.sizes,
		now,
		newBaseline: page.newBaseline,
	});
	const changes = { open: plan.open, clear: plan.clear };
	if (plan.notify.length === 0) return { changes, anchor: plan.anchor };
	const { imageUrl, currencyUnverified, pageAt } = page;
	const stalePage = pageAt == null ? undefined : { pageAt, now };
	const message = sourceAlertMessage({ product, store, source }, state, plan.notify, { imageUrl, currencyUnverified, stalePage });
	return {
		changes,
		anchor: plan.anchor,
		report: await deliver(
			notify,
			message,
			plan.notify.map((t) => t.type),
		),
	};
}

/**
 * Fonte que chegou a SOURCE_FAILING_ALERT_AT falhas seguidas, sem alerta ativo.
 * O alerta encerra quando ela volta a dar ok.
 */
export async function sendSourceFailingAlert(
	db: D1Database,
	source: Source,
	store: Store,
	failure: { outcome: SourceFailureOutcome; error: LastError; failCount: number },
	notify: Notifier,
	now: number,
): Promise<AlertReport | undefined> {
	if (failure.failCount < SOURCE_FAILING_ALERT_AT) return undefined;
	if ((await listActiveAlertTypes(db, 'source', source.id)).has('source_failing')) return undefined;
	const product = await requireProduct(db, source);
	const report = await deliver(notify, sourceFailingMessage({ product, store, source }, failure), ['source_failing']);
	if (!report.error) await openAlert(db, { subjectType: 'source', subjectId: source.id, type: 'source_failing' }, failure.outcome, now);
	return report;
}

/** Loja fechada sem alerta ativo. Se a mensagem não sair, a próxima checagem da home (15 min) tenta de novo. */
export async function sendStoreClosedAlert(
	db: D1Database,
	store: Pick<Store, 'id' | 'name' | 'domain'>,
	closure: { closedUrl: string; since: number },
	notify: Notifier,
	now: number,
): Promise<AlertReport | undefined> {
	if ((await listActiveAlertTypes(db, 'store', store.id)).has('store_closed')) return undefined;
	const report = await deliver(notify, storeClosedMessage(store, closure), ['store_closed']);
	if (!report.error) await openAlert(db, { subjectType: 'store', subjectId: store.id, type: 'store_closed' }, closure.closedUrl, now);
	return report;
}

/**
 * Lojas que bloqueiam o robô há mais de STORE_UNREAD_ALERT_MS, um aviso por
 * episódio: a primeira resposta da loja encerra o alerta (`recordStoreRead`). O
 * que não sair é tentado de novo na próxima chamada.
 */
export async function sendLongBlockedAlerts(
	db: D1Database,
	notify: Notifier,
	now: number,
): Promise<Array<{ storeId: number; alerts: AlertReport }>> {
	const sent = [];
	for (const store of await listLongBlockedStores(db, now - STORE_UNREAD_ALERT_MS)) {
		const alerts = await deliver(notify, storeBlockedMessage(store), ['store_blocked']);
		if (!alerts.error) await openAlert(db, { subjectType: 'store', subjectId: store.id, type: 'store_blocked' }, null, now);
		sent.push({ storeId: store.id, alerts });
	}
	return sent;
}

/**
 * A loja reabriu: avisa e, se a mensagem saiu, encerra o alerta de loja
 * fechada. Se ela não sair, o alerta ativo de uma loja aberta é o que mostra
 * que o aviso ainda falta (`resendStoreReopenedAlert`).
 */
export async function sendStoreReopenedAlert(
	db: D1Database,
	store: Pick<Store, 'id' | 'name' | 'domain'>,
	closedSince: number,
	notify: Notifier,
	now: number,
): Promise<AlertReport> {
	return deliverReopened(db, store, { closedForMs: now - closedSince, reopenedAt: now }, notify, now);
}

/**
 * O aviso de reabertura que não saiu na hora. Quem tenta de novo é a checagem
 * das peças, que vencem todas na reabertura. Sem aviso faltando, não faz nada.
 */
export async function resendStoreReopenedAlert(
	db: D1Database,
	store: Pick<Store, 'id' | 'name' | 'domain' | 'status' | 'statusSince'>,
	notify: Notifier,
	now: number,
): Promise<AlertReport | undefined> {
	if (store.status !== 'open') return undefined;
	const closed = await getActiveAlert(db, { subjectType: 'store', subjectId: store.id, type: 'store_closed' });
	if (!closed) return undefined;
	// A reabertura já trocou o `statusSince`; a hora do fechamento que sobrou é a do aviso dele.
	const reopenedAt = store.statusSince;
	return deliverReopened(db, store, { closedForMs: reopenedAt - closed.sentAt, reopenedAt, late: true }, notify, now);
}

async function deliverReopened(
	db: D1Database,
	store: Pick<Store, 'id' | 'name' | 'domain'>,
	reopening: Parameters<typeof storeReopenedMessage>[1],
	notify: Notifier,
	now: number,
): Promise<AlertReport> {
	const report = await deliver(notify, storeReopenedMessage(store, reopening), ['store_reopened']);
	if (!report.error) await clearAlert(db, { subjectType: 'store', subjectId: store.id, type: 'store_closed' }, now);
	return report;
}
