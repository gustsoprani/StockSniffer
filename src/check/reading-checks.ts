/**
 * Conferências de uma leitura ok antes de ela valer (v2.6): a página bate com
 * a leitura anterior, e um salto grande de valor se repete numa segunda
 * leitura. Funções puras.
 */
import { type NewBaseline, referencePrice } from '../alerts/rules';
import { PRICE_JUMP_DROP_PERCENT, PRICE_JUMP_RISE_PERCENT } from '../config';
import type { SourceState } from '../db/types';
import { sameSizeLabel } from '../lib/size-label';
import type { SizeState } from '../stores/types';

function labelList(sizes: readonly SizeState[]): string {
	return sizes.length > 0 ? sizes.map((s) => s.label).join(', ') : 'nenhum';
}

/** O que não bateu na leitura. `variantIds`: os ids dela, quando são eles que mudaram, para comparar com a leitura seguinte. */
export interface SuspectReading extends NewBaseline {
	variantIds?: string;
}

/**
 * Diz se a grade lida (`current`) não bate com a do último snapshot
 * (`previous`), ou null quando bate. O motivo vai para o `last_error` e para o
 * aviso. Sem grade anterior, não há com o que comparar.
 *
 * Rótulo trocado com o mesmo id não é suspeita: é a loja renomeando o tamanho,
 * e o aviso de tamanho sumido cuida disso. Na Uoou só o tamanho com estoque tem
 * id, então só contam os tamanhos que têm id nas duas leituras.
 */
export function suspectReading(previous: readonly SizeState[], current: readonly SizeState[]): SuspectReading | null {
	if (previous.length === 0) return null;
	const pairs = current.flatMap((size) => {
		const before = previous.find((p) => sameSizeLabel(p.label, size.label));
		return before ? [{ before, size }] : [];
	});
	const previousIds = new Set(previous.flatMap((s) => (s.variantId === undefined ? [] : [s.variantId])));
	const sharedId = current.some((s) => s.variantId !== undefined && previousIds.has(s.variantId));
	if (pairs.length === 0 && !sharedId) {
		return { kind: 'other_grid', reason: `nenhum tamanho em comum (antes: ${labelList(previous)}; agora: ${labelList(current)})` };
	}
	const withIds = pairs.filter(({ before, size }) => before.variantId !== undefined && size.variantId !== undefined);
	if (withIds.length > 0 && withIds.every(({ before, size }) => before.variantId !== size.variantId)) {
		const labels = withIds.map(({ size }) => size.label).join(', ');
		const variantIds = current.map((s) => `${s.label}=${s.variantId ?? ''}`).join('|');
		return { kind: 'new_ids', reason: `os mesmos tamanhos com outros ids na loja (${labels})`, variantIds };
	}
	return null;
}

/** Salto de valor que espera uma segunda leitura antes de valer. */
export type ValueJump = 'price_drop' | 'price_rise' | 'sold_out';

/**
 * Compara a leitura com o estado gravado na fonte (`previous`, null antes da
 * primeira checagem ok). Salto é o preço de referência caindo
 * PRICE_JUMP_DROP_PERCENT% ou mais ou subindo PRICE_JUMP_RISE_PERCENT% ou mais
 * (Pix com Pix, cartão com cartão), ou a peça inteira esgotando com o meu
 * tamanho disponível antes. Gravado errado, o esgotado viraria uma reposição
 * falsa quando a leitura certa voltasse.
 */
export function valueJump(previous: SourceState | null, current: SourceState, sizes: readonly SizeState[]): ValueJump | null {
	if (previous === null) return null;
	const before = referencePrice(previous);
	const after = referencePrice(current);
	if (before.kind === after.kind && before.cents > 0) {
		if ((before.cents - after.cents) * 100 >= before.cents * PRICE_JUMP_DROP_PERCENT) return 'price_drop';
		if ((after.cents - before.cents) * 100 >= before.cents * PRICE_JUMP_RISE_PERCENT) return 'price_rise';
	}
	if (previous.available && sizes.every((s) => !s.available)) return 'sold_out';
	return null;
}

/** O que o salto mostrou, para comparar com a leitura seguinte: o tipo e, na mudança de preço, o preço de referência. */
export function jumpValue(jump: ValueJump, state: SourceState): string {
	if (jump === 'sold_out') return jump;
	const { kind, cents } = referencePrice(state);
	return `${jump}:${kind}:${cents}`;
}
