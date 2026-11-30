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

export async function getLatestSnapshot(db: D1Database, sourceId: number): Promise<Snapshot | null> {
	const row = await db
		.prepare('SELECT * FROM snapshots WHERE source_id = ? ORDER BY checked_at DESC, id DESC LIMIT 1')
		.bind(sourceId)
		.first<SnapshotRow>();
	return row ? toSnapshot(row) : null;
}
