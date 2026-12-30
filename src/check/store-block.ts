/**
 * Bloqueio do robô por loja. Quem põe a loja inteira em espera é a
 * página de uma peça ou, com a loja fechada, a home. Qualquer resposta que não
 * seja bloqueio tira ela da espera.
 */
import { clearAlert } from '../db/alerts';
import { blockStore, clearStoreBlock, markStoreRead } from '../db/stores';
import type { Store } from '../db/types';
import { retryAfterMs, storeBlockedUntil } from '../scheduler/next-check';
import type { StoreAdapter } from '../stores/types';

export interface StoreBlock {
	/** Tentativas seguidas bloqueadas, já contando esta. */
	streak: number;
	/** Até quando a loja fica em espera. */
	until: number;
}

/** A loja bloqueou o robô: conta a tentativa e põe a loja em espera. `retryAfter` é o header `Retry-After`, como veio. */
export async function holdStore(
	db: D1Database,
	store: Store,
	adapter: StoreAdapter,
	retryAfter: string | undefined,
	random: () => number,
	now: number,
): Promise<StoreBlock> {
	const streak = store.blockStreak + 1;
	const until = storeBlockedUntil(streak, now, random, adapter.blockWaitMs, retryAfterMs(retryAfter, now));
	await blockStore(db, store.id, { streak, until });
	return { streak, until };
}

/**
 * A loja respondeu sem bloquear: grava a hora da leitura, tira a loja da
 * espera e encerra o aviso de que ela está bloqueando há horas, para o próximo
 * episódio avisar de novo. Devolve true se ela estava bloqueando.
 */
export async function recordStoreRead(db: D1Database, store: Store, now: number): Promise<boolean> {
	await markStoreRead(db, store.id, now);
	if (store.blockStreak === 0 && store.blockedUntil === null) return false;
	const released = await clearStoreBlock(db, store.id);
	if (released) await clearAlert(db, { subjectType: 'store', subjectId: store.id, type: 'store_blocked' }, now);
	return released;
}
