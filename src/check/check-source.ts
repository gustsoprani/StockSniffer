import { insertSnapshot, getLatestSnapshot } from '../db/snapshots';
import { getSource, saveCheckFailure, saveCheckSuccess } from '../db/sources';
import { closeStore, getStore, requestClosureCheck } from '../db/stores';
import type { LastError, Outcome, SourceState } from '../db/types';
import { nextCheckAt, nextStoreCheckAt } from '../scheduler/next-check';
import { getAdapter } from '../stores/registry';
import { classify } from './classify';
import { type CheckDeps, fetchResult, resolveDeps } from './deps';
import { shouldRecordSnapshot, toSourceState } from './source-state';

export type { CheckDeps };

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
	/** Esta checagem fechou a loja (o `detectClosed` do módulo reconheceu a página de bloqueio). */
	storeClosed?: boolean;
}

/**
 * Checa uma fonte: busca a página, classifica e grava o resultado e a próxima
 * checagem na fonte e no histórico. Com `store_closed`, mexe também na loja:
 * fecha direto quando o módulo reconheceu a página de bloqueio; senão, marca a
 * confirmação pela home.
 */
export async function checkSource(db: D1Database, sourceId: number, now: number, deps: Partial<CheckDeps> = {}): Promise<CheckReport> {
	const { fetcher, random } = resolveDeps(deps);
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
	const report: CheckReport = { sourceId, outcome: result.outcome, error: result.error, snapshotRecorded: false, nextCheckAt: next };
	if (!storeClosed) return report;

	if (!result.storeClosedConfirmed) {
		await requestClosureCheck(db, store.id, now);
		return report;
	}
	const closure = { closedUrl: result.error.finalUrl ?? source.url, nextCheckAt: nextStoreCheckAt(now, random) };
	return { ...report, storeClosed: await closeStore(db, store.id, closure, now) };
}
