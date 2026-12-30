/**
 * Saúde do robô: o que a tarefa diária e o sinal de vida conferem. Funções
 * puras; quem chama lê o banco e o webhook e decide o que fazer com os problemas.
 *
 * Pega o que passaria em silêncio:
 * - fonte que o agendador deixou de checar e loja fechada que ele deixou de visitar;
 * - visita que para num erro do próprio robô, várias vezes seguidas;
 * - alerta que o Telegram recusa toda vez, que ficou preso ou que perdeu o motivo antes de sair;
 * - webhook do Telegram com erro;
 * - loja, aberta ou fechada, que o robô não consegue ler há horas, quase sempre por bloqueio;
 * - link que redireciona quando a home não responde: sem ela, a suspeita de loja fechada não vira falha nem alerta;
 * - falha de página que continua um dia depois do alerta dela, que sai uma vez só.
 *
 * Loja fechada tem alerta próprio e não se repete aqui.
 */
import {
	HEALTH_OVERDUE_MS,
	HEALTH_STALE_MS,
	HEALTH_WEBHOOK_ERROR_WINDOW_MS,
	NOTIFY_RETRY_MAX,
	ROBOT_ERROR_ALERT_AT,
	SOURCE_FAILING_ALERT_AT,
	SOURCE_FAILING_REMIND_MS,
	STORE_UNREAD_ALERT_MS,
} from '../config';
import type { SourceStore, SourceWithStore } from '../db/sources';
import type { HeldAlert, Outcome, Product } from '../db/types';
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
	| {
			/** As últimas checagens da fonte falharam, e a última parou num erro do robô. */
			kind: 'source_error';
			product: Pick<Product, 'id' | 'name'>;
			storeName: string;
			failCount: number;
	  }
	| {
			/** As últimas visitas à página inicial da loja pararam num erro do robô. */
			kind: 'store_error';
			storeName: string;
			errorStreak: number;
	  }
	| {
			/** Peças da loja cuja página falha há mais de SOURCE_FAILING_REMIND_MS, ou cujo alerta de falha não saiu. */
			kind: 'still_failing';
			storeName: string;
			products: Array<Pick<Product, 'id' | 'name'>>;
			/** A hora do alerta mais antigo; nula se nenhum saiu. */
			since: number | null;
			outcomes: PageFailure[];
	  }
	| { kind: 'webhook_missing' }
	| { kind: 'webhook_error'; message: string; at: number; pendingUpdateCount: number }
	| { kind: 'webhook_unknown'; error: string };

/**
 * Falhas que são da página ou da rede. Produto fora do ar fica de fora: há loja
 * que tira a página do ar ao esgotar, e isso pode durar semanas.
 */
const PAGE_FAILURES = ['module_broken', 'unknown_page', 'network_error'] as const;
type PageFailure = (typeof PAGE_FAILURES)[number];

function isPageFailure(outcome: Outcome | null): outcome is PageFailure {
	return (PAGE_FAILURES as readonly (Outcome | null)[]).includes(outcome);
}

/** O webhook, ou o erro da consulta quando o Telegram não respondeu. */
export type WebhookStatus = { info: WebhookInfo } | { error: string };

export interface HealthInput {
	products: readonly Product[];
	sources: readonly SourceWithStore[];
	webhook: WebhookStatus;
	/** Desde quando cada fonte tem o alerta de fonte com problema ativo. */
	failingSince: ReadonlyMap<number, number>;
}

/** A conferência diária: tudo do sinal de vida e o que pede um lembrete por dia. */
export function assessHealth({ products, sources, webhook, failingSince }: HealthInput, now: number): HealthProblem[] {
	return [
		...assessChecks({ products, sources }, now),
		...lastingFailures({ products, sources, failingSince }, now),
		...webhookProblems(webhook, now),
	];
}

/** O que o sinal de vida confere a cada 10 minutos: só as checagens e os alertas, sem consultar o Telegram. */
export function assessChecks({ products, sources }: Pick<HealthInput, 'products' | 'sources'>, now: number): HealthProblem[] {
	const problems: HealthProblem[] = [];
	const watched = watchedSources(products, sources);
	for (const { s, product } of watched) {
		problems.push(...heldAlerts(s, product));
		// Daqui em diante, só fonte que o agendador deveria estar checando.
		if (!isChecked(s.store)) continue;
		const lastCheck = s.lastCheckedAt ?? s.createdAt;
		if (s.nextCheckAt < now - HEALTH_OVERDUE_MS || lastCheck < now - HEALTH_STALE_MS) {
			problems.push({ kind: 'stale', product, storeName: s.store.name, lastCheckedAt: s.lastCheckedAt });
		}
		if (s.lastOutcome === 'store_closed' && homeUnanswered(s.store)) {
			problems.push({ kind: 'closure_unconfirmed', product, storeName: s.store.name });
		}
		if (s.lastOutcome === 'robot_error' && s.failCount >= ROBOT_ERROR_ALERT_AT) {
			problems.push({ kind: 'source_error', product, storeName: s.store.name, failCount: s.failCount });
		}
	}
	// Uma vez por loja, com quantas fontes ela tiver.
	const stores = [...new Map(watched.map(({ s }) => [s.store.id, s.store])).values()];
	problems.push(...overdueStores(stores, now), ...failingStores(stores), ...unreadStores(stores, now));
	return problems;
}

interface WatchedSource {
	s: SourceWithStore;
	product: Pick<Product, 'id' | 'name'>;
}

/** As fontes monitoradas: ativas e de produto ativo. */
function watchedSources(products: readonly Product[], sources: readonly SourceWithStore[]): WatchedSource[] {
	const active = new Map(products.filter((p) => p.active).map(({ id, name }) => [id, { id, name }]));
	return sources.flatMap((s) => {
		const product = active.get(s.productId);
		return product && s.active ? [{ s, product }] : [];
	});
}

/**
 * O agendador checa as fontes da loja: ela está aberta e não bloqueia o robô.
 * Enquanto a contagem de bloqueio não zera, as fontes esperam de propósito.
 */
function isChecked(store: SourceStore): boolean {
	return store.status === 'open' && store.blockStreak === 0;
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

/**
 * Falhas de página que já tiveram alerta há mais de SOURCE_FAILING_REMIND_MS e
 * continuam, uma linha por loja. Sem alerta ativo, ninguém foi avisado, e a
 * falha entra na hora. A loja sem nenhuma leitura há horas já tem a linha dela.
 */
function lastingFailures(
	{ products, sources, failingSince }: Pick<HealthInput, 'products' | 'sources' | 'failingSince'>,
	now: number,
): HealthProblem[] {
	const byStore = new Map<number, Extract<HealthProblem, { kind: 'still_failing' }>>();
	for (const { s, product } of watchedSources(products, sources)) {
		if (!isPageFailure(s.lastOutcome) || s.failCount < SOURCE_FAILING_ALERT_AT || !isChecked(s.store) || isUnread(s.store, now)) continue;
		const since = failingSince.get(s.id) ?? null;
		if (since !== null && since > now - SOURCE_FAILING_REMIND_MS) continue;
		const problem = byStore.get(s.store.id) ?? { kind: 'still_failing', storeName: s.store.name, products: [], since: null, outcomes: [] };
		if (!problem.products.some((p) => p.id === product.id)) problem.products.push(product);
		if (!problem.outcomes.includes(s.lastOutcome)) problem.outcomes.push(s.lastOutcome);
		if (since !== null) problem.since = Math.min(since, problem.since ?? since);
		byStore.set(s.store.id, problem);
	}
	return [...byStore.values()];
}

/** Lojas cuja visita para num erro do robô várias vezes seguidas: ele não veria a loja fechar nem reabrir. */
function failingStores(stores: readonly SourceStore[]): HealthProblem[] {
	return stores.flatMap(({ name, errorStreak }) =>
		errorStreak >= ROBOT_ERROR_ALERT_AT ? [{ kind: 'store_error' as const, storeName: name, errorStreak }] : [],
	);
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
 * A loja não responde ao robô há mais de STORE_UNREAD_ALERT_MS. Sem
 * `lastReadAt`, não dá para saber desde quando: ela ainda não teve a primeira leitura.
 */
function isUnread({ lastReadAt }: SourceStore, now: number): boolean {
	return lastReadAt !== null && lastReadAt < now - STORE_UNREAD_ALERT_MS;
}

/**
 * Lojas monitoradas que não respondem ao robô há horas. Na loja fechada, quem
 * responde é a home, checada a cada 15 min; sem resposta, o robô não veria a reabertura.
 */
function unreadStores(stores: readonly SourceStore[], now: number): HealthProblem[] {
	return stores
		.filter((st) => isUnread(st, now))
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
