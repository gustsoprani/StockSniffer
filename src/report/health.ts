/**
 * Saúde do robô: o que a tarefa diária e o sinal de vida conferem. Funções
 * puras; quem chama lê o banco e o webhook e decide o que fazer com os problemas.
 *
 * Não repete o que já tem alerta próprio: fonte falhando (na 3ª falha seguida)
 * e loja fechada. Pega o que hoje passaria em silêncio: fonte que o agendador
 * deixou de checar, loja fechada que ele deixou de visitar, alerta que o
 * Telegram recusa toda vez, que ficou preso ou que perdeu o motivo antes de
 * sair, webhook do Telegram com erro e loja, aberta ou fechada, que o robô não
 * consegue ler há horas (STORE_UNREAD_ALERT_MS), quase sempre por bloqueio.
 * Também o link que redireciona quando a home não responde: sem ela, a suspeita
 * de loja fechada não vira falha nem alerta.
 */
import { HEALTH_OVERDUE_MS, HEALTH_STALE_MS, HEALTH_WEBHOOK_ERROR_WINDOW_MS, NOTIFY_RETRY_MAX, STORE_UNREAD_ALERT_MS } from '../config';
import type { SourceStore, SourceWithStore } from '../db/sources';
import type { HeldAlert, Product } from '../db/types';
import type { WebhookInfo } from '../telegram/client';

export type HealthProblem =
	| {
			kind: 'stale';
			product: Pick<Product, 'id' | 'name'>;
			storeName: string;
			/** Nulo se a fonte nunca foi checada. */
			lastCheckedAt: number | null;
	  }
	| {
			/** O alerta da fonte não saiu em `NOTIFY_RETRY_MAX` checagens seguidas ou mais. */
			kind: 'undelivered';
			product: Pick<Product, 'id' | 'name'>;
			storeName: string;
			attempts: number;
	  }
	| {
			/** O alerta não saiu e não tem quando tentar de novo: a loja fechou ou bloqueia o robô, ou a página está com falha. */
			kind: 'alert_waiting';
			product: Pick<Product, 'id' | 'name'>;
			storeName: string;
			alert: HeldAlert;
			reason: 'closed' | 'blocked' | 'failing';
	  }
	| {
			/** O motivo do alerta acabou antes de ele sair. Depois de contado, some da fonte (`clearLostAlerts`). */
			kind: 'alert_lost';
			product: Pick<Product, 'id' | 'name'>;
			storeName: string;
			sourceId: number;
			alert: HeldAlert;
	  }
	| {
			/** Loja com fonte monitorada sem nenhuma leitura há mais de STORE_UNREAD_ALERT_MS. */
			kind: 'store_unread';
			storeName: string;
			lastReadAt: number;
			/** A loja está bloqueando o robô agora. */
			blocked: boolean;
			/** A loja está dada como fechada, e o robô não consegue ver se reabriu. */
			closed: boolean;
	  }
	| {
			/** Loja fechada com a visita à home vencida há mais de HEALTH_OVERDUE_MS: o robô não veria a reabertura. */
			kind: 'store_overdue';
			storeName: string;
			dueAt: number;
	  }
	| {
			/** O link redireciona, e a home não deixou confirmar se a loja fechou. */
			kind: 'closure_unconfirmed';
			product: Pick<Product, 'id' | 'name'>;
			storeName: string;
	  }
	| { kind: 'webhook_missing' }
	| { kind: 'webhook_error'; message: string; at: number; pendingUpdateCount: number }
	| { kind: 'webhook_unknown'; error: string };

/** O webhook, ou o erro da consulta quando o Telegram não respondeu. */
export type WebhookStatus = { info: WebhookInfo } | { error: string };

export interface HealthInput {
	products: readonly Product[];
	sources: readonly SourceWithStore[];
	webhook: WebhookStatus;
}

export function assessHealth({ products, sources, webhook }: HealthInput, now: number): HealthProblem[] {
	return [...assessChecks({ products, sources }, now), ...webhookProblems(webhook, now)];
}

/** Só o que o banco mostra: as checagens e os alertas, sem consultar o Telegram. */
export function assessChecks({ products, sources }: Pick<HealthInput, 'products' | 'sources'>, now: number): HealthProblem[] {
	const problems: HealthProblem[] = [];
	const activeProducts = new Map(products.filter((p) => p.active).map((p) => [p.id, p]));
	for (const s of sources) {
		const product = activeProducts.get(s.productId);
		if (!product || !s.active) continue;
		problems.push(...heldAlerts(s, { id: product.id, name: product.name }));
		// Daqui em diante, só fonte que o agendador deveria estar checando: de loja aberta que não está bloqueando o
		// robô. Enquanto a contagem de bloqueio não zera, as fontes da loja esperam de propósito.
		if (s.store.status !== 'open' || s.store.blockStreak > 0) continue;
		const lastCheck = s.lastCheckedAt ?? s.createdAt;
		if (s.nextCheckAt < now - HEALTH_OVERDUE_MS || lastCheck < now - HEALTH_STALE_MS) {
			problems.push({
				kind: 'stale',
				product: { id: product.id, name: product.name },
				storeName: s.store.name,
				lastCheckedAt: s.lastCheckedAt,
			});
		}
		if (s.lastOutcome === 'store_closed' && homeUnanswered(s.store)) {
			problems.push({ kind: 'closure_unconfirmed', product: { id: product.id, name: product.name }, storeName: s.store.name });
		}
	}
	const stores = watchedStores(sources, activeProducts);
	problems.push(...overdueStores(stores, now), ...unreadStores(stores, now));
	return problems;
}

/**
 * Os alertas da fonte que não saíram. Com a loja aberta e a página lida, o
 * agendador ainda está tentando, e só vira problema na NOTIFY_RETRY_MAX-ésima
 * falha. Nos outros casos não há checagem que tente de novo, então basta um.
 */
function heldAlerts(s: SourceWithStore, product: Pick<Product, 'id' | 'name'>): HealthProblem[] {
	const problems: HealthProblem[] = [];
	const about = { product, storeName: s.store.name };
	if (s.lostAlert) problems.push({ kind: 'alert_lost', ...about, sourceId: s.id, alert: s.lostAlert });
	const away = s.store.status === 'closed' ? 'closed' : s.store.blockStreak > 0 ? 'blocked' : null;
	if (away === null && s.notifyAttempts >= NOTIFY_RETRY_MAX) {
		problems.push({ kind: 'undelivered', ...about, attempts: s.notifyAttempts });
	} else if (s.pendingAlert && (away !== null || s.lastOutcome !== 'ok')) {
		problems.push({ kind: 'alert_waiting', ...about, alert: s.pendingAlert, reason: away ?? 'failing' });
	}
	return problems;
}

/** Lojas com pelo menos uma fonte monitorada, uma vez cada. */
function watchedStores(sources: readonly SourceWithStore[], activeProducts: ReadonlyMap<number, Product>): SourceStore[] {
	const stores = new Map<number, SourceStore>();
	for (const s of sources) {
		if (s.active && activeProducts.has(s.productId)) stores.set(s.store.id, s.store);
	}
	return [...stores.values()];
}

/** Lojas fechadas que o agendador deixou de visitar. A que bloqueia o robô só vence no fim da espera. */
function overdueStores(stores: readonly SourceStore[], now: number): HealthProblem[] {
	return stores.flatMap(({ name, status, nextCheckAt, blockedUntil }) => {
		if (status !== 'closed' || nextCheckAt === null) return [];
		const dueAt = Math.max(nextCheckAt, blockedUntil ?? 0);
		return dueAt < now - HEALTH_OVERDUE_MS ? [{ kind: 'store_overdue' as const, storeName: name, dueAt }] : [];
	});
}

/**
 * A última visita à home não disse se a loja está aberta (bloqueio, rede ou
 * 5xx). Suspeita que ainda espera a primeira visita não conta: ela costuma se
 * resolver no minuto seguinte.
 */
function homeUnanswered({ lastCheckedAt, homeCheckedAt }: SourceWithStore['store']): boolean {
	return lastCheckedAt !== null && (homeCheckedAt === null || lastCheckedAt > homeCheckedAt);
}

/**
 * Lojas monitoradas que não respondem ao robô há mais de
 * STORE_UNREAD_ALERT_MS. Na loja fechada, quem responde é a home, checada a
 * cada 15 min; sem resposta, o robô não veria a reabertura. Loja sem
 * `lastReadAt` fica de fora: antes da primeira leitura depois da v2.10 não dá
 * para saber desde quando.
 */
function unreadStores(stores: readonly SourceStore[], now: number): HealthProblem[] {
	return stores
		.filter((st) => st.lastReadAt !== null && st.lastReadAt < now - STORE_UNREAD_ALERT_MS)
		.map((st) => ({
			kind: 'store_unread',
			storeName: st.name,
			lastReadAt: st.lastReadAt!,
			blocked: st.blockStreak > 0,
			closed: st.status === 'closed',
		}));
}

function webhookProblems(webhook: WebhookStatus, now: number): HealthProblem[] {
	if ('error' in webhook) return [{ kind: 'webhook_unknown', error: webhook.error }];
	const { info } = webhook;
	if (info.url === '') return [{ kind: 'webhook_missing' }];
	if (info.lastErrorAt !== null && info.lastErrorAt >= now - HEALTH_WEBHOOK_ERROR_WINDOW_MS) {
		return [
			{
				kind: 'webhook_error',
				message: info.lastErrorMessage ?? 'sem descrição',
				at: info.lastErrorAt,
				pendingUpdateCount: info.pendingUpdateCount,
			},
		];
	}
	return [];
}
