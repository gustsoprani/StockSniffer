/** A escolha de tamanhos, que o /add e o /tamanhos fazem do mesmo jeito: por botões que marcam ou por escrito. */
import { findSize } from '../check/source-state';
import type { SizeState } from '../stores/types';

/** Marca curta da conversa, para o `callback_data`: o botão de uma conversa antiga não vale para a atual. */
export function newToken(): string {
	return [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Marca o tamanho, ou desmarca se já estava. Os índices ficam na ordem da página. */
export function toggleIndex(selected: readonly number[], index: number): number[] {
	return selected.includes(index) ? selected.filter((i) => i !== index) : [...selected, index].sort((a, b) => a - b);
}

/**
 * Tamanhos escritos na mensagem: o texto inteiro como um rótulo (para "38,5"),
 * senão separados por vírgula, ponto e vírgula, espaço ou "e". Null se algum não existir.
 */
export function sizesInText(sizes: SizeState[], message: string): string[] | null {
	const whole = findSize(sizes, message);
	if (whole) return [whole.label];
	const parts = message.split(/\s+(?:e\s+)?|[,;]+/i).filter((p) => p !== '');
	const found = parts.map((p) => findSize(sizes, p));
	if (found.length === 0 || found.some((s) => s === undefined)) return null;
	// Na ordem da página e sem repetir.
	return sizes.filter((s) => found.includes(s)).map((s) => s.label);
}
