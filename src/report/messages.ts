/** Texto do aviso de saúde e do resumo semanal, no HTML do Telegram. Funções puras. */
import { escapeHtml } from '../alerts/messages';
import { referencePrice } from '../alerts/rules';
import { snapshotForSizes } from '../check/source-state';
import type { SourceWithStore } from '../db/sources';
import type { HeldAlert, Product, Snapshot } from '../db/types';
import { formatBrl } from '../lib/money';
import { dayOfMonthInSaoPaulo, formatDate, formatDateTime } from '../lib/time';
import type { TelegramMessage } from '../telegram/client';
import { ALERT_LABELS, MESSAGE_MAX_LENGTH, OUTCOME_LABELS, activeBlock } from '../telegram/views/common';
import type { HealthProblem } from './health';

/** Aviso com som: só sai quando a conferência diária acha problema. */
export function healthAlertMessage(problems: readonly HealthProblem[]): TelegramMessage {
	const html = ['<b>Robô com problema</b>', ...problems.map(problemLine), '', 'A conferência roda de novo amanhã.'].join('\n');
	return { html: fit(html) };
}

/** O teste que mostra que o Telegram voltou, quando nenhum outro aviso saiu antes. */
export function telegramBackMessage(since: number): TelegramMessage {
	return { html: `O Telegram voltou a aceitar meus avisos. Ele recusou o de ${formatDateTime(since)}.` };
}

export interface WeeklyInput {
	products: readonly Product[];
	sources: readonly SourceWithStore[];
	/** Como cada fonte estava no começo da semana (`getSnapshotsAt`). */
	weekStart: ReadonlyMap<number, Snapshot>;
	problems: readonly HealthProblem[];
	/** Começo da semana. */
	since: number;
}

/** Resumo da semana, silencioso quando não há problema. O primeiro de cada mês lembra do backup do banco. */
export function weeklySummaryMessage(input: WeeklyInput, now: number): TelegramMessage {
	const { products, sources, weekStart, problems, since } = input;
	const active = new Map(products.filter((p) => p.active).map((p) => [p.id, p]));
	const watched = sources.filter((s) => s.active && active.has(s.productId));
	const storeCount = new Set(watched.map((s) => s.storeId)).size;
	const paused = products.length - active.size;

	const lines = [
		`<b>Resumo da semana</b> (${formatDate(since)} a ${formatDate(now)})`,
		`${plural(active.size, 'produto monitorado', 'produtos monitorados')} em ${plural(storeCount, 'loja', 'lojas')}` +
			(paused > 0 ? `, ${plural(paused, 'pausado', 'pausados')}` : '') +
			'.',
	];

	const changes = watched.flatMap((s) => {
		const start = weekStart.get(s.id);
		const change = start ? changeText(snapshotForSizes(start, s.sizeLabel), s) : null;
		return change === null ? [] : [`${productRef(active.get(s.productId)!)} (${escapeHtml(s.store.name)}): ${change}`];
	});
	lines.push('', '<b>Mudanças</b>', ...(changes.length > 0 ? changes : ['Nenhuma mudança de preço ou estoque.']));

	const stores = storeStatuses(watched, now);
	lines.push('', '<b>Lojas</b>', ...(stores.length > 0 ? stores.map((s) => s.line) : ['Nenhuma loja monitorada.']));

	lines.push(
		'',
		...(problems.length > 0
			? ['<b>Problemas</b>', ...problems.map(problemLine)]
			: [allGoodLine(stores.filter((s) => !s.ok).map((s) => s.name))]),
	);
	// O primeiro resumo do mês. O D1 grátis só volta 7 dias atrás, então o backup fica com o dono.
	if (dayOfMonthInSaoPaulo(now) <= 7) lines.push('', 'Backup do mês: rode <code>npm run db:backup</code> na pasta do projeto.');
	const html = fit(lines.join('\n'));
	return problems.length > 0 ? { html } : { html, silent: true };
}

/** Preço de referência e meu tamanho no começo da semana e agora. Nulo sem mudança, ou sem checagem ok. */
function changeText(start: Snapshot, now: SourceWithStore): string | null {
	if (now.priceCents === null || now.available === null) return null;
	const parts: string[] = [];
	const before = referencePrice(start);
	const after = referencePrice({ priceCents: now.priceCents, pixPriceCents: now.pixPriceCents });
	// Pix com Pix, cartão com cartão; se um dos lados não tem Pix, compara o cartão.
	const [from, to, label] =
		before.kind === after.kind
			? [before.cents, after.cents, after.kind === 'pix' ? 'Pix' : 'cartão']
			: [start.priceCents, now.priceCents, 'cartão'];
	if (from !== to) parts.push(`${label} de ${formatBrl(from)} para ${formatBrl(to)}`);
	if (start.available !== now.available) parts.push(now.available ? 'voltou ao estoque' : 'esgotou');
	return parts.length > 0 ? parts.join('; ') : null;
}

/** A conferência do robô não achou nada. Loja fechada, bloqueando ou com falha não é problema dele, mas também não é "tudo em dia". */
function allGoodLine(pending: readonly string[]): string {
	if (pending.length === 0) return 'Tudo em dia: nenhuma fonte parada, nenhum alerta preso e o webhook sem erro.';
	const what = pending.length === 1 ? 'Loja que pede atenção' : 'Lojas que pedem atenção';
	return `O robô está em dia: nenhum alerta preso e o webhook sem erro. ${what}: ${pending.map(escapeHtml).join(', ')}.`;
}

interface StoreStatus {
	name: string;
	line: string;
	/** Aberta, atendendo o robô e sem link com falha. */
	ok: boolean;
}

function storeStatuses(watched: readonly SourceWithStore[], now: number): StoreStatus[] {
	const byStore = new Map<number, SourceWithStore[]>();
	for (const s of watched) byStore.set(s.storeId, [...(byStore.get(s.storeId) ?? []), s]);
	return [...byStore.values()].map((group) => {
		const { store } = group[0];
		const parts = [plural(group.length, 'link', 'links')];
		if (store.status === 'closed') parts.push(`fechada desde ${formatDateTime(store.statusSince)}`);
		const blockedUntil = activeBlock(store, now);
		if (blockedUntil !== null) parts.push(`bloqueando o robô até ${formatDateTime(blockedUntil)}`);
		const checks = group.map((s) => s.lastCheckedAt).filter((at): at is number => at !== null);
		parts.push(checks.length > 0 ? `última checagem ${formatDateTime(Math.max(...checks))}` : 'ainda não checada');
		const failing = group.filter((s) => s.failCount > 0 && s.lastOutcome !== null && s.lastOutcome !== 'ok');
		if (failing.length > 0) {
			const reasons = [...new Set(failing.map((s) => OUTCOME_LABELS[s.lastOutcome!]))].join(', ');
			parts.push(`${failing.length} com falha (${reasons})`);
		}
		const ok = store.status === 'open' && blockedUntil === null && failing.length === 0;
		return { name: store.name, line: `${escapeHtml(store.name)}: ${parts.join(', ')}`, ok };
	});
}

function problemLine(problem: HealthProblem): string {
	switch (problem.kind) {
		case 'stale': {
			const since = problem.lastCheckedAt === null ? 'nunca foi checado' : `sem checagem desde ${formatDateTime(problem.lastCheckedAt)}`;
			return `${productRef(problem.product)} (${escapeHtml(problem.storeName)}): ${since}`;
		}
		case 'undelivered':
			return `${productRef(problem.product)} (${escapeHtml(problem.storeName)}): o alerta não saiu em ${problem.attempts} checagens seguidas; o motivo está no log.`;
		case 'alert_waiting':
			return `${productRef(problem.product)} (${escapeHtml(problem.storeName)}): ${heldAlertText(problem.alert)} não saiu, e ${WAITING_REASONS[problem.reason]}. O robô tenta de novo na próxima leitura da peça.`;
		case 'alert_lost':
			return `${productRef(problem.product)} (${escapeHtml(problem.storeName)}): ${heldAlertText(problem.alert)} não saiu a tempo, e o motivo dele já passou. Confira a peça na loja.`;
		case 'store_unread': {
			const reason = problem.blocked ? ', bloqueando o robô' : '';
			const advice = problem.closed ? 'Para o robô, ela segue fechada; confira se já reabriu.' : 'Confira as peças dela na loja.';
			return `${escapeHtml(problem.storeName)}: sem leitura da loja desde ${formatDateTime(problem.lastReadAt)}${reason}. ${advice}`;
		}
		case 'store_overdue':
			return `${escapeHtml(problem.storeName)}: fechada, com a visita à página inicial atrasada desde ${formatDateTime(problem.dueAt)}. Confira se já reabriu.`;
		case 'closure_unconfirmed':
			return `${productRef(problem.product)} (${escapeHtml(problem.storeName)}): o link redireciona, e não consegui confirmar pela página inicial se a loja fechou. Confira na loja.`;
		case 'source_error':
			return `${productRef(problem.product)} (${escapeHtml(problem.storeName)}): ${problem.failCount} falhas seguidas, a última por erro do robô. O motivo está no log.`;
		case 'store_error':
			return `${escapeHtml(problem.storeName)}: o robô deu erro nas últimas ${problem.errorStreak} visitas à página inicial. O motivo está no log.`;
		case 'still_failing':
			return stillFailingLine(problem);
		case 'webhook_missing':
			return 'O webhook do Telegram não está configurado: os comandos do bot não chegam.';
		case 'webhook_error': {
			const pending =
				problem.pendingUpdateCount > 0 ? ` ${plural(problem.pendingUpdateCount, 'mensagem esperando', 'mensagens esperando')}.` : '';
			return `O Telegram não conseguiu entregar ao webhook em ${formatDateTime(problem.at)}: ${escapeHtml(problem.message)}.${pending}`;
		}
		case 'webhook_unknown':
			return `Não consegui consultar o webhook do Telegram: ${escapeHtml(problem.error)}`;
	}
}

/** "Loja A: 3 peças com falha desde 29/12 às 10:12 (erro de rede)." Com uma peça só, ela aparece pelo nome. */
function stillFailingLine({ storeName, products, since, outcomes }: Extract<HealthProblem, { kind: 'still_failing' }>): string {
	const store = escapeHtml(storeName);
	const who = products.length === 1 ? `${productRef(products[0])} (${store}):` : `${store}: ${products.length} peças`;
	const reasons = outcomes.map((outcome) => OUTCOME_LABELS[outcome]).join(', ');
	return since === null
		? `${who} com falha (${reasons}), e o aviso disso não saiu.`
		: `${who} com falha desde ${formatDateTime(since)} (${reasons}).`;
}

/** Por que o alerta que não saiu está parado. */
const WAITING_REASONS: Record<Extract<HealthProblem, { kind: 'alert_waiting' }>['reason'], string> = {
	closed: 'a loja está fechada',
	blocked: 'a loja está bloqueando o robô',
	failing: 'a última checagem da peça falhou',
};

function heldAlertText({ types, since }: HeldAlert): string {
	return `o aviso de ${formatDateTime(since)} (${types.map((type) => ALERT_LABELS[type]).join(', ')})`;
}

function productRef(product: Pick<Product, 'id' | 'name'>): string {
	return `#${product.id} ${escapeHtml(product.name)}`;
}

function plural(count: number, one: string, many: string): string {
	return `${count} ${count === 1 ? one : many}`;
}

/** Corta o fim de uma mensagem grande demais, para ela sair mesmo assim. */
function fit(html: string): string {
	if (html.length <= MESSAGE_MAX_LENGTH) return html;
	const cut = html.lastIndexOf('\n', MESSAGE_MAX_LENGTH - 20);
	return `${html.slice(0, cut)}\n(mensagem cortada)`;
}
