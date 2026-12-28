/**
 * Saúde do robô: o que a tarefa diária confere. Função pura; quem chama lê o
 * banco e o webhook e decide o que fazer com os problemas.
 *
 * Não repete o que já tem alerta próprio: fonte falhando (na 3ª falha
 * seguida), loja fechada e loja bloqueando o robô. Pega o que hoje passaria em
 * silêncio: fonte que o agendador deixou de checar, alerta que o Telegram recusa
 * toda vez, webhook do Telegram com erro e loja, aberta ou fechada, que o robô
 * não consegue ler há mais de um dia (o alerta de loja bloqueada sai uma vez por
 * episódio; este lembra todo dia). Também o link que redireciona quando a home
 * não responde: sem ela, a suspeita de loja fechada não vira falha nem alerta.
 */
import { HEALTH_OVERDUE_MS, HEALTH_STALE_MS, HEALTH_WEBHOOK_ERROR_WINDOW_MS, NOTIFY_RETRY_MAX, STORE_UNREAD_ALERT_MS } from '../config';
import type { SourceWithStore } from '../db/sources';
import type { Product } from '../db/types';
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
	const problems: HealthProblem[] = [];
	const activeProducts = new Map(products.filter((p) => p.active).map((p) => [p.id, p]));
	for (const s of sources) {
		const product = activeProducts.get(s.productId);
		// Só fonte que o agendador deveria estar checando: ativa, de produto ativo e de loja aberta que não está
		// bloqueando o robô. Enquanto a contagem de bloqueio não zera, as fontes da loja esperam de propósito.
		if (!product || !s.active || s.store.status !== 'open' || s.store.blockStreak > 0) continue;
		const lastCheck = s.lastCheckedAt ?? s.createdAt;
		if (s.nextCheckAt < now - HEALTH_OVERDUE_MS || lastCheck < now - HEALTH_STALE_MS) {
			problems.push({
				kind: 'stale',
				product: { id: product.id, name: product.name },
				storeName: s.store.name,
				lastCheckedAt: s.lastCheckedAt,
			});
		}
		if (s.notifyAttempts >= NOTIFY_RETRY_MAX) {
			problems.push({
				kind: 'undelivered',
				product: { id: product.id, name: product.name },
				storeName: s.store.name,
				attempts: s.notifyAttempts,
			});
		}
		if (s.lastOutcome === 'store_closed' && homeUnanswered(s.store)) {
			problems.push({ kind: 'closure_unconfirmed', product: { id: product.id, name: product.name }, storeName: s.store.name });
		}
	}
	problems.push(...unreadStores(sources, activeProducts, now));
	problems.push(...webhookProblems(webhook, now));
	return problems;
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
 * Lojas com pelo menos uma fonte monitorada que não respondem ao robô há mais
 * de STORE_UNREAD_ALERT_MS. Na loja fechada, quem responde é a home, checada a
 * cada 15 min; sem resposta, o robô não veria a reabertura. Loja sem
 * `lastReadAt` fica de fora: antes da primeira leitura depois da v2.10 não dá
 * para saber desde quando.
 */
function unreadStores(sources: readonly SourceWithStore[], activeProducts: ReadonlyMap<number, Product>, now: number): HealthProblem[] {
	const stores = new Map<number, SourceWithStore['store']>();
	for (const s of sources) {
		if (s.active && activeProducts.has(s.productId)) stores.set(s.store.id, s.store);
	}
	return [...stores.values()]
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
