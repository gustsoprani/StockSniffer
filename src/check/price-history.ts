import { PRICE_ANCHOR_WINDOW_MS } from '../config';
import { type PriceHistory, getRecordedPrices, listRecentSnapshots } from '../db/snapshots';
import type { Snapshot, Source } from '../db/types';
import { snapshotForSizes } from './source-state';

/**
 * Os menores preços da fonte, para os alertas e o histórico. Na loja com preço
 * por tamanho, cada registro vale pelo preço dos tamanhos vigiados hoje: o
 * gravado é o do tamanho da época, e depois de uma troca de tamanhos o menor
 * preço seria o de um tamanho que ninguém vigia mais.
 */
export async function getPriceHistory(db: D1Database, source: Pick<Source, 'id' | 'sizeLabel'>, now: number): Promise<PriceHistory> {
	const { pricedBySize, ...recorded } = await getRecordedPrices(db, source.id, now);
	if (!pricedBySize) return recorded;
	const snapshots = (await listRecentSnapshots(db, source.id)).map((snap) => snapshotForSizes(snap, source.sizeLabel));
	const weekAgo = now - PRICE_ANCHOR_WINDOW_MS;
	const start = snapshots.find((snap) => snap.checkedAt <= weekAgo)?.checkedAt ?? 0;
	const recent = snapshots.filter((snap) => snap.checkedAt >= start);
	return {
		lowestPixCents: lowest(snapshots, 'pixPriceCents'),
		lowestCardCents: lowest(snapshots, 'priceCents'),
		recentPixCents: lowest(recent, 'pixPriceCents'),
		recentCardCents: lowest(recent, 'priceCents'),
	};
}

function lowest(snapshots: readonly Snapshot[], price: 'pixPriceCents' | 'priceCents'): number | null {
	const prices = snapshots.map((snap) => snap[price]).filter((cents) => cents !== null);
	return prices.length > 0 ? Math.min(...prices) : null;
}
