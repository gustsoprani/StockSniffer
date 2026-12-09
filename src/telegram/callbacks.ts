/**
 * O `callback_data` dos botões: o que o Telegram devolve ao webhook quando um
 * botão é tocado. Limite de 64 bytes, então só a ação e o id do produto.
 */
import type { InlineButton } from './client';

export type CallbackAction = { action: 'pause' | 'resume' | 'remove'; productId: number } | { action: 'cancel' };

export function pauseButton(productId: number): InlineButton {
	return { text: 'Pausar', callbackData: `pause:${productId}` };
}

export function resumeButton(productId: number): InlineButton {
	return { text: 'Retomar', callbackData: `resume:${productId}` };
}

export function removeButton(productId: number): InlineButton {
	return { text: 'Remover', callbackData: `remove:${productId}` };
}

export const CANCEL_BUTTON: InlineButton = { text: 'Cancelar', callbackData: 'cancel' };

/** null para um valor que nenhum botão do bot gera. */
export function parseCallbackData(data: string): CallbackAction | null {
	if (data === 'cancel') return { action: 'cancel' };
	const match = /^(pause|resume|remove):(\d+)$/.exec(data);
	if (!match) return null;
	return { action: match[1] as 'pause' | 'resume' | 'remove', productId: Number(match[2]) };
}
