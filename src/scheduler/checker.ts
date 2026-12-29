import { DurableObject } from 'cloudflare:workers';
import type { AlertReport } from '../alerts/send';
import { type CheckDeps, type CheckReport, checkSource } from '../check/check-source';
import { type StoreCheckReport, checkStore } from '../check/check-store';
import { type Preview, previewPage } from '../check/preview';
import type { StoreBlock } from '../check/store-block';
import { TELEGRAM_UPDATE_TTL_MS } from '../config';
import { pruneUpdates } from '../db/telegram-updates';
import { fetchPage } from '../fetcher';
import { isHeartbeatMinute, sendHeartbeat } from '../report/heartbeat';
import { type DailyReport, runDailyReport } from '../report/run';
import { getAdapter } from '../stores/registry';
import { notifierFromEnv, webhookInfoFromEnv } from '../telegram/client';
import { type RunReport, runDueChecks } from './run';

/** Chave no armazenamento do objeto: o último sinal de vida achou falha. */
const HEARTBEAT_FAILED = 'heartbeatFailed';

/**
 * Executa as checagens. É um Durable Object por causa do limite de CPU: no
 * plano grátis, cada chamada a um Durable Object tem 30 s de CPU, e o Worker,
 * 10 ms. O estado das checagens fica no D1. Nenhum campo daqui pode guardar
 * algo de uma chamada para outra: parado por uns 10 s, o objeto sai da memória,
 * e isso acontece entre um minuto e outro do Cron. O único dado que é só dele,
 * HEARTBEAT_FAILED, fica no armazenamento do objeto.
 */
export class Checker extends DurableObject<Env> {
	/** Uma execução do agendador. No fim, nos minutos certos, o sinal de vida. */
	async runDue(now: number): Promise<RunReport> {
		const report = await runDueChecks(this.env.DB, now, this.deps());
		for (const store of report.stores) logStoreCheck(store, 'cron', now);
		for (const check of report.checked) logCheck(check, 'cron', now);
		for (const { subject, id, message } of report.errors) {
			console.error(`checagem da ${subject === 'store' ? 'loja' : 'fonte'} ${id} falhou: ${message}`);
		}
		if (isHeartbeatMinute(now)) await this.heartbeat(now);
		return report;
	}

	private async heartbeat(now: number): Promise<void> {
		const failedBefore = (await this.ctx.storage.get<boolean>(HEARTBEAT_FAILED)) ?? false;
		const failed = await sendHeartbeat(this.env, now, failedBefore);
		if (failed !== failedBefore) await this.ctx.storage.put(HEARTBEAT_FAILED, failed);
	}

	/**
	 * A tarefa diária: conferência de saúde e, no dia dele, o resumo semanal.
	 * `weekly` força o resumo. Depois, apaga os updates do Telegram antigos.
	 */
	async runDaily(now: number, weekly?: boolean): Promise<DailyReport> {
		const deps = { notify: notifierFromEnv(this.env), webhookInfo: () => webhookInfoFromEnv(this.env) };
		const report = await runDailyReport(this.env.DB, now, deps, weekly === undefined ? {} : { weekly });
		const updatesPruned = await pruneUpdates(this.env.DB, now - TELEGRAM_UPDATE_TTL_MS);
		const problems = report.problems.map((p) => p.kind);
		const line = { message: 'resumo', sent: report.sent, problems, error: report.error, updatesPruned };
		if (report.error) console.error(line);
		else console.log(line);
		return report;
	}

	/** Checa uma fonte agora, fora da fila. Os alertas saem como numa checagem do Cron. */
	async checkOne(sourceId: number, now: number, origin: CheckOrigin): Promise<CheckReport> {
		const report = await checkSource(this.env.DB, sourceId, now, this.deps());
		logCheck(report, origin, now);
		return report;
	}

	/** Checa a home de uma loja agora, fora da fila. */
	async checkStoreOne(storeId: number, now: number, origin: CheckOrigin): Promise<StoreCheckReport> {
		const report = await checkStore(this.env.DB, storeId, now, this.deps());
		logStoreCheck(report, origin, now);
		return report;
	}

	/**
	 * Lê a página de uma peça sem gravar nada (a prévia do /add). Sem
	 * `adapterId`, o módulo é reconhecido pela página.
	 */
	async preview(url: string, adapterId?: string): Promise<Preview> {
		const adapter = adapterId === undefined ? undefined : getAdapter(adapterId);
		if (adapterId !== undefined && !adapter) throw new Error(`módulo de loja "${adapterId}" não registrado`);
		return previewPage(url, adapter, fetchPage);
	}

	private deps(): Partial<CheckDeps> {
		return { notify: notifierFromEnv(this.env) };
	}
}

/** Quem pediu a checagem: o agendador, um toque ou comando no bot, ou uma rota /dev. */
export type CheckOrigin = 'cron' | 'bot' | 'dev';

// O D1 só guarda o último resultado de cada fonte e de cada loja; o histórico das checagens fica no log.

function logCheck(check: CheckReport, origin: CheckOrigin, now: number) {
	console.log(checkLog(check, origin, now));
	logAlerts({ sourceId: check.sourceId }, check.alerts, origin);
}

function logStoreCheck(check: StoreCheckReport, origin: CheckOrigin, now: number) {
	console.log(storeLog(check, origin, now));
	logAlerts({ storeId: check.storeId }, check.alerts, origin);
	for (const { sourceId, alerts } of check.failingAlerts ?? []) logAlerts({ sourceId }, alerts, origin);
}

/** Uma linha por mensagem; a que não saiu vai como erro, para aparecer no filtro de erros do Observability. */
function logAlerts(subject: { sourceId: number } | { storeId: number }, alerts: AlertReport | undefined, origin: CheckOrigin) {
	if (!alerts) return;
	const line = { message: 'alerta', origin, ...subject, types: alerts.types, error: alerts.error };
	if (alerts.error) console.error(line);
	else console.log(line);
}

function minutesUntil(at: number, now: number): number {
	return Number(((at - now) / 60_000).toFixed(1));
}

function blockLog(block: StoreBlock | undefined, now: number) {
	return block && { streak: block.streak, untilInMin: minutesUntil(block.until, now) };
}

/** O Observability indexa os campos do objeto: dá para filtrar e agrupar por `outcome`, por exemplo. */
function checkLog(check: CheckReport, origin: CheckOrigin, now: number) {
	const {
		sourceId,
		outcome,
		state,
		error,
		snapshotRecorded,
		nextCheckAt,
		storeClosed,
		notifyAttempts,
		missingSizes,
		jump,
		newBaseline,
		storeBlock,
		storeReleased,
		headers,
	} = check;
	const nextCheckInMin = minutesUntil(nextCheckAt, now);
	return {
		message: 'checagem',
		origin,
		sourceId,
		outcome,
		state,
		error,
		snapshotRecorded,
		nextCheckInMin,
		storeClosed,
		notifyAttempts,
		missingSizes,
		jump,
		newBaseline,
		storeBlock: blockLog(storeBlock, now),
		storeReleased,
		headers,
	};
}

function storeLog(check: StoreCheckReport, origin: CheckOrigin, now: number) {
	const { storeId, verdict, reason, linkCount, probe, change, nextCheckAt, storeBlock, storeReleased } = check;
	const nextCheckInMin = nextCheckAt === null ? null : minutesUntil(nextCheckAt, now);
	return {
		message: 'loja',
		origin,
		storeId,
		verdict,
		reason,
		linkCount,
		probe,
		change,
		nextCheckInMin,
		storeBlock: blockLog(storeBlock, now),
		storeReleased,
	};
}

/** O que as rotas HTTP e o bot usam do Checker. Os testes trocam por uma versão que roda no próprio teste. */
export interface CheckerApi {
	checkOne(sourceId: number, now: number, origin: CheckOrigin): Promise<CheckReport>;
	checkStoreOne(storeId: number, now: number, origin: CheckOrigin): Promise<StoreCheckReport>;
	runDue(now: number): Promise<RunReport>;
	runDaily(now: number, weekly?: boolean): Promise<DailyReport>;
	preview(url: string, adapterId?: string): Promise<Preview>;
}

/**
 * Todas as chamadas vão para a mesma instância. A dica `sam` não leva a
 * instância para a América do Sul: segundo a documentação da Cloudflare, um
 * Durable Object com essa dica nasce no leste da América do Norte, e o log de
 * 14/12/2026 mostrou o `checker-sam` em ORD (Chicago). Fica assim porque trocar o
 * nome criaria outra instância sem ganho. A primeira, `checker`, ficou sem uso (o
 * estado fica no D1, nada se perdeu).
 */
export function getChecker(env: { CHECKER: DurableObjectNamespace<Checker> }): DurableObjectStub<Checker> {
	return env.CHECKER.getByName('checker-sam', { locationHint: 'sam' });
}
