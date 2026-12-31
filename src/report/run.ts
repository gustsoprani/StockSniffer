/**
 * Tarefa diária, chamada pelo segundo Cron (`DAILY_CRON`). No dia do resumo,
 * manda o resumo semanal, com os problemas dentro; sem nenhum, ele sai sem som.
 * Nos outros dias, só manda mensagem, com som, se a conferência achar problema.
 */
import { WEEKLY_SUMMARY_WEEKDAY } from '../config';
import { listActiveSourceAlerts } from '../db/alerts';
import { listProducts } from '../db/products';
import { getSnapshotsAt } from '../db/snapshots';
import { clearLostAlerts, listSourcesWithStore } from '../db/sources';
import { errorMessage } from '../lib/error';
import { weekdayInSaoPaulo } from '../lib/time';
import type { Notifier, WebhookInfo } from '../telegram/client';
import { type HealthProblem, type WebhookStatus, assessHealth } from './health';
import { healthAlertMessage, weeklySummaryMessage } from './messages';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface DailyDeps {
	notify: Notifier;
	webhookInfo: () => Promise<WebhookInfo>;
}

export interface DailyReport {
	/** O que saiu: o resumo semanal, o aviso de problema ou nada. */
	sent: 'weekly' | 'health' | 'none';
	problems: HealthProblem[];
	/** A mensagem não saiu. */
	error?: string;
	/** Qual mensagem não saiu, para ela ser tentada de novo. */
	unsent?: 'weekly' | 'health';
}

/** O dia do resumo semanal, no horário de Brasília. */
export function isSummaryDay(now: number): boolean {
	return weekdayInSaoPaulo(now) === WEEKLY_SUMMARY_WEEKDAY;
}

/** `weekly` força (ou impede) o resumo, fora do dia dele. */
export async function runDailyReport(
	db: D1Database,
	now: number,
	deps: DailyDeps,
	options: { weekly?: boolean } = {},
): Promise<DailyReport> {
	const [products, sources, failingSince, webhook] = await Promise.all([
		listProducts(db),
		listSourcesWithStore(db),
		listActiveSourceAlerts(db, 'source_failing'),
		readWebhook(deps),
	]);
	const problems = assessHealth({ products, sources, webhook, failingSince }, now);
	const weekly = options.weekly ?? isSummaryDay(now);

	let message;
	if (weekly) {
		const since = now - WEEK_MS;
		const weekStart = await getSnapshotsAt(
			db,
			sources.map((s) => s.id),
			since,
		);
		message = weeklySummaryMessage({ products, sources, weekStart, problems, since }, now);
	} else if (problems.length > 0) {
		message = healthAlertMessage(problems);
	} else {
		return { sent: 'none', problems };
	}

	const sent = weekly ? 'weekly' : 'health';
	try {
		await deps.notify(message);
	} catch (e) {
		return { sent: 'none', problems, error: errorMessage(e), unsent: sent };
	}
	// Só depois de a mensagem sair, para o aviso perdido não se perder de novo. Um erro aqui não sobe: a mensagem já
	// saiu, e a conferência seria refeita de hora em hora. O aviso que ficar aparece de novo amanhã.
	try {
		await clearLostAlerts(
			db,
			problems.filter((p) => p.kind === 'alert_lost'),
		);
	} catch (e) {
		console.error({ message: 'avisos perdidos não foram apagados', error: errorMessage(e) });
	}
	return { sent, problems };
}

async function readWebhook(deps: DailyDeps): Promise<WebhookStatus> {
	try {
		return { info: await deps.webhookInfo() };
	} catch (e) {
		return { error: errorMessage(e) };
	}
}
