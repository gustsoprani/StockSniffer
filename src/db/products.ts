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
