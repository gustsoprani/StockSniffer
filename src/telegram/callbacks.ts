/**
 * O `callback_data` dos botões: o que o Telegram devolve ao webhook quando um
 * botão é tocado. Limite de 64 bytes, então só a ação e o id do produto.
 */
import type { InlineButton } from './client';

/** Comandos que, sem o id, mostram um botão por produto para escolher. */
export const PICKABLE_COMMANDS = ['status', 'historico', 'checar', 'alvo', 'pausar', 'retomar', 'remover'] as const;
export type PickableCommand = (typeof PICKABLE_COMMANDS)[number];

export type CallbackAction =
	| { action: 'pause' | 'resume' | 'remove'; productId: number }
	/** Sem `productId` nos botões enviados antes da escolha por botão. */
	| { action: 'cancel'; productId?: number }
	| { action: 'command'; command: PickableCommand; productId: number };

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

/** null para um valor que nenhum botão do bot gera. */
export function parseCallbackData(data: string): CallbackAction | null {
	if (data === 'cancel') return { action: 'cancel' };
	const simple = /^(pause|resume|remove|cancel):(\d+)$/.exec(data);
	if (simple) return { action: simple[1] as 'pause' | 'resume' | 'remove' | 'cancel', productId: Number(simple[2]) };
	const command = /^cmd:([a-z]+):(\d+)$/.exec(data);
	if (command && isPickable(command[1])) return { action: 'command', command: command[1], productId: Number(command[2]) };
	return null;
}

function isPickable(name: string): name is PickableCommand {
	return (PICKABLE_COMMANDS as readonly string[]).includes(name);
}
