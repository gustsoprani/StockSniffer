/**
 * O `callback_data` dos botões: o que o Telegram devolve ao webhook quando um
 * botão é tocado. Limite de 64 bytes, então só a ação e o id do produto (ou,
 * no /add e no /tamanhos, a marca da conversa e a escolha; no aviso de tamanho sumido, o id
 * da fonte e o rótulo).
 */
import type { InlineButton } from './client';

/** Comandos que, sem o id, mostram um botão por produto para escolher. */
export const PICKABLE_COMMANDS = ['status', 'historico', 'checar', 'alvo', 'tamanhos', 'pausar', 'retomar', 'remover'] as const;
export type PickableCommand = (typeof PICKABLE_COMMANDS)[number];

export type CallbackAction =
	| { action: 'pause' | 'resume' | 'remove'; productId: number }
	/** Sem `productId` nos botões enviados antes da escolha por botão. */
	| { action: 'cancel'; productId?: number }
	| { action: 'command'; command: PickableCommand; productId: number }
	/** Botões do /add: marcar o tamanho pelo índice na prévia, seguir com os marcados, pular o preço-alvo ou desistir. */
	| { action: 'add'; token: string; choice: number | 'done' | 'skip' | 'cancel' }
	/** Loja bloqueando o robô no /add: tentar de novo com o link do botão "Abrir na loja" da mesma mensagem. */
	| { action: 'retry_add' }
	/** Trocar os tamanhos vigiados de uma fonte. */
	| { action: 'change_sizes'; sourceId: number }
	/** Botões da troca de tamanhos: marcar pelo índice, salvar ou desistir. */
	| { action: 'change'; token: string; choice: number | 'done' | 'cancel' }
	/** Só tira os botões da mensagem. */
	| { action: 'dismiss' }
	/** Aviso de tamanho sumido: vigiar este tamanho da página no lugar do sumido. */
	| { action: 'size'; sourceId: number; label: string }
	/** Aviso de tamanho sumido: deixar como está. */
	| { action: 'keep'; sourceId: number }
	/** Painel do /lista: uma página da lista. */
	| { action: 'panel_list'; page: number }
	/** Painel do /lista: algo com um produto. `page` é a página da lista para onde o Voltar leva. */
	| { action: 'panel'; view: PanelView; productId: number; page: number };

/**
 * O que o toque no painel faz com o produto: abre o cartão, checa, mostra o
 * histórico, pergunta o preço-alvo ou os tamanhos, pausa ou retoma, pede para
 * remover ou remove.
 */
export type PanelView = 'card' | 'check' | 'history' | 'target' | 'sizes' | 'toggle' | 'remove' | 'confirm_remove';

/** Prefixo curto de cada `PanelView` no `callback_data`. */
const PANEL_PREFIXES: Record<PanelView, string> = {
	card: 'pv',
	check: 'pk',
	history: 'ph',
	target: 'pa',
	sizes: 'pt',
	toggle: 'pp',
	remove: 'pr',
	confirm_remove: 'px',
};

/** Limite do Telegram para o `callback_data`, em bytes. */
const CALLBACK_DATA_MAX_BYTES = 64;

/** O texto do botão aparece cortado no celular bem antes disso; o limite só evita mandar um nome enorme. */
const BUTTON_TEXT_MAX_LENGTH = 60;

export function pauseButton(productId: number): InlineButton {
	return { text: 'Pausar', callbackData: `pause:${productId}` };
}

export function resumeButton(productId: number): InlineButton {
	return { text: 'Retomar', callbackData: `resume:${productId}` };
}

export function removeButton(productId: number): InlineButton {
	return { text: 'Remover', callbackData: `remove:${productId}`, style: 'danger' };
}

export function cancelRemoveButton(productId: number): InlineButton {
	return { text: 'Cancelar', callbackData: `cancel:${productId}` };
}

/** Botão da escolha de produto: tocar nele roda o comando com o id. */
export function pickButton(command: PickableCommand, product: { id: number; name: string }): InlineButton {
	return { text: `#${product.id} ${product.name}`.slice(0, BUTTON_TEXT_MAX_LENGTH), callbackData: `cmd:${command}:${product.id}` };
}

/** Tamanho da prévia do /add. Vai o índice, e não o rótulo, para caber nos 64 bytes. */
export function addSizeButton(token: string, index: number, text: string): InlineButton {
	return { text: text.slice(0, BUTTON_TEXT_MAX_LENGTH), callbackData: `add:${token}:${index}` };
}

export function addDoneButton(token: string): InlineButton {
	return { text: 'Continuar', callbackData: `add:${token}:done` };
}

export function addSkipButton(token: string): InlineButton {
	return { text: 'Pular', callbackData: `add:${token}:skip` };
}

export function addCancelButton(token: string): InlineButton {
	return { text: 'Cancelar', callbackData: `add:${token}:cancel` };
}

/** O link não cabe no `callback_data`: quem trata o toque lê o do `openStoreButton`, que vai na mesma mensagem. */
export function retryAddButton(): InlineButton {
	return { text: 'Tentar de novo', callbackData: 'retry_add' };
}

export function openStoreButton(url: string): InlineButton {
	return { text: 'Abrir na loja', url };
}

export function changeSizesButton(sourceId: number, text = 'Trocar tamanhos'): InlineButton {
	return { text: text.slice(0, BUTTON_TEXT_MAX_LENGTH), callbackData: `sizes:${sourceId}` };
}

export function dismissButton(): InlineButton {
	return { text: 'Deixar como está', callbackData: 'dismiss' };
}

/** Tamanho na troca. Vai o índice, como no /add. */
export function changeSizeButton(token: string, index: number, text: string): InlineButton {
	return { text: text.slice(0, BUTTON_TEXT_MAX_LENGTH), callbackData: `chg:${token}:${index}` };
}

export function changeDoneButton(token: string): InlineButton {
	return { text: 'Salvar', callbackData: `chg:${token}:done` };
}

export function changeCancelButton(token: string): InlineButton {
	return { text: 'Cancelar', callbackData: `chg:${token}:cancel` };
}

/**
 * Tamanho da página no aviso de tamanho sumido. Vai o rótulo, e não um índice,
 * porque a grade pode mudar até o toque. Null quando o rótulo não cabe nos 64 bytes.
 */
export function sizeButton(sourceId: number, label: string): InlineButton | null {
	const callbackData = `size:${sourceId}:${label}`;
	if (new TextEncoder().encode(callbackData).length > CALLBACK_DATA_MAX_BYTES) return null;
	return { text: label.slice(0, BUTTON_TEXT_MAX_LENGTH), callbackData };
}

export function keepSizeButton(sourceId: number): InlineButton {
	return { text: 'Manter', callbackData: `keep:${sourceId}` };
}

/** Página do painel do /lista (a primeira é a 0). */
export function panelListButton(text: string, page: number): InlineButton {
	return { text, callbackData: `ls:${page}` };
}

/** Ação do painel com um produto, levando a página da lista para o Voltar. */
export function panelButton(text: string, view: PanelView, productId: number, page: number): InlineButton {
	return { text: text.slice(0, BUTTON_TEXT_MAX_LENGTH), callbackData: `${PANEL_PREFIXES[view]}:${productId}:${page}` };
}

/** null para um valor que nenhum botão do bot gera. */
export function parseCallbackData(data: string): CallbackAction | null {
	if (data === 'cancel' || data === 'retry_add' || data === 'dismiss') return { action: data };
	const simple = /^(pause|resume|remove|cancel):(\d+)$/.exec(data);
	if (simple) return { action: simple[1] as 'pause' | 'resume' | 'remove' | 'cancel', productId: Number(simple[2]) };
	const command = /^cmd:([a-z]+):(\d+)$/.exec(data);
	if (command && isPickable(command[1])) return { action: 'command', command: command[1], productId: Number(command[2]) };
	const size = /^size:(\d+):(.+)$/s.exec(data);
	if (size) return { action: 'size', sourceId: Number(size[1]), label: size[2] };
	const sizes = /^sizes:(\d+)$/.exec(data);
	if (sizes) return { action: 'change_sizes', sourceId: Number(sizes[1]) };
	const change = /^chg:([0-9a-f]{8}):(\d{1,3}|done|cancel)$/.exec(data);
	if (change) {
		const choice = change[2] === 'done' || change[2] === 'cancel' ? change[2] : Number(change[2]);
		return { action: 'change', token: change[1], choice };
	}
	const keep = /^keep:(\d+)$/.exec(data);
	if (keep) return { action: 'keep', sourceId: Number(keep[1]) };
	const list = /^ls:(\d{1,4})$/.exec(data);
	if (list) return { action: 'panel_list', page: Number(list[1]) };
	const panel = /^(p[vkhatprx]):(\d+):(\d{1,4})$/.exec(data);
	const view = panel && (Object.keys(PANEL_PREFIXES) as PanelView[]).find((v) => PANEL_PREFIXES[v] === panel[1]);
	if (panel && view) return { action: 'panel', view, productId: Number(panel[2]), page: Number(panel[3]) };
	const add = /^add:([0-9a-f]{8}):(\d{1,3}|done|skip|cancel)$/.exec(data);
	if (add) {
		const choice = add[2] === 'done' || add[2] === 'skip' || add[2] === 'cancel' ? add[2] : Number(add[2]);
		return { action: 'add', token: add[1], choice };
	}
	return null;
}

function isPickable(name: string): name is PickableCommand {
	return (PICKABLE_COMMANDS as readonly string[]).includes(name);
}
