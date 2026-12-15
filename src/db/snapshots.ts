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
	lowestPixCents: number | null;
	lowestCardCents: number | null;
	/** Último preço "De" visto. Numa loja Uoou ele some quando o produto esgota inteiro, por isso não basta olhar a checagem anterior. */
	lastListPriceCents: number | null;
}

export async function getPriceHistory(db: D1Database, sourceId: number): Promise<PriceHistory> {
	const row = await db
		.prepare(
			`SELECT MIN(pix_price_cents) AS lowest_pix, MIN(price_cents) AS lowest_card,
			   (SELECT list_price_cents FROM snapshots
			    WHERE source_id = ?1 AND list_price_cents IS NOT NULL
			    ORDER BY checked_at DESC, id DESC LIMIT 1) AS last_list
			 FROM snapshots WHERE source_id = ?1`,
		)
		.bind(sourceId)
		.first<{ lowest_pix: number | null; lowest_card: number | null; last_list: number | null }>();
	return { lowestPixCents: row?.lowest_pix ?? null, lowestCardCents: row?.lowest_card ?? null, lastListPriceCents: row?.last_list ?? null };
}

export async function getLatestSnapshot(db: D1Database, sourceId: number): Promise<Snapshot | null> {
	const row = await db
		.prepare('SELECT * FROM snapshots WHERE source_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1')
		.bind(sourceId)
		.first<SnapshotRow>();
	return row ? toSnapshot(row) : null;
}

/** Os últimos `limit` registros da fonte, do mais novo para o mais antigo. */
export async function listRecentSnapshots(db: D1Database, sourceId: number, limit: number): Promise<Snapshot[]> {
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
