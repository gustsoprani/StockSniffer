import { normalizeDomain } from '../lib/domain';
import { type Store, type StoreStatus } from './types';

interface StoreRow {
	id: number;
	domain: string;
	adapter_id: string;
	name: string;
	status: StoreStatus;
	status_since: number;
	closed_url: string | null;
	home_final_url: string | null;
	home_title: string | null;
	home_link_count: number | null;
	home_checked_at: number | null;
	next_check_at: number | null;
	last_checked_at: number | null;
	created_at: number;
}

function toStore(row: StoreRow): Store {
	return {
		id: row.id,
		domain: row.domain,
		adapterId: row.adapter_id,
		name: row.name,
		status: row.status,
		statusSince: row.status_since,
		closedUrl: row.closed_url,
		homeFinalUrl: row.home_final_url,
		homeTitle: row.home_title,
		homeLinkCount: row.home_link_count,
		homeCheckedAt: row.home_checked_at,
		nextCheckAt: row.next_check_at,
		lastCheckedAt: row.last_checked_at,
		createdAt: row.created_at,
	};
}

export interface NewStore {
	/** Hostname ou URL; é normalizado (minúsculas, sem "www."). */
	domain: string;
	adapterId: string;
	name: string;
}

/** Cria a loja aberta. */
export async function createStore(db: D1Database, input: NewStore, now: number): Promise<Store> {
	const row = await db
		.prepare(
			`INSERT INTO stores (domain, adapter_id, name, status_since, created_at)
			 VALUES (?, ?, ?, ?, ?) RETURNING *`,
		)
		.bind(normalizeDomain(input.domain), input.adapterId, input.name, now, now)
		.first<StoreRow>();
	if (!row) throw new Error('INSERT em stores não devolveu linha');
	return toStore(row);
}

export async function getStore(db: D1Database, id: number): Promise<Store | null> {
	const row = await db.prepare('SELECT * FROM stores WHERE id = ?').bind(id).first<StoreRow>();
	return row ? toStore(row) : null;
}

/**
 * Marca uma suspeita de loja fechada: o next_check_at da loja vai para `now`,
 * e a próxima execução confere a home. Não faz nada com a loja já fechada, nem
 * adia uma conferência já marcada para antes.
 */
export async function requestClosureCheck(db: D1Database, storeId: number, now: number): Promise<void> {
	await db
		.prepare(
			`UPDATE stores SET next_check_at = ?1
			 WHERE id = ?2 AND status = 'open' AND (next_check_at IS NULL OR next_check_at > ?1)`,
		)
		.bind(now, storeId)
		.run();
}

/** Busca pelo domínio; aceita hostname ou URL, com ou sem "www.". */
export async function getStoreByDomain(db: D1Database, hostOrUrl: string): Promise<Store | null> {
	const row = await db
		.prepare('SELECT * FROM stores WHERE domain = ?')
		.bind(normalizeDomain(hostOrUrl))
		.first<StoreRow>();
	return row ? toStore(row) : null;
}
