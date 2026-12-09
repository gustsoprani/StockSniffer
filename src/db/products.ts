import { type Product } from './types';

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
