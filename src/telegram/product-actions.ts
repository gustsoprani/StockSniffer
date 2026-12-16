/**
 * O que os comandos e o painel do /lista fazem com um produto: ler o estado,
 * o histórico e checar agora. Quem chama monta a resposta.
 */
import { RESERVATION_MS } from '../config';
import { listActiveAlertTypes } from '../db/alerts';
import { listProducts } from '../db/products';
import { getPriceHistory, listRecentSnapshots } from '../db/snapshots';
import { type SourceWithStore, listSourcesWithStore, postponeSources } from '../db/sources';
import type { AlertType, Product } from '../db/types';
import { type BotContext, errorMessage } from './context';
import type { ProductView, SourceCheck, SourceHistory } from './views';

/** Registros por fonte no histórico. */
const HISTORY_LIMIT = 10;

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

export async function loadHistories(db: D1Database, product: Product): Promise<SourceHistory[]> {
	const sources = await listSourcesWithStore(db, product.id);
	return Promise.all(
		sources.map(async (source) => {
			const [snapshots, lowest] = await Promise.all([listRecentSnapshots(db, source.id, HISTORY_LIMIT), getPriceHistory(db, source.id)]);
			return { source, snapshots, lowest };
		}),
	);
}

/**
 * Checa as fontes ativas do produto agora, uma de cada vez. Os alertas saem
 * como numa checagem do Cron. Fonte de loja fechada fica de fora: a página
 * daria a de bloqueio, e quem cuida da loja fechada é a checagem da home. A de
 * loja que está bloqueando o robô também: visitar antes do fim da espera só
 * insiste no bloqueio.
 */
export async function checkProduct(product: Product, { db, checker, now }: BotContext): Promise<SourceCheck[]> {
	const sources = (await listSourcesWithStore(db, product.id)).filter((s) => s.active);
	const open = sources.filter((s) => s.store.status === 'open' && !storeOnHold(s, now));
	await postponeSources(
		db,
		open.map((s) => s.id),
		now + RESERVATION_MS,
	);
	const checks: SourceCheck[] = [];
	for (const source of sources) {
		checks.push(await checkNow(source, checker, now));
	}
	return checks;
}

/** A loja bloqueou o robô e a espera ainda não acabou. */
function storeOnHold(source: SourceWithStore, now: number): boolean {
	return source.store.blockedUntil !== null && source.store.blockedUntil > now;
}

async function checkNow(source: SourceWithStore, checker: BotContext['checker'], now: number): Promise<SourceCheck> {
	if (source.store.status === 'closed') return { source, skipped: 'store_closed' };
	if (storeOnHold(source, now)) return { source, skipped: 'store_blocked' };
	try {
		return { source, report: await checker.checkOne(source.id, now) };
	} catch (e) {
		return { source, error: errorMessage(e) };
	}
}
