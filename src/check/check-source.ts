import { insertSnapshot, getLatestSnapshot } from '../db/snapshots';
import { getSource, saveCheckFailure, saveCheckSuccess } from '../db/sources';
import { getStore, requestClosureCheck } from '../db/stores';
import type { LastError, Outcome, SourceState } from '../db/types';
import { FetchError, type PageFetcher, fetchPage } from '../fetcher';
import { nextCheckAt } from '../scheduler/next-check';
import { getAdapter } from '../stores/registry';
import { type FetchResult, classify } from './classify';
import { shouldRecordSnapshot, toSourceState } from './source-state';

export interface CheckReport {
	sourceId: number;
	outcome: Outcome;
	/** Só quando o resultado é ok. */
	title?: string;
	state?: SourceState;
	/** Quando o resultado não é ok. */
	error?: LastError;
	snapshotRecorded: boolean;
	nextCheckAt: number;
}

export interface CheckDeps {
	fetcher: PageFetcher;
	/** Número em [0, 1), como o Math.random; sorteia a variação do intervalo até a próxima checagem. */
	random: () => number;
}

const DEFAULT_DEPS: CheckDeps = { fetcher: fetchPage, random: Math.random };

/**
 * Checa uma fonte: busca a página, classifica e grava o resultado e a próxima
 * checagem na fonte, no histórico e, na suspeita de loja fechada, na loja.
 */
export async function checkSource(db: D1Database, sourceId: number, now: number, deps: Partial<CheckDeps> = {}): Promise<CheckReport> {
	const { fetcher, random } = { ...DEFAULT_DEPS, ...deps };
	const source = await getSource(db, sourceId);
	if (!source) throw new Error(`fonte ${sourceId} não existe`);
	const store = await getStore(db, source.storeId);
	if (!store) throw new Error(`loja ${source.storeId} da fonte ${sourceId} não existe`);
	const adapter = getAdapter(store.adapterId);
	if (!adapter) throw new Error(`módulo de loja "${store.adapterId}" não registrado`);

	const result = classify(await fetchResult(fetcher, source.url), source.url, adapter);

	if (result.outcome === 'ok') {
		const state = toSourceState(result.snapshot, source.sizeLabel);
		const next = nextCheckAt({ outcome: 'ok', state }, now, random);
		const record = shouldRecordSnapshot(await getLatestSnapshot(db, sourceId), state, now);
		if (record) await insertSnapshot(db, { sourceId, checkedAt: now, ...state, sizes: result.snapshot.sizes });
		await saveCheckSuccess(db, sourceId, { state, nextCheckAt: next }, now);
		return { sourceId, outcome: 'ok', title: result.snapshot.title, state, snapshotRecorded: record, nextCheckAt: next };
	}

	const storeClosed = result.outcome === 'store_closed';
	const failCount = storeClosed ? source.failCount : source.failCount + 1;
	const next = nextCheckAt({ outcome: result.outcome, failCount }, now, random);
	await saveCheckFailure(db, sourceId, { outcome: result.outcome, error: result.error, failCount, nextCheckAt: next }, now);
	if (storeClosed) await requestClosureCheck(db, store.id, now);
	return { sourceId, outcome: result.outcome, error: result.error, snapshotRecorded: false, nextCheckAt: next };
}

/** Erro de busca vira resultado; qualquer outro erro é bug e sobe. */
async function fetchResult(fetcher: PageFetcher, url: string): Promise<FetchResult> {
	try {
		return { page: await fetcher(url) };
	} catch (e) {
		if (e instanceof FetchError) return { error: e };
		throw e;
	}
}
