import { DurableObject } from 'cloudflare:workers';
import { type CheckReport, checkSource } from '../check/check-source';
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
		for (const { sourceId, message } of report.errors) console.error(`checagem da fonte ${sourceId} falhou: ${message}`);
		return report;
	}

	/** Checa uma fonte agora, fora da fila. */
	async checkOne(sourceId: number, now: number): Promise<CheckReport> {
		return checkSource(this.env.DB, sourceId, now);
	}
}

/** Todas as chamadas vão para a mesma instância. */
export function getChecker(env: { CHECKER: DurableObjectNamespace<Checker> }): DurableObjectStub<Checker> {
	return env.CHECKER.getByName('checker');
}
