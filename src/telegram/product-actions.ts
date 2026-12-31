/**
 * O que os comandos e o painel do /lista fazem com um produto: ler o estado,
 * o histórico e checar agora. Quem chama monta a resposta.
 */
import { getPriceHistory } from '../check/price-history';
import { RESERVATION_MS } from '../config';
import { listActiveAlertTypes } from '../db/alerts';
import { listProducts } from '../db/products';
import { listRecentSnapshots } from '../db/snapshots';
import { type SourceWithStore, listSourcesWithStore, postponeSources } from '../db/sources';
import type { AlertType, Product } from '../db/types';
import { errorMessage } from '../lib/error';
import type { BotContext } from './context';
import type { ProductView } from './views/common';
import type { SourceCheck, SourceHistory } from './views/product';

/** Registros lidos por fonte para montar os períodos do histórico. Sai pelo menos um por dia, então cobre uns três meses sem mudança. */
export const HISTORY_READ_LIMIT = 100;

/** Todos os produtos com as fontes, na ordem do /lista. */
export async function loadProductViews(db: D1Database): Promise<ProductView[]> {
	const [products, sources] = await Promise.all([listProducts(db), listSourcesWithStore(db)]);
	const byProduct = Map.groupBy(sources, (s) => s.productId);
	return products.map((product) => ({ product, sources: byProduct.get(product.id) ?? [] }));
}

/** O produto com as fontes e os alertas ativos de cada uma, para o /status e o cartão do painel. */
export async function loadStatus(
	db: D1Database,
	product: Product,
): Promise<{ view: ProductView; alerts: Map<number, ReadonlySet<AlertType>> }> {
	const sources = await listSourcesWithStore(db, product.id);
	const alerts = await Promise.all(sources.map(async (s) => [s.id, await listActiveAlertTypes(db, 'source', s.id)] as const));
	return { view: { product, sources }, alerts: new Map(alerts) };
}

export async function loadHistories(db: D1Database, product: Product, now: number): Promise<SourceHistory[]> {
	const sources = await listSourcesWithStore(db, product.id);
	return Promise.all(
		sources.map(async (source) => {
			const [snapshots, lowest] = await Promise.all([
				listRecentSnapshots(db, source.id, HISTORY_READ_LIMIT + 1),
				getPriceHistory(db, source, now),
			]);
			return { source, snapshots: snapshots.slice(0, HISTORY_READ_LIMIT), truncated: snapshots.length > HISTORY_READ_LIMIT, lowest };
		}),
	);
}

/**
 * Checa as fontes ativas do produto agora, uma de cada vez. Os alertas saem
 * como numa checagem do Cron. Fonte de loja fechada fica de fora: a página
 * daria a de bloqueio, e quem cuida da loja fechada é a checagem da home.
 *
 * Loja que está bloqueando o robô é visitada mesmo assim: o pedido é
 * do dono, uma visita por toque, e se a loja responder ela sai da espera na
 * hora. Se a primeira fonte de uma loja for bloqueada, as outras dessa loja
 * ficam de fora neste toque.
 */
export async function checkProduct(product: Product, { db, checker, now }: BotContext): Promise<SourceCheck[]> {
	const sources = (await listSourcesWithStore(db, product.id)).filter((s) => s.active);
	const open = sources.filter((s) => s.store.status === 'open');
	await postponeSources(
		db,
		open.map((s) => s.id),
		now + RESERVATION_MS,
	);
	const checks: SourceCheck[] = [];
	// Lojas que bloquearam neste toque, com o fim da espera.
	const blockedNow = new Map<number, number>();
	for (const source of sources) {
		const check = await checkNow(source, checker, now, blockedNow.get(source.storeId));
		if ('report' in check && check.report.storeBlock) blockedNow.set(source.storeId, check.report.storeBlock.until);
		checks.push(check);
	}
	return checks;
}

async function checkNow(
	source: SourceWithStore,
	checker: BotContext['checker'],
	now: number,
	blockedUntil: number | undefined,
): Promise<SourceCheck> {
	if (source.store.status === 'closed') return { source, skipped: 'store_closed' };
	if (blockedUntil !== undefined) return { source, skipped: 'store_blocked', until: blockedUntil };
	try {
		return { source, report: await checker.checkOne(source.id, now, 'bot') };
	} catch (e) {
		return { source, error: errorMessage(e) };
	}
}
