import { normalizeDomain } from '../lib/domain';
import type { AlertChanges } from './alerts';
import { mySizesJson } from './sources';
import { type Product, type SizeState, type SourceState } from './types';

interface ProductRow {
	id: number;
	name: string;
	desired_size: string;
	target_price_cents: number | null;
	active: number;
	created_at: number;
}

function toProduct(row: ProductRow): Product {
	return {
		id: row.id,
		name: row.name,
		desiredSize: row.desired_size,
		targetPriceCents: row.target_price_cents,
		active: row.active === 1,
		createdAt: row.created_at,
	};
}

export interface NewProduct {
	name: string;
	desiredSize: string;
	targetPriceCents?: number | null;
}

export async function createProduct(db: D1Database, input: NewProduct, now: number): Promise<Product> {
	const row = await db
		.prepare(
			`INSERT INTO products (name, desired_size, target_price_cents, created_at)
			 VALUES (?, ?, ?, ?) RETURNING *`,
		)
		.bind(input.name, input.desiredSize, input.targetPriceCents ?? null, now)
		.first<ProductRow>();
	if (!row) throw new Error('INSERT em products não devolveu linha');
	return toProduct(row);
}

export async function getProduct(db: D1Database, id: number): Promise<Product | null> {
	const row = await db.prepare('SELECT * FROM products WHERE id = ?').bind(id).first<ProductRow>();
	return row ? toProduct(row) : null;
}

export async function listProducts(db: D1Database): Promise<Product[]> {
	const { results } = await db.prepare('SELECT * FROM products ORDER BY id').all<ProductRow>();
	return results.map(toProduct);
}

/**
 * Pausa ou retoma o produto. A seleção do Cron ignora produto pausado. Ao
 * retomar, as fontes ativas vencem na hora e entram na fila do Cron.
 */
export async function setProductActive(db: D1Database, id: number, active: boolean, now: number): Promise<void> {
	const update = db.prepare('UPDATE products SET active = ? WHERE id = ?').bind(active ? 1 : 0, id);
	if (!active) {
		await update.run();
		return;
	}
	await db.batch([
		update,
		db.prepare('UPDATE sources SET next_check_at = MIN(next_check_at, ?) WHERE product_id = ? AND active = 1').bind(now, id),
	]);
}

/** null tira o preço-alvo. A regra do alvo é avaliada de novo a cada checagem, então os alertas não precisam mudar aqui. */
export async function setTargetPrice(db: D1Database, id: number, targetPriceCents: number | null): Promise<void> {
	await db.prepare('UPDATE products SET target_price_cents = ? WHERE id = ?').bind(targetPriceCents, id).run();
}

/**
 * Apaga o produto. Fontes e histórico saem pelo ON DELETE CASCADE; os alertas,
 * que não têm chave estrangeira, saem aqui. Devolve false se o produto não existia.
 */
export async function deleteProduct(db: D1Database, id: number): Promise<boolean> {
	const results = await db.batch([
		db.prepare(`DELETE FROM alerts WHERE subject_type = 'source' AND subject_id IN (SELECT id FROM sources WHERE product_id = ?)`).bind(id),
		db.prepare(`DELETE FROM alerts WHERE subject_type = 'product' AND subject_id = ?`).bind(id),
		db.prepare('DELETE FROM products WHERE id = ?').bind(id),
	]);
	return results[2].meta.changes > 0;
}

/** Produto novo com a fonte e a primeira checagem dela (o /add). */
export interface TrackedProductInput {
	name: string;
	sizeLabel: string;
	targetPriceCents: number | null;
	url: string;
	/** Loja da URL. É criada aberta se ainda não existir. */
	store: { domain: string; adapterId: string; name: string };
	/** A checagem já feita na prévia. */
	check: {
		checkedAt: number;
		state: SourceState;
		sizes: SizeState[];
		imageUrl: string | null;
		nextCheckAt: number;
		alerts: AlertChanges['open'];
	};
}

/**
 * Cadastra loja (se faltar), produto, fonte, snapshot e alertas num batch só.
 * O batch do D1 é uma transação: se um comando falhar (a URL repetida, por
 * exemplo), nada fica gravado e não sobra produto sem fonte. Devolve o id do produto.
 */
export async function createTrackedProduct(db: D1Database, input: TrackedProductInput, now: number): Promise<number> {
	const { store, check } = input;
	const { state } = check;
	const domain = normalizeDomain(store.domain);
	const sourceId = '(SELECT id FROM sources WHERE url = ?)';
	const results = await db.batch([
		db
			.prepare(
				`INSERT INTO stores (domain, adapter_id, name, status_since, last_read_at, next_check_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT (domain) DO UPDATE SET last_read_at = excluded.last_read_at`,
			)
			// A prévia do /add acabou de ler a página: conta como leitura da loja, nova ou não.
			// A loja nova nasce com a home vencida, para guardar a referência enquanto ela está aberta (v2.19).
			.bind(domain, store.adapterId, store.name, now, check.checkedAt, now, now),
		db
			.prepare('INSERT INTO products (name, desired_size, target_price_cents, created_at) VALUES (?, ?, ?, ?) RETURNING id')
			.bind(input.name, input.sizeLabel, input.targetPriceCents, now),
		db
			.prepare(
				`INSERT INTO sources (
				   product_id, store_id, url, size_label, next_check_at, last_checked_at, last_outcome,
				   price_cents, pix_price_cents, list_price_cents, available, stock, image_url, my_sizes_json, created_at
				 ) VALUES (last_insert_rowid(), (SELECT id FROM stores WHERE domain = ?), ?, ?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				domain,
				input.url,
				input.sizeLabel,
				check.nextCheckAt,
				check.checkedAt,
				state.priceCents,
				state.pixPriceCents,
				state.listPriceCents,
				state.available ? 1 : 0,
				state.stock,
				check.imageUrl,
				mySizesJson(state),
				now,
			),
		db
			.prepare(
				`INSERT INTO snapshots (source_id, checked_at, price_cents, pix_price_cents, list_price_cents, available, stock, sizes_json)
				 VALUES (${sourceId}, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				input.url,
				check.checkedAt,
				state.priceCents,
				state.pixPriceCents,
				state.listPriceCents,
				state.available ? 1 : 0,
				state.stock,
				JSON.stringify(check.sizes),
			),
		...check.alerts.map(({ type, value }) =>
			db
				.prepare(`INSERT INTO alerts (subject_type, subject_id, type, value, sent_at) VALUES ('source', ${sourceId}, ?, ?, ?)`)
				.bind(input.url, type, value, now),
		),
	]);
	const row = results[1].results[0] as { id: number } | undefined;
	if (!row) throw new Error('INSERT em products não devolveu linha');
	return row.id;
}
