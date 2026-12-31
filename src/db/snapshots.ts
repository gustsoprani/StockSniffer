import { PRICE_ANCHOR_WINDOW_MS } from '../config';
import { type SizeState, type Snapshot } from './types';

interface SnapshotRow {
	id: number;
	source_id: number;
	checked_at: number;
	price_cents: number;
	pix_price_cents: number | null;
	list_price_cents: number | null;
	available: number;
	stock: number | null;
	sizes_json: string;
}

function toSnapshot(row: SnapshotRow): Snapshot {
	return {
		id: row.id,
		sourceId: row.source_id,
		checkedAt: row.checked_at,
		priceCents: row.price_cents,
		pixPriceCents: row.pix_price_cents,
		listPriceCents: row.list_price_cents,
		available: row.available === 1,
		stock: row.stock,
		sizes: JSON.parse(row.sizes_json) as SizeState[],
	};
}

export type NewSnapshot = Omit<Snapshot, 'id'>;

export async function insertSnapshot(db: D1Database, input: NewSnapshot): Promise<Snapshot> {
	const row = await db
		.prepare(
			`INSERT INTO snapshots
			   (source_id, checked_at, price_cents, pix_price_cents, list_price_cents, available, stock, sizes_json)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
		)
		.bind(
			input.sourceId,
			input.checkedAt,
			input.priceCents,
			input.pixPriceCents,
			input.listPriceCents,
			input.available ? 1 : 0,
			input.stock,
			JSON.stringify(input.sizes),
		)
		.first<SnapshotRow>();
	if (!row) throw new Error('INSERT em snapshots não devolveu linha');
	return toSnapshot(row);
}

/** O que o histórico diz dos preços da fonte, para os alertas. Tudo null sem nenhum snapshot. */
export interface PriceHistory {
	/** O menor desde o início. */
	lowestPixCents: number | null;
	lowestCardCents: number | null;
	/** O menor dos últimos PRICE_ANCHOR_WINDOW_MS, contando o preço que já valia no começo do período. */
	recentPixCents: number | null;
	recentCardCents: number | null;
}

export const NO_PRICE_HISTORY: PriceHistory = { lowestPixCents: null, lowestCardCents: null, recentPixCents: null, recentCardCents: null };

/**
 * Os menores preços como foram gravados. `pricedBySize`: a loja cobra diferente
 * por tamanho, e o preço de cada registro é o do tamanho vigiado na época. Quem
 * usa o histórico passa pelo `check/price-history.ts`, que acerta esse caso.
 */
export async function getRecordedPrices(db: D1Database, sourceId: number, now: number): Promise<PriceHistory & { pricedBySize: boolean }> {
	// O snapshot só sai quando algo muda (ou uma vez por dia), então o preço do começo do período está no último antes dele.
	const row = await db
		.prepare(
			`WITH period AS (SELECT COALESCE(MAX(checked_at), 0) AS start FROM snapshots WHERE source_id = ?1 AND checked_at <= ?2)
			 SELECT MIN(pix_price_cents) AS lowest_pix, MIN(price_cents) AS lowest_card,
			   MIN(pix_price_cents) FILTER (WHERE checked_at >= start) AS recent_pix,
			   MIN(price_cents) FILTER (WHERE checked_at >= start) AS recent_card,
			   MAX(INSTR(sizes_json, '"priceCents"') > 0) AS priced_by_size
			 FROM snapshots, period WHERE source_id = ?1`,
		)
		.bind(sourceId, now - PRICE_ANCHOR_WINDOW_MS)
		.first<Record<'lowest_pix' | 'lowest_card' | 'recent_pix' | 'recent_card' | 'priced_by_size', number | null>>();
	if (!row) return { ...NO_PRICE_HISTORY, pricedBySize: false };
	return {
		lowestPixCents: row.lowest_pix,
		lowestCardCents: row.lowest_card,
		recentPixCents: row.recent_pix,
		recentCardCents: row.recent_card,
		pricedBySize: row.priced_by_size === 1,
	};
}

export async function getLatestSnapshot(db: D1Database, sourceId: number): Promise<Snapshot | null> {
	const row = await db
		.prepare('SELECT * FROM snapshots WHERE source_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1')
		.bind(sourceId)
		.first<SnapshotRow>();
	return row ? toSnapshot(row) : null;
}

/** Os últimos `limit` registros da fonte, do mais novo para o mais antigo. Sem `limit`, todos (no SQLite, -1 é sem limite). */
export async function listRecentSnapshots(db: D1Database, sourceId: number, limit = -1): Promise<Snapshot[]> {
	const { results } = await db
		.prepare('SELECT * FROM snapshots WHERE source_id = ? ORDER BY checked_at DESC, id DESC LIMIT ?')
		.bind(sourceId, limit)
		.all<SnapshotRow>();
	return results.map(toSnapshot);
}

/**
 * Como cada fonte estava em `since`: o último registro até esse instante ou,
 * na fonte cadastrada depois dele, o primeiro. Fonte sem registro fica de fora.
 */
export async function getSnapshotsAt(db: D1Database, sourceIds: readonly number[], since: number): Promise<Map<number, Snapshot>> {
	const found = new Map<number, Snapshot>();
	if (sourceIds.length === 0) return found;
	const results = await db.batch<SnapshotRow>(
		sourceIds.flatMap((id) => [
			db
				.prepare('SELECT * FROM snapshots WHERE source_id = ? AND checked_at <= ? ORDER BY checked_at DESC, id DESC LIMIT 1')
				.bind(id, since),
			db.prepare('SELECT * FROM snapshots WHERE source_id = ? AND checked_at > ? ORDER BY checked_at, id LIMIT 1').bind(id, since),
		]),
	);
	sourceIds.forEach((id, i) => {
		const row = results[2 * i].results[0] ?? results[2 * i + 1].results[0];
		if (row) found.set(id, toSnapshot(row));
	});
	return found;
}
