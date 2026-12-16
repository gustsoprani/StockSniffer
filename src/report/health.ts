/**
 * Saúde do robô: o que a tarefa diária confere. Função pura; quem chama lê o
 * banco e o webhook e decide o que fazer com os problemas.
 *
 * Não repete o que já tem alerta próprio: fonte falhando (na 3ª falha
 * seguida), loja fechada e loja bloqueando o robô. Pega o que hoje passaria em silêncio: fonte que o
 * agendador deixou de checar, alerta que o Telegram recusa toda vez e webhook do
 * Telegram com erro.
 */
import { HEALTH_OVERDUE_MS, HEALTH_STALE_MS, HEALTH_WEBHOOK_ERROR_WINDOW_MS, NOTIFY_RETRY_MAX } from '../config';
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
	}
	problems.push(...webhookProblems(webhook, now));
	return problems;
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
