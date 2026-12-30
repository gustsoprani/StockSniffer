import { normalizeDomain } from '../lib/domain';
import { type HomeReference, type Store, type StoreStatus } from './types';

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
	block_streak: number;
	blocked_until: number | null;
	last_read_at: number | null;
	error_streak: number;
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
		blockStreak: row.block_streak,
		blockedUntil: row.blocked_until,
		lastReadAt: row.last_read_at,
		errorStreak: row.error_streak,
		createdAt: row.created_at,
	};
}

export async function getStore(db: D1Database, id: number): Promise<Store | null> {
	const row = await db.prepare('SELECT * FROM stores WHERE id = ?').bind(id).first<StoreRow>();
	return row ? toStore(row) : null;
}

/**
 * Marca uma suspeita de loja fechada: o next_check_at da loja vai para `now`,
 * e a próxima execução confere a home. Não faz nada com a loja já fechada, nem
 * com a conferência já marcada: a suspeita se repete a cada checagem da fonte, e
 * antecipar passaria por cima da espera de uma home que bloqueia o robô.
 */
export async function requestClosureCheck(db: D1Database, storeId: number, now: number): Promise<void> {
	await db
		.prepare(
			`UPDATE stores SET next_check_at = ?1
			 WHERE id = ?2 AND status = 'open' AND next_check_at IS NULL`,
		)
		.bind(now, storeId)
		.run();
}

/**
 * Lojas com checagem da home vencida (confirmação pendente, loja fechada ou
 * loja nova, ainda sem a referência), da mais atrasada para a menos. Só loja
 * com pelo menos uma fonte ativa de produto ativo: a home de uma loja que
 * ninguém mais acompanha não é checada. A loja que está bloqueando o robô
 * espera o fim do bloqueio.
 */
export async function listDueStores(db: D1Database, now: number, limit: number): Promise<number[]> {
	const { results } = await db
		.prepare(
			`SELECT st.id FROM stores st
			 WHERE st.next_check_at <= ?1
			   AND (st.blocked_until IS NULL OR st.blocked_until <= ?1)
			   AND EXISTS (
			     SELECT 1 FROM sources s JOIN products p ON p.id = s.product_id
			     WHERE s.store_id = st.id AND s.active = 1 AND p.active = 1
			   )
			 ORDER BY st.next_check_at, st.id LIMIT ?2`,
		)
		.bind(now, limit)
		.all<{ id: number }>();
	return results.map((row) => row.id);
}

/** Igual ao reserveSources: adia a checagem da home para `until` e devolve só as lojas que ainda estavam vencidas. */
export async function reserveStores(db: D1Database, ids: readonly number[], now: number, until: number): Promise<number[]> {
	if (ids.length === 0) return [];
	const placeholders = ids.map((_, i) => `?${i + 3}`).join(', ');
	const { results } = await db
		.prepare(`UPDATE stores SET next_check_at = ?1 WHERE next_check_at <= ?2 AND id IN (${placeholders}) RETURNING id`)
		.bind(until, now, ...ids)
		.all<{ id: number }>();
	return results.map((row) => row.id);
}

/** Fecha a loja aberta. Devolve false se ela já estava fechada. */
export async function closeStore(
	db: D1Database,
	storeId: number,
	closure: { closedUrl: string; nextCheckAt: number },
	now: number,
): Promise<boolean> {
	const row = await db
		.prepare(
			`UPDATE stores SET status = 'closed', status_since = ?1, closed_url = ?2, next_check_at = ?3, last_checked_at = ?1
			 WHERE id = ?4 AND status = 'open' RETURNING id`,
		)
		.bind(now, closure.closedUrl, closure.nextCheckAt, storeId)
		.first<{ id: number }>();
	return row !== null;
}

/** Grava a home como referência. Com `?2` nulo (sem home para guardar), a referência anterior fica. */
const SET_HOME_REFERENCE = `
	home_checked_at = CASE WHEN ?2 IS NULL THEN home_checked_at ELSE ?1 END,
	home_title = CASE WHEN ?2 IS NULL THEN home_title ELSE ?3 END,
	home_link_count = COALESCE(?4, home_link_count),
	home_final_url = COALESCE(?2, home_final_url)`;

/**
 * Reabre a loja fechada e deixa todas as fontes ativas dela vencidas agora.
 * `home` vira a referência; é null quando quem mostrou a loja aberta foi uma
 * peça e a home não serve de referência. Devolve false se ela já estava aberta.
 */
export async function reopenStore(db: D1Database, storeId: number, home: HomeReference | null, now: number): Promise<boolean> {
	const reopened = await db
		.prepare(
			`UPDATE stores SET status = 'open', status_since = ?1, closed_url = NULL, next_check_at = NULL, last_checked_at = ?1,
			   ${SET_HOME_REFERENCE}
			 WHERE id = ?5 AND status = 'closed' RETURNING id`,
		)
		.bind(now, home?.finalUrl ?? null, home?.title ?? null, home?.linkCount ?? null, storeId)
		.first<{ id: number }>();
	if (!reopened) return false;
	// Se a execução cair entre os dois comandos, a loja fica aberta e as fontes seguem o agendamento antigo; só perdem a prioridade.
	await db.prepare('UPDATE sources SET next_check_at = ? WHERE store_id = ? AND active = 1').bind(now, storeId).run();
	return true;
}

/** A loja continua aberta: tira a checagem da home da fila e, com `home`, atualiza a referência. */
export async function confirmStoreOpen(db: D1Database, storeId: number, home: HomeReference | null, now: number): Promise<void> {
	await db
		.prepare(
			`UPDATE stores SET next_check_at = NULL, last_checked_at = ?1, ${SET_HOME_REFERENCE}
			 WHERE id = ?5 AND status = 'open'`,
		)
		.bind(now, home?.finalUrl ?? null, home?.title ?? null, home?.linkCount ?? null, storeId)
		.run();
}

/** Loja que continua fechada, ou home que não deu para avaliar: só marca a próxima checagem da home. */
export async function rescheduleStoreCheck(db: D1Database, storeId: number, nextCheckAt: number, now: number): Promise<void> {
	await db.prepare('UPDATE stores SET next_check_at = ?, last_checked_at = ? WHERE id = ?').bind(nextCheckAt, now, storeId).run();
}

/**
 * A visita à loja parou num erro do robô: soma um, grava a hora e marca a
 * próxima. Na primeira vez, fica a que já estava marcada, que costuma ser a
 * reserva de poucos minutos: um erro passageiro não pode atrasar a reabertura.
 * Da segunda em diante, vale `retryAt`.
 */
export async function countStoreError(db: D1Database, storeId: number, retryAt: number, now: number): Promise<void> {
	await db
		.prepare(
			`UPDATE stores SET error_streak = error_streak + 1, last_checked_at = ?1,
			   next_check_at = CASE WHEN error_streak = 0 AND next_check_at > ?1 THEN next_check_at ELSE ?2 END
			 WHERE id = ?3`,
		)
		.bind(now, retryAt, storeId)
		.run();
}

/** Uma visita à loja terminou: acaba a sequência de erros do robô. */
export async function clearStoreErrors(db: D1Database, storeId: number): Promise<void> {
	await db.prepare('UPDATE stores SET error_streak = 0 WHERE id = ?').bind(storeId).run();
}

/** Loja que bloqueia o robô há tempo demais, com quantas peças ela deixa sem vigia. */
export interface LongBlockedStore extends Pick<Store, 'id' | 'name' | 'domain' | 'status'> {
	lastReadAt: number;
	productCount: number;
}

/**
 * Lojas monitoradas que bloqueiam o robô e não têm nenhuma leitura desde antes
 * de `before`, sem um aviso disso ativo.
 */
export async function listLongBlockedStores(db: D1Database, before: number): Promise<LongBlockedStore[]> {
	const { results } = await db
		.prepare(
			`SELECT st.id, st.name, st.domain, st.status, st.last_read_at AS lastReadAt, COUNT(DISTINCT s.product_id) AS productCount
			 FROM stores st
			 JOIN sources s ON s.store_id = st.id AND s.active = 1
			 JOIN products p ON p.id = s.product_id AND p.active = 1
			 WHERE st.block_streak > 0 AND st.last_read_at < ?
			   AND NOT EXISTS (
			     SELECT 1 FROM alerts a
			     WHERE a.subject_type = 'store' AND a.subject_id = st.id AND a.type = 'store_blocked' AND a.cleared_at IS NULL
			   )
			 GROUP BY st.id ORDER BY st.id`,
		)
		.bind(before)
		.all<LongBlockedStore>();
	return results;
}

/**
 * A loja bloqueou o robô: grava a tentativa seguida (`streak`, já contando
 * esta) e até quando nenhuma fonte dela é checada.
 */
export async function blockStore(db: D1Database, storeId: number, block: { streak: number; until: number }): Promise<void> {
	await db.prepare('UPDATE stores SET block_streak = ?, blocked_until = ? WHERE id = ?').bind(block.streak, block.until, storeId).run();
}

/** A loja respondeu sem bloquear nem dar erro de rede: grava a hora da leitura. */
export async function markStoreRead(db: D1Database, storeId: number, now: number): Promise<void> {
	await db.prepare('UPDATE stores SET last_read_at = ? WHERE id = ?').bind(now, storeId).run();
}

/** A loja respondeu sem bloquear: acaba a espera e zera a contagem. Devolve false se não havia bloqueio. */
export async function clearStoreBlock(db: D1Database, storeId: number): Promise<boolean> {
	const result = await db
		.prepare('UPDATE stores SET block_streak = 0, blocked_until = NULL WHERE id = ? AND (block_streak > 0 OR blocked_until IS NOT NULL)')
		.bind(storeId)
		.run();
	return result.meta.changes > 0;
}

/** Busca pelo domínio; aceita hostname ou URL, com ou sem "www.". */
export async function getStoreByDomain(db: D1Database, hostOrUrl: string): Promise<Store | null> {
	const row = await db.prepare('SELECT * FROM stores WHERE domain = ?').bind(normalizeDomain(hostOrUrl)).first<StoreRow>();
	return row ? toStore(row) : null;
}
