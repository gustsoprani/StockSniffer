/** Respostas dos comandos de um produto: /status, /historico, /checar, /remover e a escolha do produto. Funções puras. */
import { escapeHtml, sizeReadingsText } from '../../alerts/messages';
import type { CheckReport } from '../../check/check-source';
import { mySizeReadings, snapshotForSizes } from '../../check/source-state';
import type { PriceHistory } from '../../db/snapshots';
import type { SourceWithStore } from '../../db/sources';
import type { AlertType, Product, Snapshot } from '../../db/types';
import { formatAmount, formatBrl } from '../../lib/money';
import { sizeLabelText, splitSizeLabel } from '../../lib/size-label';
import { formatDate, formatDateTime, formatMoment } from '../../lib/time';
import { type PickableCommand, cancelRemoveButton, pickButton, removeButton } from '../callbacks';
import type { TelegramMessage } from '../client';
import {
	ALERT_LABELS,
	OUTCOME_LABELS,
	type ProductView,
	activeBlock,
	capitalize,
	isScheduled,
	mySizesText,
	nextVisitAt,
	pricesText,
	productButtons,
	productTitle,
	sizeText,
} from './common';

export function helpMessage(): TelegramMessage {
	const html = [
		'<b>Comandos</b>',
		'/add: cadastra uma peça pelo link da loja (ou só cole o link)',
		'/lista: painel dos produtos; toque num deles para ver o cartão',
		'/status: detalhes de um produto, com foto',
		'/historico: últimos registros de preço e estoque',
		'/checar: checa agora',
		'/alvo: define o preço-alvo (off tira)',
		'/tamanhos: troca os tamanhos vigiados',
		'/pausar e /retomar',
		'/remover: apaga o produto e o histórico',
		'/cancelar: desiste de uma pergunta do bot',
		'',
		'Sem o id, o bot mostra os produtos para escolher. Com ele, vai direto: /status 1, /alvo 1 189,90.',
	].join('\n');
	return { html };
}

/** "Qual produto?", com um botão por produto que roda o comando. */
export function pickProductMessage(command: PickableCommand, products: readonly Product[], omitted: number): TelegramMessage {
	const lines = [`Qual produto para o /${command}?`];
	if (omitted > 0)
		lines.push(`Mais ${omitted} ficaram de fora; para eles, use /${command} &lt;id&gt; (o id aparece ao abrir a peça no /lista).`);
	return { html: lines.join('\n'), buttons: products.map((p) => [pickButton(command, p)]) };
}

export function productStatusMessage(
	view: ProductView,
	activeAlerts: ReadonlyMap<number, ReadonlySet<AlertType>>,
	now: number,
): TelegramMessage {
	return withPhoto(view, { html: statusHtml(view, activeAlerts, now), buttons: productButtons(view) });
}

/**
 * O texto do /status, que o cartão do painel também usa. O estoque vem antes do
 * preço, que é o que se abre o cartão para ver. Com um link só, a loja, o
 * tamanho e o preço-alvo ficam numa linha.
 */
export function statusHtml(view: ProductView, activeAlerts: ReadonlyMap<number, ReadonlySet<AlertType>>, now: number): string {
	const { product, sources } = view;
	const single = sources.length === 1;
	const summary = [
		...(single ? [sourceName(sources[0])] : []),
		product.targetPriceCents === null ? 'sem preço-alvo' : `alvo ${formatBrl(product.targetPriceCents)}`,
		...(product.active ? [] : ['pausado']),
	];
	const lines = [productTitle(product), summary.join(' · ')];
	for (const s of sources) lines.push('', ...(single ? [] : [sourceName(s)]), ...sourceLines(product, s, activeAlerts.get(s.id), now));
	if (sources.length === 0) lines.push('', 'Nenhuma fonte cadastrada.');
	return lines.join('\n');
}

function sourceName(s: SourceWithStore): string {
	return `<b>${escapeHtml(s.store.name)}</b> · ${escapeHtml(sizeLabelText(s.sizeLabel))}${s.active ? '' : ' · fonte pausada'}`;
}

/** O estado de um link: problemas da loja, estoque e preços, e as checagens. */
function sourceLines(product: Product, s: SourceWithStore, alerts: ReadonlySet<AlertType> | undefined, now: number): string[] {
	const lines: string[] = [];
	if (s.store.status === 'closed') lines.push(`Loja fechada desde ${formatDateTime(s.store.statusSince)}`);
	const blockedUntil = activeBlock(s.store, now);
	if (blockedUntil !== null) lines.push(storeBlockedLine(blockedUntil, s.store.blockStreak, s.store.lastReadAt));
	if (s.priceCents !== null) {
		lines.push(
			`<b>${capitalize(escapeHtml(mySizesText(s.available ?? false, s.stock, s.mySizes)))}</b>`,
			capitalize(pricesText({ priceCents: s.priceCents, pixPriceCents: s.pixPriceCents })),
		);
		if (s.listPriceCents !== null) lines.push(`De ${formatBrl(s.listPriceCents)}`);
		const anchor = anchorPrice(s);
		if (anchor) lines.push(`Preço de referência: ${anchor}`);
	}
	if (lines.length > 0) lines.push('');
	lines.push(checksLine(product, s, now));
	if (s.lastOutcome !== null && s.lastOutcome !== 'ok' && s.lastError) lines.push(`Erro: ${escapeHtml(s.lastError.message)}`);
	if (alerts && alerts.size > 0) lines.push(`Alertas ativos: ${[...alerts].map((t) => ALERT_LABELS[t]).join(', ')}`);
	return lines;
}

/**
 * A âncora da queda de preço, do mesmo tipo do preço de referência. Nula antes
 * da primeira checagem e quando é igual ao preço de agora, que já está no cartão.
 */
function anchorPrice(s: SourceWithStore): string | null {
	const [current, anchor, kind] =
		s.pixPriceCents !== null ? [s.pixPriceCents, s.anchorPixCents, 'no Pix'] : [s.priceCents, s.anchorCardCents, 'no cartão'];
	return anchor === null || anchor === current ? null : `${formatBrl(anchor)} ${kind}`;
}

function storeBlockedLine(until: number, streak: number, lastReadAt: number | null): string {
	const attempts = streak === 1 ? '1 tentativa bloqueada' : `${streak} tentativas seguidas bloqueadas`;
	const lastRead = lastReadAt === null ? '' : `; última leitura em ${formatDateTime(lastReadAt)}`;
	return `Loja bloqueando o robô até ${formatDateTime(until)} (${attempts}${lastRead})`;
}

/** `Checada às 17:08 · próxima às 17:38`; com a última tentativa sem leitura, diz o que houve. */
function checksLine(product: Product, s: SourceWithStore, now: number): string {
	const next = nextVisitAt(s);
	const parts = [lastCheckText(s, now)];
	if (isScheduled(product, s)) parts.push(next <= now ? 'próxima na fila agora' : `próxima ${formatMoment(next, now)}`);
	return parts.join(' · ');
}

function lastCheckText(s: SourceWithStore, now: number): string {
	if (s.lastCheckedAt === null || s.lastOutcome === null) return 'Ainda não checada';
	const at = formatMoment(s.lastCheckedAt, now);
	if (s.lastOutcome === 'ok') return `Checada ${at}`;
	const failures = s.failCount === 0 ? '' : s.failCount === 1 ? ', 1 falha' : `, ${s.failCount} falhas seguidas`;
	return `Última tentativa ${at}: ${OUTCOME_LABELS[s.lastOutcome]}${failures}`;
}

/** A foto da primeira fonte que tem uma. O Telegram baixa pela URL; se não conseguir, a mensagem sai só com o texto. */
function withPhoto(view: ProductView, message: TelegramMessage): TelegramMessage {
	const photoUrl = photoOf(view);
	return photoUrl ? { ...message, photoUrl } : message;
}

export function photoOf(view: ProductView): string | undefined {
	return view.sources.find((s) => s.imageUrl !== null)?.imageUrl ?? undefined;
}

export interface SourceHistory {
	source: SourceWithStore;
	/** Do mais novo para o mais antigo. */
	snapshots: Snapshot[];
	/** Há registros mais antigos que ficaram de fora de `snapshots`. */
	truncated: boolean;
	lowest: PriceHistory;
}

/** Períodos por fonte no histórico. */
const HISTORY_MAX_PERIODS = 10;

interface HistoryPeriod {
	/** Tamanhos e preços, como aparecem na tela. */
	state: string;
	/** Um registro do período, só com os meus tamanhos. */
	seen: Snapshot;
	from: number;
	to: number;
}

/**
 * Junta os registros seguidos que mostram a mesma coisa. Compara o texto da
 * tela, e não o registro: a mudança num tamanho que não é meu não abre período.
 */
function historyPeriods(snapshots: readonly Snapshot[], sizeLabel: string): HistoryPeriod[] {
	const periods: HistoryPeriod[] = [];
	for (const snap of snapshots) {
		const seen = snapshotForSizes(snap, sizeLabel);
		const state = `${snapshotSizesText(seen, sizeLabel)} · ${pricesText(seen)}`;
		const last = periods.at(-1);
		if (last?.state === state) last.from = snap.checkedAt;
		else periods.push({ state, seen, from: snap.checkedAt, to: snap.checkedAt });
	}
	return periods;
}

/**
 * `26/12 a 29/12`, ou a data com a hora em que começou, quando acabou no mesmo
 * dia. `ongoing`: é assim que a peça está agora, e o período ainda não acabou.
 */
function periodText({ from, to }: HistoryPeriod, { startUnknown, ongoing }: { startUnknown: boolean; ongoing: boolean }): string {
	if (startUnknown) return `até ${formatDate(to)}`;
	const sameDay = formatDate(from) === formatDate(to);
	if (ongoing) return `desde ${sameDay ? formatDateTime(from) : formatDate(from)}`;
	return sameDay ? formatDateTime(from) : `${formatDate(from)} a ${formatDate(to)}`;
}

/** O histórico numa tabela por link. O `html` traz os mesmos dados em linhas, para se o Telegram recusar a tabela. */
export function historyMessage(product: Product, histories: readonly SourceHistory[]): TelegramMessage {
	const title = `<b>Histórico: #${product.id} ${escapeHtml(product.name)}</b>`;
	const lines = [title];
	const blocks = [paragraph(title)];
	for (const { source, snapshots, truncated, lowest } of histories) {
		const name = `<b>${escapeHtml(source.store.name)}</b> · ${escapeHtml(sizeLabelText(source.sizeLabel))}`;
		lines.push('', name);
		blocks.push(paragraph(name));
		const periods = historyPeriods(snapshots, source.sizeLabel);
		// Pausada, com a loja fechada ou falhando, a peça não está sendo lida, e o último registro não diz como ela está agora.
		const readNow = isScheduled(product, source) && source.failCount === 0;
		const shown = periods.slice(0, HISTORY_MAX_PERIODS).map((period, i) => ({
			...period,
			// O período mais antigo da leitura pode ter começado antes dela.
			when: periodText(period, { startUnknown: truncated && i === periods.length - 1, ongoing: readNow && i === 0 }),
		}));
		if (shown.length === 0) {
			lines.push('Sem registros ainda.');
			blocks.push(paragraph('Sem registros ainda.'));
		} else {
			lines.push(...shown.map(({ when, state }) => `${when} · ${state}`));
			blocks.push(historyTable(shown, source.sizeLabel));
		}
		const lowestParts = [
			...(lowest.lowestPixCents !== null ? [`Pix ${formatBrl(lowest.lowestPixCents)}`] : []),
			...(lowest.lowestCardCents !== null ? [`cartão ${formatBrl(lowest.lowestCardCents)}`] : []),
		];
		if (lowestParts.length > 0) {
			const text = `Menor preço: ${lowestParts.join(' · ')}`;
			lines.push('', text);
			blocks.push(paragraph(text));
		}
	}
	if (histories.length === 0) lines.push('', 'Nenhuma fonte cadastrada.');
	const hasTable = histories.some(({ snapshots }) => snapshots.length > 0);
	return { html: lines.join('\n'), ...(hasTable && { richHtml: blocks.join('') }) };
}

function paragraph(html: string): string {
	return `<p>${html}</p>`;
}

/**
 * Uma linha por período. Os preços ficam à direita, para os centavos alinharem,
 * e sem o "R$", para a linha caber no celular. Loja sem preço no Pix não ganha a coluna.
 */
function historyTable(periods: ReadonlyArray<{ when: string; seen: Snapshot }>, sizeLabel: string): string {
	const hasPix = periods.some(({ seen }) => seen.pixPriceCents !== null);
	const row = (tag: 'th' | 'td', [when, stock, pix, card]: readonly [string, string, string, string]) => {
		const cell = (html: string, align: 'left' | 'right') => `<${tag} align="${align}">${html}</${tag}>`;
		return `<tr>${cell(when, 'left')}${cell(stock, 'left')}${hasPix ? cell(pix, 'right') : ''}${cell(card, 'right')}</tr>`;
	};
	const body = periods.map(({ when, seen }) => {
		const pix = seen.pixPriceCents === null ? '-' : formatAmount(seen.pixPriceCents);
		return row('td', [when, stockCell(seen, sizeLabel), pix, formatAmount(seen.priceCents)]);
	});
	return `<table compact striped>${row('th', ['Período', 'Estoque', 'Pix', 'Cartão'])}${body.join('')}</table>`;
}

/** Com mais de um tamanho meu, um por linha dentro da célula. */
function stockCell(snap: Snapshot, sizeLabel: string): string {
	if (splitSizeLabel(sizeLabel).length === 1) return shortStock(snap);
	return mySizeReadings(snap.sizes, sizeLabel)
		.map((size) => `${escapeHtml(size.label)} ${shortStock(size)}`)
		.join('<br>');
}

function shortStock({ available, stock }: Pick<Snapshot, 'available' | 'stock'>): string {
	if (!available) return 'esgotado';
	return stock === null ? 'disponível' : `${stock} un.`;
}

/** O histórico guarda a grade da página: com mais de um tamanho meu, mostra cada um. */
function snapshotSizesText(snap: Snapshot, sizeLabel: string): string {
	if (splitSizeLabel(sizeLabel).length === 1) return sizeText(snap.available, snap.stock);
	return escapeHtml(sizeReadingsText(mySizeReadings(snap.sizes, sizeLabel)));
}

/** Resultado de uma fonte no /checar e no Checar do painel. */
export type SourceCheck =
	| { source: SourceWithStore; report: CheckReport }
	| { source: SourceWithStore; skipped: 'store_closed' }
	/** Outra fonte da mesma loja acabou de ser bloqueada neste toque; `until` é o fim da espera. */
	| { source: SourceWithStore; skipped: 'store_blocked'; until: number }
	| { source: SourceWithStore; error: string };

export function checkResultMessage(product: Product, checks: readonly SourceCheck[]): TelegramMessage {
	return { html: [`<b>Checagem: #${product.id} ${escapeHtml(product.name)}</b>`, ...checkResultLines(checks)].join('\n') };
}

/** O que o cartão não mostra: a checagem que falhou, o salto que espera a segunda leitura e o alerta que não saiu. */
export function checkProblemLines(checks: readonly SourceCheck[]): string[] {
	return checks.length === 0
		? checkResultLines(checks)
		: checks.filter((check) => !checkSettled(check)).flatMap((check) => checkResultLines([check]));
}

/** A leitura deu certo e já vale. */
function checkSettled(check: SourceCheck): boolean {
	if (!('report' in check)) return false;
	const { outcome, jump, alerts } = check.report;
	return outcome === 'ok' && jump?.confirmed !== false && !alerts?.error;
}

/** Uma linha por fonte (mais o erro do alerta, se houver). */
function checkResultLines(checks: readonly SourceCheck[]): string[] {
	const lines: string[] = [];
	for (const check of checks) {
		const store = escapeHtml(check.source.store.name);
		if ('skipped' in check && check.skipped === 'store_blocked') {
			lines.push(`${store}: não visitada, a loja acabou de bloquear o robô. Próxima tentativa em ${formatDateTime(check.until)}.`);
		} else if ('skipped' in check) {
			lines.push(`${store}: loja fechada desde ${formatDateTime(check.source.store.statusSince)}. A home é checada a cada 15 min.`);
		} else if ('error' in check) {
			lines.push(`${store}: a checagem falhou (${escapeHtml(check.error)}).`);
		} else {
			lines.push(`${store}: ${escapeHtml(reportSummary(check.report))}`);
			if (check.report.alerts?.error) lines.push(`O alerta não saiu: ${escapeHtml(check.report.alerts.error)}`);
		}
	}
	if (checks.length === 0) lines.push('Nenhuma fonte ativa para checar.');
	return lines;
}

function reportSummary(report: CheckReport): string {
	const next = `Próxima checagem: ${formatDateTime(report.nextCheckAt)}.`;
	if (report.outcome === 'ok' && report.state) {
		// Salto de valor esperando a segunda leitura: o que aparece aqui ainda não foi gravado.
		const pending = report.jump?.confirmed === false ? ' (mudança grande, a confirmar)' : '';
		return `${mySizesText(report.state.available, report.state.stock, report.state.sizes)} · ${pricesText(report.state)}${pending}. ${next}`;
	}
	const detail = report.error ? ` (${report.error.message})` : '';
	return `${OUTCOME_LABELS[report.outcome]}${detail}. ${next}`;
}

export function removeConfirmMessage(product: Product): TelegramMessage {
	return {
		html: [
			`<b>Remover #${product.id} ${escapeHtml(product.name)}?</b>`,
			'Apaga o produto, as fontes, o histórico e os alertas. Não dá para desfazer.',
		].join('\n'),
		buttons: [[removeButton(product.id), cancelRemoveButton(product.id)]],
	};
}
