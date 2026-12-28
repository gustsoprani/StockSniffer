import {
	CHECK_INTERVAL_MS,
	CLOSED_STORE_INTERVAL_MS,
	FAILURE_BACKOFF_MAX_MS,
	FAILURE_BACKOFF_START_MS,
	INTERVAL_JITTER,
	JUMP_RECHECK_MS,
	LOW_STOCK_INTERVAL_MS,
	LOW_STOCK_THRESHOLD,
	NOTIFY_RETRY_MAX,
	NOTIFY_RETRY_START_MS,
	REMOVED_BACKOFF_MAX_MS,
	SOLD_OUT_INTERVAL_MS,
	STORE_BLOCK_MAX_MS,
} from '../config';
import type { Outcome, SourceState } from '../db/types';

/** O que decide a próxima checagem: o estado do meu tamanho, ou as falhas seguidas, já contando a atual. */
export type CheckSummary = { outcome: 'ok'; state: SourceState } | { outcome: Exclude<Outcome, 'ok'>; failCount: number };

/**
 * Intervalo até a próxima checagem, antes da variação aleatória (seção 7.1 do
 * PROJETO.md). `soldOutIntervalMs` e `checkIntervalMs` vêm do módulo da loja, quando ele define.
 */
export function baseInterval(summary: CheckSummary, soldOutIntervalMs = SOLD_OUT_INTERVAL_MS, checkIntervalMs = CHECK_INTERVAL_MS): number {
	switch (summary.outcome) {
		case 'ok': {
			const { available, stock } = summary.state;
			if (!available) return soldOutIntervalMs;
			if (stock !== null && stock <= LOW_STOCK_THRESHOLD) return LOW_STOCK_INTERVAL_MS;
			return checkIntervalMs;
		}
		// Não é falha da fonte: quem decide é o estado da loja.
		case 'store_closed':
			return CLOSED_STORE_INTERVAL_MS;
		case 'product_removed':
			return backoff(summary.failCount, REMOVED_BACKOFF_MAX_MS);
		// Bloqueado pela loja (`failCount` é a contagem da loja, v2.7): voltar antes do intervalo normal só insiste
		// mais. A espera começa nele (1 h na Shopify, 30 min no padrão) e dobra até o teto de 2 h (v2.10).
		case 'blocked': {
			const start = Math.max(FAILURE_BACKOFF_START_MS, checkIntervalMs);
			return backoff(summary.failCount, Math.max(STORE_BLOCK_MAX_MS, start), start);
		}
		default:
			return backoff(summary.failCount, FAILURE_BACKOFF_MAX_MS);
	}
}

function backoff(failCount: number, maxMs: number, startMs = FAILURE_BACKOFF_START_MS): number {
	const doublings = Math.max(failCount, 1) - 1;
	return Math.min(startMs * 2 ** doublings, maxMs);
}

/** Aplica a variação de ±INTERVAL_JITTER. `random` devolve um número em [0, 1), como o Math.random. */
export function withJitter(intervalMs: number, random: () => number): number {
	return Math.round(intervalMs * (1 + INTERVAL_JITTER * (2 * random() - 1)));
}

/** Quando a fonte deve ser checada de novo. */
export function nextCheckAt(
	summary: CheckSummary,
	now: number,
	random: () => number,
	soldOutIntervalMs?: number,
	checkIntervalMs?: number,
): number {
	return now + withJitter(baseInterval(summary, soldOutIntervalMs, checkIntervalMs), random);
}

/**
 * Próxima checagem depois de um alerta que não saiu, na tentativa `attempts`
 * (1 na primeira). Até NOTIFY_RETRY_MAX, volta logo (2 min, dobrando), sem
 * passar de `normalAt`, a checagem que a fonte teria sem a falha. Depois, fica
 * em `normalAt`. Se o Telegram pediu para esperar (`retryAfterMs`), espera
 * pelo menos isso.
 */
export function notifyRetryAt(attempts: number, normalAt: number, now: number, random: () => number, retryAfterMs?: number): number {
	const quick = attempts <= NOTIFY_RETRY_MAX ? now + withJitter(NOTIFY_RETRY_START_MS * 2 ** (attempts - 1), random) : normalAt;
	const at = Math.min(quick, normalAt);
	return retryAfterMs === undefined ? at : Math.max(at, now + retryAfterMs);
}

/**
 * Fim da espera de uma loja que bloqueou o robô, na tentativa `streak` (1 na
 * primeira). A espera começa no intervalo normal do módulo (`checkIntervalMs`)
 * e dobra até o teto de 2 h (STORE_BLOCK_MAX_MS); se a loja pediu mais
 * (`askedMs`, do Retry-After), espera o que ela pediu, até 6 h.
 */
export function storeBlockedUntil(
	streak: number,
	now: number,
	random: () => number,
	checkIntervalMs?: number,
	askedMs: number | null = null,
): number {
	const backoffAt = nextCheckAt({ outcome: 'blocked', failCount: streak }, now, random, undefined, checkIntervalMs);
	return askedMs === null ? backoffAt : Math.max(backoffAt, now + Math.min(askedMs, FAILURE_BACKOFF_MAX_MS));
}

/** Segunda leitura de um salto de valor (v2.6) ou de uma grade com ids novos (v2.20): 2 a 3 min depois. */
export function jumpRecheckAt(now: number, random: () => number): number {
	return now + withJitter(JUMP_RECHECK_MS, random);
}

/**
 * Espera pedida pela loja no header `Retry-After` (segundos ou data HTTP), em
 * ms a partir de `now`. Sem header, ou com valor inválido ou no passado, `null`.
 */
export function retryAfterMs(value: string | undefined, now: number): number | null {
	if (!value) return null;
	const trimmed = value.trim();
	const ms = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - now;
	return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** Próxima checagem da home de uma loja fechada, ou de uma home que não deu para avaliar. */
export function nextStoreCheckAt(now: number, random: () => number): number {
	return now + withJitter(CLOSED_STORE_INTERVAL_MS, random);
}
