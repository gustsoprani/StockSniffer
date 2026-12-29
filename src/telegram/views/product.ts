/** Respostas dos comandos de um produto: /status, /historico, /checar, /remover e a escolha do produto. Funções puras. */
import { escapeHtml, sizeReadingsText } from '../../alerts/messages';
import type { CheckReport } from '../../check/check-source';
import { mySizeReadings, snapshotForSizes } from '../../check/source-state';
import type { PriceHistory } from '../../db/snapshots';
import type { SourceWithStore } from '../../db/sources';
import type { AlertType, Product, Snapshot } from '../../db/types';
import { formatBrl } from '../../lib/money';
import { sizeLabelText, splitSizeLabel } from '../../lib/size-label';
import { formatDate, formatDateTime } from '../../lib/time';
import { type PickableCommand, cancelRemoveButton, pickButton, removeButton } from '../callbacks';
import type { TelegramMessage } from '../client';
import {
	ALERT_LABELS,
	OUTCOME_LABELS,
	type ProductView,
	activeBlock,
	isScheduled,
	mySizesText,
	nextVisitAt,
	pricesText,
	productButtons,
	productLine,
	productTitle,
	sizeText,
	when,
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

/** O texto do /status, que o cartão do painel também usa. */
export function statusHtml(view: ProductView, activeAlerts: ReadonlyMap<number, ReadonlySet<AlertType>>, now: number): string {
	const { product, sources } = view;
	const lines = [productTitle(product), productLine(product), `Cadastrado em ${formatDateTime(product.createdAt)}`];
	for (const s of sources) {
		lines.push('', `<b>${escapeHtml(s.store.name)}</b> · ${escapeHtml(sizeLabelText(s.sizeLabel))}${s.active ? '' : ' · fonte pausada'}`);
		if (s.store.status === 'closed') lines.push(`Loja fechada desde ${formatDateTime(s.store.statusSince)}`);
		const blockedUntil = activeBlock(s.store, now);
		if (blockedUntil !== null) lines.push(storeBlockedLine(blockedUntil, s.store.blockStreak, s.store.lastReadAt));
		if (s.priceCents !== null) {
			if (s.pixPriceCents !== null) lines.push(`Pix: ${formatBrl(s.pixPriceCents)}`);
			lines.push(`Cartão: ${formatBrl(s.priceCents)}`);
			if (s.listPriceCents !== null) lines.push(`De: ${formatBrl(s.listPriceCents)}`);
			const anchor = anchorPrice(s);
			if (anchor) lines.push(`Preço de referência: ${anchor}`);
			lines.push(
				s.mySizes ? `Meus tamanhos: ${escapeHtml(sizeReadingsText(s.mySizes))}` : `Meu tamanho: ${sizeText(s.available ?? false, s.stock)}`,
			);
		}
		lines.push(lastCheckLine(s));
		if (s.lastOutcome !== null && s.lastOutcome !== 'ok' && s.lastError) lines.push(`Erro: ${escapeHtml(s.lastError.message)}`);
		if (isScheduled(product, s)) lines.push(`Próxima checagem: ${when(nextVisitAt(s), now)}`);
		const alerts = activeAlerts.get(s.id);
		if (alerts && alerts.size > 0) lines.push(`Alertas ativos: ${[...alerts].map((t) => ALERT_LABELS[t]).join(', ')}`);
	}
	if (sources.length === 0) lines.push('', 'Nenhuma fonte cadastrada.');
	return lines.join('\n');
}

/** A âncora da queda de preço, do mesmo tipo do preço de referência. Nula antes da primeira checagem. */
function anchorPrice(s: SourceWithStore): string | null {
	if (s.pixPriceCents !== null) return s.anchorPixCents === null ? null : `${formatBrl(s.anchorPixCents)} no Pix`;
	return s.anchorCardCents === null ? null : `${formatBrl(s.anchorCardCents)} no cartão`;
}

function storeBlockedLine(until: number, streak: number, lastReadAt: number | null): string {
	const attempts = streak === 1 ? '1 tentativa bloqueada' : `${streak} tentativas seguidas bloqueadas`;
	const lastRead = lastReadAt === null ? '' : `; última leitura em ${formatDateTime(lastReadAt)}`;
	return `Loja bloqueando o robô até ${formatDateTime(until)} (${attempts}${lastRead})`;
}

function lastCheckLine(s: SourceWithStore): string {
	if (s.lastCheckedAt === null || s.lastOutcome === null) return 'Ainda não checada';
	const failures = s.failCount === 0 ? '' : s.failCount === 1 ? ', 1 falha' : `, ${s.failCount} falhas seguidas`;
	return `Última checagem: ${formatDateTime(s.lastCheckedAt)} (${OUTCOME_LABELS[s.lastOutcome]}${failures})`;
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
		else periods.push({ state, from: snap.checkedAt, to: snap.checkedAt });
	}
	return periods;
}

/** `26/12 a 29/12`, ou a data com a hora em que começou, quando acabou no mesmo dia. */
function periodText({ from, to }: HistoryPeriod, startUnknown: boolean): string {
	if (startUnknown) return `até ${formatDate(to)}`;
	return formatDate(from) === formatDate(to) ? formatDateTime(from) : `${formatDate(from)} a ${formatDate(to)}`;
}

export function historyMessage(product: Product, histories: readonly SourceHistory[]): TelegramMessage {
	const lines = [`<b>Histórico: #${product.id} ${escapeHtml(product.name)}</b>`];
	for (const { source, snapshots, truncated, lowest } of histories) {
		lines.push('', `<b>${escapeHtml(source.store.name)}</b> · ${escapeHtml(sizeLabelText(source.sizeLabel))}`);
		if (snapshots.length === 0) lines.push('Sem registros ainda.');
		const periods = historyPeriods(snapshots, source.sizeLabel);
		for (const [i, period] of periods.slice(0, HISTORY_MAX_PERIODS).entries()) {
			// O período mais antigo da leitura pode ter começado antes dela.
			lines.push(`${periodText(period, truncated && i === periods.length - 1)} · ${period.state}`);
		}
		const lowestParts = [
			...(lowest.lowestPixCents !== null ? [`Pix ${formatBrl(lowest.lowestPixCents)}`] : []),
			...(lowest.lowestCardCents !== null ? [`cartão ${formatBrl(lowest.lowestCardCents)}`] : []),
		];
		if (lowestParts.length > 0) lines.push('', `Menor preço desde o início: ${lowestParts.join(' · ')}`);
	}
	if (histories.length === 0) lines.push('', 'Nenhuma fonte cadastrada.');
	return { html: lines.join('\n') };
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

/** Uma linha por fonte (mais o erro do alerta, se houver), igual no /checar e no cartão do painel. */
export function checkResultLines(checks: readonly SourceCheck[]): string[] {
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
