/**
 * Sinal de vida: de tempos em tempos, o agendador chama um vigia externo
 * (healthchecks.io), que manda e-mail quando a chamada para de chegar ou chega
 * como falha. A conferência diária roda no próprio robô e avisa pelo Telegram,
 * então ela fica muda justamente quando um dos dois para.
 */
import { HEARTBEAT_EVERY_MINUTES, HEARTBEAT_TIMEOUT_MS } from '../config';
import { listProducts } from '../db/products';
import { listSourcesWithStore } from '../db/sources';
import { errorMessage } from '../lib/error';
import { type HealthProblem, assessChecks } from './health';

export interface HeartbeatEnv {
	DB: D1Database;
	/** Endereço do vigia. Fica em secret, porque quem tem ele consegue fingir que o robô está vivo. Sem ele, não há sinal de vida. */
	HEALTHCHECK_URL?: string;
}

/**
 * Os problemas que viram falha no vigia, com o texto de cada um: só a contagem,
 * sem loja nem peça, porque o corpo fica guardado num serviço de terceiros. Os
 * outros não são defeito do robô: loja que bloqueia ou que não responde pede
 * espera, e a conferência diária já fala dela.
 */
const FAILURES: Partial<Record<HealthProblem['kind'], string>> = {
	stale: 'link sem checagem',
	store_overdue: 'loja fechada sem visita',
	undelivered: 'link com alerta que não saiu',
	source_error: 'link com erro do robô',
	store_error: 'loja com erro do robô',
};

/** Uma linha por tipo de falha, como "link sem checagem: 2". Vazia quando está tudo em dia. */
export function heartbeatFailures(problems: readonly HealthProblem[]): string[] {
	return Object.entries(FAILURES).flatMap(([kind, label]) => {
		const count = problems.filter((p) => p.kind === kind).length;
		return count > 0 ? [`${label}: ${count}`] : [];
	});
}

/** O agendador roda a cada minuto; o vigia só é chamado nos minutos múltiplos de HEARTBEAT_EVERY_MINUTES. */
export function isHeartbeatMinute(now: number): boolean {
	return new Date(now).getUTCMinutes() % HEARTBEAT_EVERY_MINUTES === 0;
}

/**
 * Confere as checagens e chama o vigia. Devolve se achou falha, para a próxima
 * chamada saber. A falha só vai para o vigia quando a conferência anterior
 * também achou (`failedBefore`): logo depois de um bloqueio ou de uma
 * reabertura, os links da loja ficam vencidos por alguns minutos, até a fila andar.
 * `telegramDown` também conta como falha: a última mensagem não saiu. Igual ao
 * `dailyStuck`: a conferência diária falhou mais de uma vez, e só o vigia pode contar.
 *
 * Nada aqui lança erro: o vigia fora do ar não pode atrapalhar as checagens.
 */
export async function sendHeartbeat(
	env: HeartbeatEnv,
	now: number,
	{ failedBefore, telegramDown, dailyStuck }: { failedBefore: boolean; telegramDown: boolean; dailyStuck: boolean },
): Promise<boolean> {
	if (!env.HEALTHCHECK_URL) return false;
	let failed = failedBefore;
	try {
		const [products, sources] = await Promise.all([listProducts(env.DB), listSourcesWithStore(env.DB)]);
		const failures = [
			...heartbeatFailures(assessChecks({ products, sources }, now)),
			...(telegramDown ? ['o Telegram não aceitou a última mensagem'] : []),
			...(dailyStuck ? ['a conferência diária não saiu'] : []),
		];
		failed = failures.length > 0;
		if (failed) console.warn({ message: 'sinal de vida', failures, reported: failedBefore });
		await ping(env.HEALTHCHECK_URL, failed && failedBefore, failed ? failures.join('\n') : 'em dia');
	} catch (e) {
		console.error({ message: 'sinal de vida', error: errorMessage(e) });
	}
	return failed;
}

/** Os erros daqui vão para o log, então nenhum traz o endereço do vigia. */
async function ping(url: string, failed: boolean, body: string): Promise<void> {
	// Sem AbortSignal.timeout: num Durable Object, o evento só termina quando aquele timer dispara.
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), HEARTBEAT_TIMEOUT_MS);
	let status: number;
	let reply: string;
	try {
		const response = await fetch(failed ? `${url}/fail` : url, { method: 'POST', body, signal: controller.signal });
		status = response.status;
		reply = (await response.text()).trim();
	} catch {
		throw new Error(controller.signal.aborted ? `o vigia não respondeu em ${HEARTBEAT_TIMEOUT_MS} ms` : 'falha de rede ao chamar o vigia');
	} finally {
		clearTimeout(timer);
	}
	// O vigia responde 200 também para endereço que não existe e para chamada demais; nesses casos, o corpo traz o motivo.
	if (status !== 200 || reply !== 'OK') throw new Error(`o vigia respondeu ${status}: ${reply.slice(0, 100)}`);
}
