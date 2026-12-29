/** Texto das respostas aos comandos, no HTML do Telegram. Funções puras. */
import { escapeHtml, sizeReadingsText } from '../alerts/messages';
import type { CheckReport } from '../check/check-source';
import { mySizeReadings, snapshotForSizes } from '../check/source-state';
import { LIST_PAGE_SIZE } from '../config';
import type { ClassifiedFailure } from '../check/classify';
import type { AddDraft, PendingAction, SizeOption } from '../db/pending';
import type { PriceHistory } from '../db/snapshots';
import type { SourceWithStore } from '../db/sources';
import type { AlertType, Outcome, Product, SizeReading, Snapshot, Source, SourceState, Store } from '../db/types';
import { formatBrl } from '../lib/money';
import { isOneSizeLabel, sizeLabelText, splitSizeLabel } from '../lib/size-label';
import { formatDateTime } from '../lib/time';
import {
	type PickableCommand,
	addCancelButton,
	addDoneButton,
	addSizeButton,
	addSkipButton,
	cancelRemoveButton,
	changeCancelButton,
	changeDoneButton,
	changeSizeButton,
	changeSizesButton,
	dismissButton,
	openStoreButton,
	panelButton,
	panelListButton,
	pauseButton,
	pickButton,
	removeButton,
	resumeButton,
} from './callbacks';
import type { InlineButton, TelegramMessage } from './client';

/** Limite de uma mensagem. O Telegram conta o texto sem as tags, então medir o HTML deixa folga. */
export const MESSAGE_MAX_LENGTH = 4096;

export interface ProductView {
	product: Product;
	sources: SourceWithStore[];
}

export const OUTCOME_LABELS: Record<Outcome, string> = {
	ok: 'ok',
	store_closed: 'loja fechada',
	product_removed: 'produto fora do ar',
	blocked: 'robô bloqueado',
	module_broken: 'o módulo não conseguiu ler a página',
	unknown_page: 'página desconhecida',
	network_error: 'erro de rede',
	suspect: 'leitura que não bate com a anterior',
};

export const ALERT_LABELS: Record<AlertType, string> = {
	target_price: 'preço-alvo',
	price_drop: 'queda de preço',
	restock: 'reposição',
	low_stock: 'estoque baixo',
	cheapest_source: 'fonte mais barata',
	source_failing: 'fonte com problema',
	store_closed: 'loja fechada',
	store_reopened: 'loja reabriu',
	size_missing: 'tamanho sumido da página',
	new_baseline: 'leitura nova como base',
	store_blocked: 'loja bloqueando o robô',
};

export function text(plain: string): TelegramMessage {
	return { html: escapeHtml(plain) };
}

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

/** Quantas páginas o painel tem e qual delas mostrar: a pedida, ou a última, se a lista encolheu desde o toque. */
export function listPage(total: number, page: number): { page: number; pages: number } {
	const pages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
	return { page: Math.min(Math.max(page, 0), pages - 1), pages };
}

/**
 * Uma página do painel do /lista: o estado de cada produto, um botão por
 * produto e a navegação. Tudo o que se toca nele edita a mesma mensagem.
 */
export function listPageMessage(views: readonly ProductView[], requestedPage: number, now: number): TelegramMessage {
	if (views.length === 0) return { html: 'Nenhum produto cadastrado.', buttons: [[panelListButton('Atualizar', 0)]] };
	const { page, pages } = listPage(views.length, requestedPage);
	const shown = views.slice(page * LIST_PAGE_SIZE, (page + 1) * LIST_PAGE_SIZE);
	const count = views.length === 1 ? '1 produto' : `${views.length} produtos`;
	const header = pages > 1 ? `<b>${count}</b> · página ${page + 1} de ${pages}` : `<b>${count}</b>`;
	const blocks = shown.map(({ product, sources }) =>
		[
			`${productTitle(product)}${product.active ? '' : ' · pausado'}`,
			...sources.map((s) => `${escapeHtml(s.store.name)}: ${sourceSummary(s, now)}`),
		].join('\n'),
	);
	const nav = [
		...(page > 0 ? [panelListButton('‹ Anterior', page - 1)] : []),
		panelListButton('Atualizar', page),
		...(page < pages - 1 ? [panelListButton('Próxima ›', page + 1)] : []),
	];
	return {
		html: [header, ...blocks].join('\n\n'),
		buttons: [...shown.map(({ product }) => [panelButton(`#${product.id} ${product.name}`, 'card', product.id, page)]), nav],
	};
}

/**
 * O cartão do produto no painel: o texto do /status, a foto como prévia de
 * link (para a mensagem continuar editável) e as ações. Com `checks` (depois
 * do Checar), o resultado da checagem vem no topo, para o toque ter resposta
 * mesmo quando nada muda.
 */
export function panelCardMessage(
	view: ProductView,
	activeAlerts: ReadonlyMap<number, ReadonlySet<AlertType>>,
	page: number,
	now: number,
	checks?: readonly SourceCheck[],
): TelegramMessage {
	const { product, sources } = view;
	const id = product.id;
	const buttons: InlineButton[][] = [
		...rows(
			sources.map((s): InlineButton => ({ text: sources.length === 1 ? 'Abrir na loja' : `Abrir na ${s.store.name}`, url: s.url })),
			2,
		),
		[panelButton('Checar', 'check', id, page), panelButton('Histórico', 'history', id, page)],
		[panelButton(product.active ? 'Pausar' : 'Retomar', 'toggle', id, page), panelButton('Remover', 'remove', id, page)],
		[panelListButton('‹ Voltar', page)],
	];
	const previewUrl = photoOf(view);
	const result = checks ? [`<b>Checado agora</b> (${formatDateTime(now)})`, ...checkResultLines(checks), ''] : [];
	const html = [...result, statusHtml(view, activeAlerts, now)].join('\n');
	return { html, buttons, ...(previewUrl && { previewUrl }) };
}

/** O histórico no painel, com o Voltar para o cartão. */
export function panelHistoryMessage(product: Product, histories: readonly SourceHistory[], page: number): TelegramMessage {
	return { ...historyMessage(product, histories), buttons: [[panelButton('‹ Voltar', 'card', product.id, page)]] };
}

/** A confirmação da remoção no painel. Cancelar volta para o cartão. */
export function panelRemoveMessage(product: Product, page: number): TelegramMessage {
	return {
		html: removeConfirmMessage(product).html,
		buttons: [[panelButton('Remover', 'confirm_remove', product.id, page), panelButton('Cancelar', 'card', product.id, page)]],
	};
}

export function productStatusMessage(
	view: ProductView,
	activeAlerts: ReadonlyMap<number, ReadonlySet<AlertType>>,
	now: number,
): TelegramMessage {
	return withPhoto(view, { html: statusHtml(view, activeAlerts, now), buttons: productButtons(view) });
}

/** O texto do /status, que o cartão do painel também usa. */
function statusHtml(view: ProductView, activeAlerts: ReadonlyMap<number, ReadonlySet<AlertType>>, now: number): string {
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

/** "Qual produto?", com um botão por produto que roda o comando. */
export function pickProductMessage(command: PickableCommand, products: readonly Product[], omitted: number): TelegramMessage {
	const lines = [`Qual produto para o /${command}?`];
	if (omitted > 0) lines.push(`Mais ${omitted} ficaram de fora; para eles, use /${command} &lt;id&gt; (o /lista mostra os ids).`);
	return { html: lines.join('\n'), buttons: products.map((p) => [pickButton(command, p)]) };
}

export interface SourceHistory {
	source: SourceWithStore;
	/** Do mais novo para o mais antigo. */
	snapshots: Snapshot[];
	lowest: PriceHistory;
}

export function historyMessage(product: Product, histories: readonly SourceHistory[]): TelegramMessage {
	const lines = [
		`<b>Histórico: #${product.id} ${escapeHtml(product.name)}</b>`,
		'Entram as mudanças de preço e do meu tamanho, e um registro por dia.',
	];
	for (const { source, snapshots, lowest } of histories) {
		lines.push('', `<b>${escapeHtml(source.store.name)}</b> · ${escapeHtml(sizeLabelText(source.sizeLabel))}`);
		if (snapshots.length === 0) lines.push('Sem registros ainda.');
		for (const snap of snapshots) {
			const seen = snapshotForSizes(snap, source.sizeLabel);
			lines.push(`${formatDateTime(snap.checkedAt)} · ${snapshotSizesText(seen, source.sizeLabel)} · ${pricesText(seen)}`);
		}
		const lowestParts = [
			...(lowest.lowestPixCents !== null ? [`Pix ${formatBrl(lowest.lowestPixCents)}`] : []),
			...(lowest.lowestCardCents !== null ? [`cartão ${formatBrl(lowest.lowestCardCents)}`] : []),
		];
		if (lowestParts.length > 0) lines.push(`Menor preço desde o início: ${lowestParts.join(' · ')}`);
	}
	if (histories.length === 0) lines.push('', 'Nenhuma fonte cadastrada.');
	return { html: lines.join('\n') };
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

export function removeConfirmMessage(product: Product): TelegramMessage {
	return {
		html: [
			`<b>Remover #${product.id} ${escapeHtml(product.name)}?</b>`,
			'Apaga o produto, as fontes, o histórico e os alertas. Não dá para desfazer.',
		].join('\n'),
		buttons: [[removeButton(product.id), cancelRemoveButton(product.id)]],
	};
}

/** Prévia do /add: foto, nome, preços e um botão por tamanho, que marca e desmarca. */
export function addPreviewMessage(draft: AddDraft, productName: string): TelegramMessage {
	const html = `${addPreviewHeader(draft, productName)}\n\nMarque o seu tamanho (pode ser mais de um) e toque em Continuar.`;
	return withDraftPhoto(draft, { html, buttons: addSizeButtons(draft, []) });
}

/** Prévia da peça de tamanho único, que já traz a pergunta do preço-alvo. */
export function addOneSizeMessage(draft: AddDraft, productName: string, state: SourceState): TelegramMessage {
	const question = addTargetQuestion(draft.token, draft.snapshot.sizes[0].label, state);
	return withDraftPhoto(draft, { ...question, html: `${addPreviewHeader(draft, productName)}\n\n${question.html}` });
}

function withDraftPhoto({ snapshot }: AddDraft, message: TelegramMessage): TelegramMessage {
	return snapshot.imageUrl ? { ...message, photoUrl: snapshot.imageUrl } : message;
}

/** Nome da peça, loja e preços. */
function addPreviewHeader(draft: AddDraft, productName: string): string {
	const { snapshot } = draft;
	const prices = [pricesText({ priceCents: snapshot.priceCents, pixPriceCents: snapshot.pixPriceCents ?? null })];
	// Preço por tamanho: o do produto é o mais barato, e o do tamanho escolhido aparece na pergunta do alvo.
	if (snapshot.sizes.some((s) => s.priceCents !== undefined)) prices[0] = `a partir de ${prices[0]}`;
	if (snapshot.listPriceCents !== undefined) prices.push(`De ${formatBrl(snapshot.listPriceCents)}`);
	return `<b>${escapeHtml(productName)}</b>\n${escapeHtml(draft.storeName)} · ${prices.join(' · ')}`;
}

/** Botões da prévia, com ✓ nos tamanhos marcados. */
export function addSizeButtons({ snapshot, token }: AddDraft, selected: readonly number[]): InlineButton[][] {
	const sizeButtons = snapshot.sizes.map((size, i) =>
		addSizeButton(token, i, `${selected.includes(i) ? '✓ ' : ''}${sizeButtonText(size)}`),
	);
	return [...rows(sizeButtons, SIZE_BUTTONS_PER_ROW), [addDoneButton(token), addCancelButton(token)]];
}

export function addTargetQuestion(token: string, sizeLabel: string, state: SourceState): TelegramMessage {
	return {
		html: [
			`${escapeHtml(capitalize(sizeLabelText(sizeLabel)))}: ${sizesText(sizeLabel, state)} · ${pricesText(state)}.`,
			'Qual o preço-alvo? O bot avisa quando o preço (no Pix, se a loja tiver) chegar nele. Mande o valor, como 189,90, ou toque em Pular.',
		].join('\n'),
		buttons: [[addSkipButton(token), addCancelButton(token)]],
	};
}

/** Fim do /add: o cartão do produto, sem a foto, que já veio na prévia. */
export function addedMessage(view: ProductView, now: number, onTarget: boolean): TelegramMessage {
	const lines = ['Cadastrado.', productBlock(view, now)];
	if (onTarget) lines.push('O preço já está no alvo.');
	return { html: lines.join('\n'), buttons: productButtons(view) };
}

/** O link é de uma peça que já está no banco. Peça de tamanho único não tem o que trocar. */
export function alreadyRegisteredMessage(product: Product, source: Source): TelegramMessage {
	const message = text(
		`Essa peça já está cadastrada: #${product.id} ${product.name}, ${sizeLabelText(source.sizeLabel)}. O /status ${product.id} mostra os detalhes.`,
	);
	return isOneSizeLabel(source.sizeLabel) ? message : { ...message, buttons: [[changeSizesButton(source.id), dismissButton()]] };
}

type SizeChange = Pick<Extract<PendingAction, { kind: 'change_sizes' }>, 'token' | 'sizes' | 'selected'>;

/** A troca de tamanhos: os vigiados hoje e um botão por tamanho da última leitura, com os de hoje já marcados. */
export function changeSizesMessage(product: Product, source: SourceWithStore, change: SizeChange, readAt: number): TelegramMessage {
	const html = [
		productTitle(product),
		`${escapeHtml(source.store.name)} · hoje: ${escapeHtml(sizeLabelText(source.sizeLabel))}`,
		'',
		`Marque os tamanhos que quer vigiar e toque em Salvar. O estoque é o da leitura de ${formatDateTime(readAt)}.`,
	].join('\n');
	return { html, buttons: changeSizesButtons(change) };
}

export function changeSizesButtons({ token, sizes, selected }: SizeChange): InlineButton[][] {
	const buttons = sizes.map((size, i) => changeSizeButton(token, i, `${selected.includes(i) ? '✓ ' : ''}${sizeButtonText(size)}`));
	return [...rows(buttons, SIZE_BUTTONS_PER_ROW), [changeDoneButton(token), changeCancelButton(token)]];
}

/** Peça com mais de uma loja: os tamanhos são de cada link. */
export function pickSourceMessage(product: Product, sources: readonly SourceWithStore[]): TelegramMessage {
	return {
		html: `${productTitle(product)}\nTrocar os tamanhos em qual loja?`,
		buttons: sources.map((s) => [changeSizesButton(s.id, `${s.store.name}: ${sizeLabelText(s.sizeLabel)}`)]),
	};
}

export function sizesChangedMessage(product: Product, sizeLabel: string): TelegramMessage {
	const article = splitSizeLabel(sizeLabel).length === 1 ? 'o' : 'os';
	const next = product.active ? 'A próxima checagem já usa a escolha nova.' : `A peça está pausada; para voltar, /retomar ${product.id}.`;
	return text(`Pronto: agora o robô vigia ${article} ${sizeLabelText(sizeLabel)} de #${product.id} ${product.name}. ${next}`);
}

const PREVIEW_FAILURES: Record<ClassifiedFailure['outcome'], string> = {
	network_error: 'Não consegui abrir a página',
	blocked: 'A loja bloqueou o robô',
	product_removed: 'A página não existe. Confira o link',
	unknown_page: 'Essa página não parece ser de um produto',
	store_closed: 'A loja parece fechada',
	module_broken: 'Não consegui ler os dados da peça',
};

export function previewFailureMessage(failure: ClassifiedFailure): TelegramMessage {
	return text(`${PREVIEW_FAILURES[failure.outcome]} (${failure.error.message}). Nada foi cadastrado.`);
}

/** Os rótulos de tamanho são curtos, então cabem dois botões por linha mesmo com o "esgotado". */
const SIZE_BUTTONS_PER_ROW = 2;

function sizeButtonText(size: SizeOption): string {
	if (size.missing) return `${size.label} · fora da página`;
	if (!size.available) return `${size.label} · esgotado`;
	return size.stock === undefined ? size.label : `${size.label} · ${size.stock} un.`;
}

function rows<T>(items: readonly T[], perRow: number): T[][] {
	const result: T[][] = [];
	for (let i = 0; i < items.length; i += perRow) result.push(items.slice(i, i + perRow));
	return result;
}

function productBlock(view: ProductView, now: number): string {
	const sourceLines = view.sources.map((s) => `${escapeHtml(s.store.name)}: ${sourceSummary(s, now)}`);
	const next = nextCheckAt(view);
	return [
		productTitle(view.product),
		productLine(view.product),
		...sourceLines,
		...(next !== null ? [`Próxima checagem: ${when(next, now)}`] : []),
	].join('\n');
}

/** "Abrir na loja" de cada fonte e "Pausar" (ou "Retomar"). Com uma fonte só, tudo numa linha, como nos alertas. */
function productButtons({ product, sources }: ProductView): InlineButton[][] {
	const toggle = product.active ? pauseButton(product.id) : resumeButton(product.id);
	if (sources.length === 1) return [[openStoreButton(sources[0].url), toggle]];
	return [...sources.map((s): InlineButton[] => [{ text: `Abrir na ${s.store.name}`, url: s.url }]), [toggle]];
}

/** A foto da primeira fonte que tem uma. O Telegram baixa pela URL; se não conseguir, a mensagem sai só com o texto. */
function withPhoto(view: ProductView, message: TelegramMessage): TelegramMessage {
	const photoUrl = photoOf(view);
	return photoUrl ? { ...message, photoUrl } : message;
}

function photoOf(view: ProductView): string | undefined {
	return view.sources.find((s) => s.imageUrl !== null)?.imageUrl ?? undefined;
}

function productTitle(product: Product): string {
	return `<b>#${product.id} ${escapeHtml(product.name)}</b>`;
}

function productLine(product: Product): string {
	const target = product.targetPriceCents !== null ? `alvo ${formatBrl(product.targetPriceCents)}` : 'sem preço-alvo';
	return [escapeHtml(capitalize(sizeLabelText(product.desiredSize))), target, ...(product.active ? [] : ['pausado'])].join(' · ');
}

/** O último estado conhecido da fonte numa linha, mais o problema, se houver. */
function sourceSummary(s: SourceWithStore, now: number): string {
	if (s.store.status === 'closed') return `loja fechada desde ${formatDateTime(s.store.statusSince)}`;
	const parts: string[] = [];
	if (s.priceCents !== null) {
		parts.push(
			escapeHtml(mySizesText(s.available ?? false, s.stock, s.mySizes)),
			pricesText({ priceCents: s.priceCents, pixPriceCents: s.pixPriceCents }),
		);
	}
	const blockedUntil = activeBlock(s.store, now);
	if (s.lastOutcome === null) parts.push('ainda não checada');
	// Com a loja em espera, o bloqueio aparece uma vez só, com o fim da espera.
	else if (s.lastOutcome !== 'ok' && !(s.lastOutcome === 'blocked' && blockedUntil !== null)) {
		parts.push(`última checagem: ${OUTCOME_LABELS[s.lastOutcome]}`);
	}
	if (blockedUntil !== null) parts.push(`loja bloqueando o robô até ${formatDateTime(blockedUntil)}`);
	if (!s.active) parts.push('fonte pausada');
	return parts.join(' · ');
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

/** A âncora da queda de preço, do mesmo tipo do preço de referência. Nula antes da primeira checagem depois da v2.8. */
function anchorPrice(s: SourceWithStore): string | null {
	if (s.pixPriceCents !== null) return s.anchorPixCents === null ? null : `${formatBrl(s.anchorPixCents)} no Pix`;
	return s.anchorCardCents === null ? null : `${formatBrl(s.anchorCardCents)} no cartão`;
}

/**
 * Até quando a loja está em espera por bloquear o robô, ou null. O fim da espera
 * só sai do banco na visita seguinte, que não vem com a peça pausada (v2.20).
 */
export function activeBlock(store: Pick<Store, 'blockedUntil'>, now: number): number | null {
	return store.blockedUntil !== null && store.blockedUntil > now ? store.blockedUntil : null;
}

function storeBlockedLine(until: number, streak: number, lastReadAt: number | null): string {
	const attempts = streak === 1 ? '1 tentativa bloqueada' : `${streak} tentativas seguidas bloqueadas`;
	const lastRead = lastReadAt === null ? '' : `; última leitura em ${formatDateTime(lastReadAt)}`;
	return `Loja bloqueando o robô até ${formatDateTime(until)} (${attempts}${lastRead})`;
}

/** Quando a fonte volta de fato: com a loja em espera, o Cron só pega a fonte no fim da espera. */
function nextVisitAt(s: SourceWithStore): number {
	return Math.max(s.nextCheckAt, s.store.blockedUntil ?? 0);
}

function lastCheckLine(s: SourceWithStore): string {
	if (s.lastCheckedAt === null || s.lastOutcome === null) return 'Ainda não checada';
	const failures = s.failCount === 0 ? '' : s.failCount === 1 ? ', 1 falha' : `, ${s.failCount} falhas seguidas`;
	return `Última checagem: ${formatDateTime(s.lastCheckedAt)} (${OUTCOME_LABELS[s.lastOutcome]}${failures})`;
}

/** Situação dos tamanhos escolhidos; com mais de um, cada um com a sua (v2.12). */
function sizesText(sizeLabel: string, state: SourceState): string {
	if (splitSizeLabel(sizeLabel).length === 1) return sizeText(state.available, state.stock);
	return escapeHtml(mySizesText(state.available, state.stock, state.sizes));
}

/** O meu tamanho, ou cada um dos meus tamanhos quando a fonte tem mais de um e a leitura já é da v2.12. */
function mySizesText(available: boolean, stock: number | null, sizes: readonly SizeReading[] | null | undefined): string {
	return sizes ? sizeReadingsText(sizes) : sizeText(available, stock);
}

/** O histórico guarda a grade da página: com mais de um tamanho meu, mostra cada um. */
function snapshotSizesText(snap: Snapshot, sizeLabel: string): string {
	if (splitSizeLabel(sizeLabel).length === 1) return sizeText(snap.available, snap.stock);
	return escapeHtml(sizeReadingsText(mySizeReadings(snap.sizes, sizeLabel)));
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

function sizeText(available: boolean, stock: number | null): string {
	if (!available) return 'esgotado';
	if (stock === null) return 'disponível';
	return stock === 1 ? '1 unidade' : `${stock} unidades`;
}

function pricesText(p: { priceCents: number; pixPriceCents: number | null }): string {
	const card = `cartão ${formatBrl(p.priceCents)}`;
	return p.pixPriceCents !== null ? `Pix ${formatBrl(p.pixPriceCents)} · ${card}` : card;
}

/** A fonte está na fila do Cron: produto e fonte ativos, loja aberta. */
function isScheduled(product: Product, s: SourceWithStore): boolean {
	return product.active && s.active && s.store.status === 'open';
}

function nextCheckAt(view: ProductView): number | null {
	const times = view.sources.filter((s) => isScheduled(view.product, s)).map(nextVisitAt);
	return times.length > 0 ? Math.min(...times) : null;
}

function when(at: number, now: number): string {
	return at <= now ? 'na fila agora' : formatDateTime(at);
}
