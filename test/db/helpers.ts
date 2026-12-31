import { getProduct } from '../../src/db/products';
import { getSource } from '../../src/db/sources';
import { getStore } from '../../src/db/stores';
import type { Product, Source, Store } from '../../src/db/types';
import { normalizeDomain } from '../../src/lib/domain';

export const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

/** Roda o INSERT e lê a linha criada pela função do `src`. */
async function created<T>(insert: D1PreparedStatement, read: (id: number) => Promise<T | null>): Promise<T> {
	const row = await insert.first<{ id: number }>();
	const value = row && (await read(row.id));
	if (!value) throw new Error('INSERT não devolveu linha');
	return value;
}

/** Cria a loja aberta. O domínio pode vir como URL. */
export function createStore(db: D1Database, input: { domain: string; adapterId: string; name: string }, now: number): Promise<Store> {
	const insert = db
		.prepare('INSERT INTO stores (domain, adapter_id, name, status_since, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
		.bind(normalizeDomain(input.domain), input.adapterId, input.name, now, now);
	return created(insert, (id) => getStore(db, id));
}

export function createProduct(
	db: D1Database,
	input: { name: string; desiredSize: string; targetPriceCents?: number | null },
	now: number,
): Promise<Product> {
	const insert = db
		.prepare('INSERT INTO products (name, desired_size, target_price_cents, created_at) VALUES (?, ?, ?, ?) RETURNING id')
		.bind(input.name, input.desiredSize, input.targetPriceCents ?? null, now);
	return created(insert, (id) => getProduct(db, id));
}

/** Cria a fonte ainda sem checagem. Sem `nextCheckAt`, ela vence agora. */
export function createSource(
	db: D1Database,
	input: { productId: number; storeId: number; url: string; sizeLabel: string; nextCheckAt?: number },
	now: number,
): Promise<Source> {
	const insert = db
		.prepare(
			'INSERT INTO sources (product_id, store_id, url, size_label, next_check_at, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
		)
		.bind(input.productId, input.storeId, input.url, input.sizeLabel, input.nextCheckAt ?? now, now);
	return created(insert, (id) => getSource(db, id));
}

/** Cria uma loja, um produto e uma fonte ligados entre si. */
export async function seed(db: D1Database) {
	const store = await createStore(db, { domain: 'www.loja-exemplo.com.br', adapterId: 'uoou', name: 'Loja Exemplo' }, NOW);
	const product = await createProduct(db, { name: 'Calça de teste', desiredSize: '42' }, NOW);
	const source = await createSource(
		db,
		{ productId: product.id, storeId: store.id, url: 'https://www.loja-exemplo.com.br/produto/calca-teste', sizeLabel: '42' },
		NOW,
	);
	return { store, product, source };
}

/** O banco de teste com alguns comandos lançando erro, como um bug no SQL ou o D1 fora do ar. */
export function brokenDb(db: D1Database, breaks: (sql: string) => boolean): D1Database {
	const prepare = (sql: string) => {
		if (breaks(sql)) throw new Error('D1 fora do ar');
		return db.prepare(sql);
	};
	return { prepare, batch: (statements: D1PreparedStatement[]) => db.batch(statements) } as D1Database;
}

/** A fonte com este link, como foi gravado. */
export async function getSourceByUrl(db: D1Database, url: string): Promise<Source | null> {
	const row = await db.prepare('SELECT id FROM sources WHERE url = ?').bind(url).first<{ id: number }>();
	return row && getSource(db, row.id);
}
