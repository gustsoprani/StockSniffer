import { env } from 'cloudflare:workers';
import { type CheckDeps, checkSource } from '../../src/check/check-source';
import { checkStore } from '../../src/check/check-store';
import { type RunReport, runDueChecks } from '../../src/scheduler/run';

/** Uma execução do agendador no próprio teste, com as visitas feitas direto, sem o Checker. */
export function runDue(now: number, deps: Partial<CheckDeps>): Promise<RunReport> {
	return runDueChecks(env.DB, now, {
		source: (id) => checkSource(env.DB, id, now, deps),
		store: (id) => checkStore(env.DB, id, now, deps),
	});
}
