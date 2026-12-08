import { DurableObject } from 'cloudflare:workers';
import { type CheckReport, checkSource } from '../check/check-source';
import { type StoreCheckReport, checkStore } from '../check/check-store';
import { type RunReport, runDueChecks } from './run';

/**
 * Executa as checagens. É um Durable Object por causa do limite de CPU: no
 * plano grátis, cada chamada a um Durable Object tem 30 s de CPU, e o Worker,
 * 10 ms (seção 9 do PROJETO.md). Não usa armazenamento próprio; o estado fica
 * no D1.
 */
export class Checker extends DurableObject<Env> {
	/** Uma execução do agendador. */
	async runDue(now: number): Promise<RunReport> {
		const report = await runDueChecks(this.env.DB, now);
		// O D1 só guarda o último resultado de cada fonte; o histórico das checagens fica no log.
		for (const store of report.stores) console.log(storeLog(store, now));
		for (const check of report.checked) console.log(checkLog(check, now));
		for (const { subject, id, message } of report.errors) {
			console.error(`checagem da ${subject === 'store' ? 'loja' : 'fonte'} ${id} falhou: ${message}`);
		}
		return report;
	}

	/** Checa uma fonte agora, fora da fila. */
	async checkOne(sourceId: number, now: number): Promise<CheckReport> {
		return checkSource(this.env.DB, sourceId, now);
	}

	/** Checa a home de uma loja agora, fora da fila. */
	async checkStoreOne(storeId: number, now: number): Promise<StoreCheckReport> {
		return checkStore(this.env.DB, storeId, now);
	}
}

function minutesUntil(at: number, now: number): number {
	return Number(((at - now) / 60_000).toFixed(1));
}

/** O Observability indexa os campos do objeto: dá para filtrar e agrupar por `outcome`, por exemplo. */
function checkLog(check: CheckReport, now: number) {
	const { sourceId, outcome, state, error, snapshotRecorded, nextCheckAt, storeClosed } = check;
	const nextCheckInMin = minutesUntil(nextCheckAt, now);
	return { message: 'checagem', sourceId, outcome, state, error, snapshotRecorded, nextCheckInMin, storeClosed };
}

function storeLog(check: StoreCheckReport, now: number) {
	const { storeId, verdict, reason, linkCount, change, nextCheckAt } = check;
	const nextCheckInMin = nextCheckAt === null ? null : minutesUntil(nextCheckAt, now);
	return { message: 'loja', storeId, verdict, reason, linkCount, change, nextCheckInMin };
}

/** Todas as chamadas vão para a mesma instância. */
export function getChecker(env: { CHECKER: DurableObjectNamespace<Checker> }): DurableObjectStub<Checker> {
	return env.CHECKER.getByName('checker');
}
