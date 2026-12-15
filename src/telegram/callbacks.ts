/**
 * O `callback_data` dos botões: o que o Telegram devolve ao webhook quando um
 * botão é tocado. Limite de 64 bytes, então só a ação e o id do produto (ou,
 * no /add, a marca do cadastro e a escolha; no aviso de tamanho sumido, o id
 * da fonte e o rótulo).
 */
import type { InlineButton } from './client';

/** Comandos que, sem o id, mostram um botão por produto para escolher. */
export const PICKABLE_COMMANDS = ['status', 'historico', 'checar', 'alvo', 'pausar', 'retomar', 'remover'] as const;
export type PickableCommand = (typeof PICKABLE_COMMANDS)[number];

export type CallbackAction =
	| { action: 'pause' | 'resume' | 'remove'; productId: number }
	/** Sem `productId` nos botões enviados antes da escolha por botão. */
	| { action: 'cancel'; productId?: number }
	| { action: 'command'; command: PickableCommand; productId: number }
	/** Botões do /add: marcar o tamanho pelo índice na prévia, seguir com os marcados, pular o preço-alvo ou desistir. */
	| { action: 'add'; token: string; choice: number | 'done' | 'skip' | 'cancel' }
	/** Aviso de tamanho sumido: vigiar este tamanho da página no lugar do sumido. */
	| { action: 'size'; sourceId: number; label: string }
	/** Aviso de tamanho sumido: deixar como está. */
	| { action: 'keep'; sourceId: number };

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
	return { text: 'Remover', callbackData: `remove:${productId}` };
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

/** null para um valor que nenhum botão do bot gera. */
export function parseCallbackData(data: string): CallbackAction | null {
	if (data === 'cancel') return { action: 'cancel' };
	const simple = /^(pause|resume|remove|cancel):(\d+)$/.exec(data);
	if (simple) return { action: simple[1] as 'pause' | 'resume' | 'remove' | 'cancel', productId: Number(simple[2]) };
	const command = /^cmd:([a-z]+):(\d+)$/.exec(data);
	if (command && isPickable(command[1])) return { action: 'command', command: command[1], productId: Number(command[2]) };
	const size = /^size:(\d+):(.+)$/s.exec(data);
	if (size) return { action: 'size', sourceId: Number(size[1]), label: size[2] };
	const keep = /^keep:(\d+)$/.exec(data);
	if (keep) return { action: 'keep', sourceId: Number(keep[1]) };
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
