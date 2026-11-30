import { type LastError, type Source, parseOutcome } from './types';

interface SourceRow {
	id: number;
	product_id: number;
	store_id: number;
	url: string;
	size_label: string;
	active: number;
	next_check_at: number;
	last_checked_at: number | null;
	fail_count: number;
	last_outcome: string | null;
	last_error: string | null;
	price_cents: number | null;
	pix_price_cents: number | null;
	list_price_cents: number | null;
	available: number | null;
	stock: number | null;
	created_at: number;
}

function toSource(row: SourceRow): Source {
	return {
		id: row.id,
		productId: row.product_id,
		storeId: row.store_id,
		url: row.url,
		sizeLabel: row.size_label,
		active: row.active === 1,
		nextCheckAt: row.next_check_at,
		lastCheckedAt: row.last_checked_at,
		failCount: row.fail_count,
		lastOutcome: parseOutcome(row.last_outcome),
		lastError: row.last_error === null ? null : (JSON.parse(row.last_error) as LastError),
		priceCents: row.price_cents,
		pixPriceCents: row.pix_price_cents,
		listPriceCents: row.list_price_cents,
		available: row.available === null ? null : row.available === 1,
		stock: row.stock,
		createdAt: row.created_at,
	};
}

export interface NewSource {
	productId: number;
	storeId: number;
	url: string;
	sizeLabel: string;
	/** Padrão: agora, para a primeira checagem acontecer logo. */
	nextCheckAt?: number;
}

export async function createSource(db: D1Database, input: NewSource, now: number): Promise<Source> {
	const row = await db
		.prepare(
			`INSERT INTO sources (product_id, store_id, url, size_label, next_check_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
		)
		.bind(input.productId, input.storeId, input.url, input.sizeLabel, input.nextCheckAt ?? now, now)
		.first<SourceRow>();
	if (!row) throw new Error('INSERT em sources não devolveu linha');
	return toSource(row);
}

export async function getSource(db: D1Database, id: number): Promise<Source | null> {
	const row = await db.prepare('SELECT * FROM sources WHERE id = ?').bind(id).first<SourceRow>();
	return row ? toSource(row) : null;
}

export async function getSourceByUrl(db: D1Database, url: string): Promise<Source | null> {
	const row = await db.prepare('SELECT * FROM sources WHERE url = ?').bind(url).first<SourceRow>();
	return row ? toSource(row) : null;
}

export async function listSourcesByProduct(db: D1Database, productId: number): Promise<Source[]> {
	const { results } = await db
		.prepare('SELECT * FROM sources WHERE product_id = ? ORDER BY id')
		.bind(productId)
		.all<SourceRow>();
	return results.map(toSource);
}
