/**
 * Decide e manda os alertas de uma checagem. A mensagem sai antes de qualquer
 * gravação: se o Telegram falhar, nada é dado como avisado e a próxima
 * checagem tenta de novo.
 */
import { BLOCKED_FAILING_ALERT_AT, SOURCE_FAILING_ALERT_AT } from '../config';
import { type AlertChanges, clearAlert, listActiveAlertTypes, openAlert } from '../db/alerts';
import { getProduct } from '../db/products';
import { getPriceHistory } from '../db/snapshots';
import { countWatchedSources } from '../db/sources';
import type { AlertType, LastError, PriceAnchor, Product, Source, SourceState, Store } from '../db/types';
import { type Notifier, TelegramError, type TelegramMessage } from '../telegram/client';
import {
	type SourceFailureOutcome,
	sourceAlertMessage,
	sourceFailingMessage,
	storeBlockedMessage,
	storeClosedMessage,
	storeReopenedMessage,
} from './messages';
import { type MissingSizes, planSourceAlerts } from './rules';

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
		const report: AlertReport = { types, error: e instanceof Error ? e.message : String(e) };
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
	/** Fonte com vários tamanhos: os que estavam disponíveis no último snapshot. */
	previousAvailableSizes?: readonly string[] | null;
	/** Meus tamanhos fora da página. */
	sizes?: MissingSizes;
	/** A leitura virou a base depois de leituras suspeitas seguidas, com o motivo. Ela não é comparada com o estado anterior. */
	newBaseline?: string;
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
		getPriceHistory(db, source.id),
		listActiveAlertTypes(db, 'source', source.id),
	]);
	const plan = planSourceAlerts({
		previous: page.newBaseline === undefined ? previousState(source) : null,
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
	const message = sourceAlertMessage({ product, store, source }, state, plan.notify, page.imageUrl);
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

/**
 * Loja que bloqueou o robô em BLOCKED_FAILING_ALERT_AT tentativas seguidas, sem
 * alerta ativo. Se a mensagem não sair, a próxima tentativa bloqueada manda de
 * novo. O alerta encerra quando a loja responde sem bloquear.
 */
export async function sendStoreBlockedAlert(
	db: D1Database,
	store: Pick<Store, 'id' | 'name' | 'domain' | 'lastReadAt' | 'status' | 'statusSince'>,
	block: { streak: number; until: number; error: LastError },
	notify: Notifier,
	now: number,
): Promise<AlertReport | undefined> {
	if (block.streak < BLOCKED_FAILING_ALERT_AT) return undefined;
	if ((await listActiveAlertTypes(db, 'store', store.id)).has('store_blocked')) return undefined;
	const waiting = await countWatchedSources(db, store.id);
	const closedSince = store.status === 'closed' ? store.statusSince : null;
	const message = storeBlockedMessage(store, { ...block, waiting, lastReadAt: store.lastReadAt, closedSince });
	const report = await deliver(notify, message, ['store_blocked']);
	if (!report.error) await openAlert(db, { subjectType: 'store', subjectId: store.id, type: 'store_blocked' }, block.error.message, now);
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
 * A loja reabriu: encerra o alerta de loja fechada e avisa. É o único alerta
 * que se perde se o Telegram falhar; as fontes, checadas logo em seguida,
 * mandam os delas normalmente.
 */
export async function sendStoreReopenedAlert(
	db: D1Database,
	store: Pick<Store, 'id' | 'name' | 'domain'>,
	closedSince: number,
	notify: Notifier,
	now: number,
): Promise<AlertReport> {
	await clearAlert(db, { subjectType: 'store', subjectId: store.id, type: 'store_closed' }, now);
	return deliver(notify, storeReopenedMessage(store, now - closedSince), ['store_reopened']);
}
