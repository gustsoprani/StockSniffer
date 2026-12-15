import { type AlertReport, sendSourceAlerts, sendSourceFailingAlert, sendStoreClosedAlert } from '../alerts/send';
import { applyAlertChanges } from '../db/alerts';
import { insertSnapshot, getLatestSnapshot } from '../db/snapshots';
import { getSource, saveCheckFailure, saveCheckOkKeepingState, saveCheckSuccess } from '../db/sources';
import { closeStore, getStore, requestClosureCheck } from '../db/stores';
import type { LastError, Outcome, SourceState } from '../db/types';
import { FAILURE_BACKOFF_MAX_MS } from '../config';
import { sameSizeLabel, splitSizeLabel } from '../lib/size-label';
import { nextCheckAt, nextStoreCheckAt, notifyRetryAt, retryAfterMs } from '../scheduler/next-check';
import { getAdapter } from '../stores/registry';
import { classify } from './classify';
import { type CheckDeps, fetchResult, loggedHeaders, resolveDeps } from './deps';
import { availableSizeLabels, missingSizeLabels, shouldRecordSnapshot, toSourceState } from './source-state';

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
	/** Alertas mandados, ou que tentaram sair, nesta checagem. */
	alerts?: AlertReport;
	/** Só quando o alerta não saiu: tentativas seguidas, já contando esta. */
	notifyAttempts?: number;
	/** Meus tamanhos que não aparecem na página, quando falta algum. */
	missingSizes?: string[];
	/** Headers de cache e de CDN da resposta da loja (`LOGGED_HEADERS`), para o log. */
	headers?: Record<string, string>;
}

/**
 * Checa uma fonte: busca a página, classifica e grava o resultado e a próxima
 * checagem na fonte e no histórico. Com `store_closed`, mexe também na loja:
 * fecha direto quando o módulo reconheceu a página de bloqueio; senão, marca a
 * confirmação pela home. Com `deps.notify`, manda os alertas da seção 7.2.
 */
export async function checkSource(db: D1Database, sourceId: number, now: number, deps: Partial<CheckDeps> = {}): Promise<CheckReport> {
	const resolved = resolveDeps(deps);
	// Guarda os headers da resposta da loja no caminho, para o log, sem mexer no resto da checagem.
	let headers: Record<string, string> | undefined;
	const fetcher: CheckDeps['fetcher'] = async (url) => {
		const page = await resolved.fetcher(url);
		headers = loggedHeaders(page.headers);
		return page;
	};
	const report = await runCheck(db, sourceId, now, { ...resolved, fetcher });
	return headers ? { ...report, headers } : report;
}

async function runCheck(db: D1Database, sourceId: number, now: number, deps: CheckDeps): Promise<CheckReport> {
	const { fetcher, random, notify } = deps;
	const source = await getSource(db, sourceId);
	if (!source) throw new Error(`fonte ${sourceId} não existe`);
	const store = await getStore(db, source.storeId);
	if (!store) throw new Error(`loja ${source.storeId} da fonte ${sourceId} não existe`);
	const adapter = getAdapter(store.adapterId);
	if (!adapter) throw new Error(`módulo de loja "${store.adapterId}" não registrado`);

	const target = adapter.dataUrl?.(source.url) ?? source.url;
	const result = classify(await fetchResult(fetcher, target), target, adapter);

	if (result.outcome === 'ok') {
		const state = toSourceState(result.snapshot, source.sizeLabel);
		const next = nextCheckAt({ outcome: 'ok', state }, now, random, adapter.soldOutIntervalMs, adapter.checkIntervalMs);
		const report = { sourceId, outcome: 'ok', title: result.snapshot.title, state, nextCheckAt: next } as const;
		const latest = await getLatestSnapshot(db, sourceId);
		const previousAvailable = latest && state.availableSizes ? availableSizeLabels(latest.sizes, source.sizeLabel) : null;
		const missing = missingSizeLabels(result.snapshot.sizes, source.sizeLabel);
		const sizeMissingSince = missing.length > 0 ? (source.sizeMissingSince ?? now) : null;
		const watched = splitSizeLabel(source.sizeLabel);
		const sizes = {
			missing,
			since: sizeMissingSince ?? now,
			// Os botões do aviso: os tamanhos da página que a fonte ainda não vigia.
			onPage: result.snapshot.sizes.filter((s) => !watched.some((label) => sameSizeLabel(s.label, label))).map((s) => s.label),
		};
		const page = { imageUrl: result.snapshot.imageUrl, previousAvailableSizes: previousAvailable, sizes };
		const alerts = notify && (await sendSourceAlerts(db, source, store, state, notify, page, now));
		const missingReport = missing.length > 0 ? { missingSizes: missing } : {};
		if (alerts && alerts.report?.error) {
			// O alerta não saiu: sem snapshot e sem estado novo, a próxima checagem enxerga a mesma mudança e tenta de
			// novo, e vem logo, para o aviso não chegar horas depois (ou nunca, se a peça esgotar de novo antes).
			const notifyAttempts = source.notifyAttempts + 1;
			const retryAt = notifyRetryAt(notifyAttempts, next, now, random, alerts.report.retryAfterMs);
			await saveCheckOkKeepingState(db, sourceId, { nextCheckAt: retryAt, notifyAttempts, sizeMissingSince }, now);
			return { ...report, ...missingReport, nextCheckAt: retryAt, snapshotRecorded: false, alerts: alerts.report, notifyAttempts };
		}
		const record = shouldRecordSnapshot(latest, state, now, previousAvailable);
		if (record) await insertSnapshot(db, { sourceId, checkedAt: now, ...state, sizes: result.snapshot.sizes });
		await saveCheckSuccess(db, sourceId, { state, nextCheckAt: next, imageUrl: result.snapshot.imageUrl, sizeMissingSince }, now);
		if (alerts) await applyAlertChanges(db, { subjectType: 'source', subjectId: sourceId }, alerts.changes, now);
		return { ...report, ...missingReport, snapshotRecorded: record, ...(alerts?.report && { alerts: alerts.report }) };
	}

	const storeClosed = result.outcome === 'store_closed';
	const failCount = storeClosed ? source.failCount : source.failCount + 1;
	// Se a loja disse quanto esperar, espera pelo menos isso (sem passar do teto da espera crescente).
	const askedWait = retryAfterMs(result.retryAfter, now);
	const backoffAt = nextCheckAt({ outcome: result.outcome, failCount }, now, random, adapter.soldOutIntervalMs, adapter.checkIntervalMs);
	const next = askedWait === null ? backoffAt : Math.max(backoffAt, now + Math.min(askedWait, FAILURE_BACKOFF_MAX_MS));
	await saveCheckFailure(db, sourceId, { outcome: result.outcome, error: result.error, failCount, nextCheckAt: next }, now);
	const report: CheckReport = { sourceId, outcome: result.outcome, error: result.error, snapshotRecorded: false, nextCheckAt: next };
	if (result.outcome !== 'store_closed') {
		const failure = { outcome: result.outcome, error: result.error, failCount };
		const alerts = notify && (await sendSourceFailingAlert(db, source, store, failure, notify, now));
		return alerts ? { ...report, alerts } : report;
	}

	if (!result.storeClosedConfirmed) {
		await requestClosureCheck(db, store.id, now);
		return report;
	}
	const closure = { closedUrl: result.error.finalUrl ?? source.url, nextCheckAt: nextStoreCheckAt(now, random) };
	const closed = await closeStore(db, store.id, closure, now);
	const alerts =
		closed && notify ? await sendStoreClosedAlert(db, store, { closedUrl: closure.closedUrl, since: now }, notify, now) : undefined;
	return { ...report, storeClosed: closed, ...(alerts && { alerts }) };
}
