import { createProduct } from '../../src/db/products';
import { createSource, getSource } from '../../src/db/sources';
import { createStore } from '../../src/db/stores';
import type { Source } from '../../src/db/types';

export const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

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

/** A fonte com este link, como foi gravado. */
export async function getSourceByUrl(db: D1Database, url: string): Promise<Source | null> {
	const row = await db.prepare('SELECT id FROM sources WHERE url = ?').bind(url).first<{ id: number }>();
	return row && getSource(db, row.id);
}
